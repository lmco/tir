import { Identity, Token, User } from "../../../db/models";
import { SessionService } from "~/server/auth/sessionService";
import { LOCKOUT_REFUSAL } from "~/server/auth/identityGuard";
import { changeLocksOut } from "~/server/auth/identityGuardState";
import { loadAuthConfig } from "~/server/utils/config/authConfig";
import { withLockoutGuardLock } from "~/server/auth/lockoutGuardLock";
import { auditLostAdminRole, lockAccountForAdmin } from "~/server/auth/accountLock";
import { audit } from "~/server/audit/audit";
import { tokenAuditTarget } from "~/server/utils/token";

const sessionService = new SessionService();

export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  const checkResult = await requireSessionUser(event, undefined, undefined, undefined);
  if (checkResult.UserRoleId !== 1) {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
  const user = await User.findByPk(body.id);
  if (!user) throw createError({ statusCode: 404, statusMessage: "User not found." });
  const target = { type: "User", id: user.id, label: user.email, affectedUserId: user.id };

  await withLockoutGuardLock(async () => {
    const config = await loadAuthConfig();
    const deleted = { type: "accountDeleted", userId: user.id } as const;
    const locksOut = await sequelize.transaction((transaction) =>
      changeLocksOut(deleted, config, transaction),
    );
    if (locksOut) {
      await audit(event, {
        action: "user.delete",
        outcome: "denied",
        target,
        detail: { reason: "lockout guard" },
      });
      throw createError({ statusCode: 400, statusMessage: LOCKOUT_REFUSAL });
    }

    await sequelize.transaction(async (transaction) => {
      await lockAccountForAdmin(event, checkResult.user, user.id, transaction);
      const account = await User.findByPk(user.id, { transaction });
      if (!account) throw createError({ statusCode: 404, statusMessage: "User not found." });
      const identities = await Identity.findAll({ where: { UserId: user.id }, transaction });
      await sessionService.deleteSessionsForUser(user.id, transaction);
      const deletedTokens = await Token.findAll({
        where: { UserId: user.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (deletedTokens.length > 0) {
        await Token.destroy({ where: { UserId: user.id }, transaction });
      }
      await Identity.destroy({ where: { UserId: user.id }, transaction });
      await account.destroy({ transaction });
      await audit(
        event,
        {
          action: "user.delete",
          outcome: "success",
          target: { ...target, label: account.email },
          detail: {
            UserRoleId: account.UserRoleId,
            identities: identities.map((identity) => ({
              kind: identity.kind,
              providerUids: identity.providerUid
                ? [identity.providerUid]
                : identity.pinnedProviderUids,
            })),
          },
        },
        transaction,
      );
      for (const token of deletedTokens) {
        await audit(
          event,
          {
            action: "token.delete",
            outcome: "success",
            target: tokenAuditTarget(token),
            detail: { reason: "account deleted" },
          },
          transaction,
        );
      }
    });
  }).catch((error) => auditLostAdminRole(event, error, { action: "user.delete", target }));
  return { success: 1 };
});
