import { z } from "zod";
import { audit } from "~/server/audit/audit";
import {
  auditLostAdminRole,
  lockAccountForAdmin,
  lockAccountForCaller,
} from "~/server/auth/accountLock";
import { LOCKOUT_REFUSAL } from "~/server/auth/identityGuard";
import { removeIdentity } from "~/server/auth/identityRemoval";
import { withLockoutGuardLock } from "~/server/auth/lockoutGuardLock";
import type { RemovalRefusal } from "~/server/auth/removalDecision";
import { SessionService } from "~/server/auth/sessionService";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { loadAuthConfig } from "~/server/utils/config/authConfig";
import { IdentityIdSchema, UserIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ id: UserIdSchema, identityId: IdentityIdSchema }).strict();

const sessionService = new SessionService();

const NOT_FOUND = { statusCode: 404, statusMessage: "Sign-in not found." };
const REFUSALS: Record<RemovalRefusal, { statusCode: number; statusMessage: string }> = {
  notFound: NOT_FOUND,
  notOwnIdentity: NOT_FOUND,
  beganAsPlaceholder: {
    statusCode: 400,
    statusMessage: "An administrator added this sign-in. Ask an administrator to remove it.",
  },
  ownPlaceholder: {
    statusCode: 400,
    statusMessage:
      "An administrator added this sign-in to your own account. Another administrator has to remove it.",
  },
  lastWorkingIdentity: {
    statusCode: 400,
    statusMessage: "This is the account's last working sign-in.",
  },
  lockoutGuard: { statusCode: 400, statusMessage: LOCKOUT_REFUSAL },
};

export default defineEventHandler(async (event) => {
  const params = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });
  const checkResult = await requireSelfOrAdmin(event, params.id);
  const by = { userId: checkResult.user.id, asAdmin: checkResult.UserRoleId === 1 };
  const target = { userId: params.id, identityId: params.identityId };
  const lockAccount = params.id === by.userId ? lockAccountForCaller : lockAccountForAdmin;
  const auditTarget = { type: "Identity", id: target.identityId, affectedUserId: target.userId };

  const result = await withLockoutGuardLock(async () => {
    const config = await loadAuthConfig();
    return sequelize.transaction(async (transaction) => {
      await lockAccount(event, checkResult.user, params.id, transaction);
      const removal = await removeIdentity(by, target, config, transaction);
      if (removal.outcome === "refused") return removal;
      const { identity } = removal;
      const otherAccount = identity.UserId !== by.userId;
      if (otherAccount) await sessionService.deleteSessionsForUser(identity.UserId, transaction);
      await audit(
        event,
        {
          action: "identity.remove",
          outcome: "success",
          target: { type: "Identity", id: identity.id, affectedUserId: identity.UserId },
          detail: { ...identity, sessionsEnded: otherAccount },
        },
        transaction,
      );
      return removal;
    });
  }).catch((error) =>
    auditLostAdminRole(event, error, { action: "identity.remove", target: auditTarget }),
  );

  if (result.outcome === "removed") return { success: true };
  const { reason, UserId } = result;
  if (REFUSALS[reason] !== NOT_FOUND) {
    await audit(event, {
      action: "identity.remove",
      outcome: "denied",
      target: { type: "Identity", id: target.identityId, affectedUserId: UserId },
      detail: { reason },
    });
  }
  throw createError(REFUSALS[reason]);
});
