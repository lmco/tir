import type { Transaction } from "sequelize";
import { z } from "zod";
import { audit } from "~/server/audit/audit";
import { accountTrailSince } from "~/server/audit/accountTrail";
import { auditLostAdminRole, lockAccountForAdmin } from "~/server/auth/accountLock";
import { withLockoutGuardLock } from "~/server/auth/lockoutGuardLock";
import { resetPlaceholder, type ResetSummary } from "~/server/auth/placeholderReset";
import { RESET_NOT_FOUND, RESET_REFUSALS } from "~/server/auth/resetRefusals";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { loadAuthConfig } from "~/server/utils/config/authConfig";
import { IdentityIdSchema, UserIdSchema } from "~/server/utils/validation/fields";

const ParamsSchema = z.object({ id: UserIdSchema, identityId: IdentityIdSchema }).strict();
const PreviewedSignInSchema = z
  .object({
    id: z.number().int().positive(),
    providerUid: z.string().min(1).max(200).nullable(),
    externalKey: z.string().min(1).nullable(),
  })
  .strict();
const BodySchema = z
  .object({
    keep: z.array(z.number().int().positive()).max(100).default([]),
    providerUid: z.string().min(1).max(200),
    externalKey: z.string().min(1),
    boundAt: z.string().min(1).max(100),
    addedSinceBind: z.array(PreviewedSignInSchema).max(1000),
  })
  .strict();

async function auditTokensRevoked(
  event: Parameters<typeof audit>[0],
  summary: ResetSummary,
  transaction: Transaction,
) {
  for (const token of summary.tokensRevoked) {
    await audit(
      event,
      {
        action: "token.delete",
        outcome: "success",
        target: {
          type: "Token",
          id: token.id,
          label: `${token.name} (${token.prefix})`,
          affectedUserId: summary.userId,
        },
        detail: { reason: "sign-in reset" },
      },
      transaction,
    );
  }
}

export default defineEventHandler(async (event) => {
  const params = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });
  const body = parseOrThrow(BodySchema, (await readBody(event)) ?? {}, { event, root: "body" });
  const admin = await requireAdmin(event);
  const { keep, ...previewed } = body;
  const request = { userId: params.id, identityId: params.identityId, keep, previewed };
  const ownAccount = admin.user.id === params.id;
  const target = { type: "Identity", id: request.identityId, affectedUserId: request.userId };

  const result = await withLockoutGuardLock(async () => {
    const config = await loadAuthConfig();
    return sequelize.transaction(async (transaction) => {
      await lockAccountForAdmin(event, admin.user, params.id, transaction);
      const reset = await resetPlaceholder(request, config, transaction);
      if (reset.outcome === "refused") return reset;
      const { summary } = reset;
      const sinceBind = await accountTrailSince(summary.userId, summary.boundAt, transaction);
      await audit(
        event,
        {
          action: "identity.reset",
          outcome: "success",
          target: { type: "Identity", id: summary.identityId, affectedUserId: summary.userId },
          detail: {
            kind: summary.kind,
            providerUid: summary.providerUid,
            externalKey: summary.externalKey,
            boundAt: summary.boundAt,
            lastLogin: summary.lastLogin,
            placeholderEmail: summary.placeholderEmail,
            removed: summary.removed,
            kept: summary.kept,
            passwordsCleared: summary.passwordsCleared,
            tokensRevoked: summary.tokensRevoked,
            sessionsEnded: summary.sessionsEnded,
            pendingConnectsDropped: summary.pendingConnectsDropped,
            connectIntentsDropped: summary.connectIntentsDropped,
            roleUnchanged: true,
            sinceBind,
          },
        },
        transaction,
      );
      await auditTokensRevoked(event, summary, transaction);
      return reset;
    });
  }).catch((error) =>
    auditLostAdminRole(event, error, { action: "identity.reset", target, detail: { keep } }),
  );

  if (result.outcome === "reset") return { success: true, signedOut: ownAccount };
  const refusal = RESET_REFUSALS[result.reason];
  if (refusal !== RESET_NOT_FOUND) {
    await audit(event, {
      action: "identity.reset",
      outcome: "denied",
      target,
      detail: { reason: result.reason, keep: request.keep },
    });
  }
  throw createError(refusal);
});
