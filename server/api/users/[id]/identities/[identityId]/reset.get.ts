import { z } from "zod";
import { providerLabelsByUid } from "~/server/auth/identitySummary";
import {
  previewReset,
  type ResetIdentityFacts,
  type ResetSummary,
} from "~/server/auth/placeholderReset";
import { RESET_REFUSALS } from "~/server/auth/resetRefusals";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { loadAuthConfig } from "~/server/utils/config/authConfig";
import { IdentityIdSchema, UserIdSchema } from "~/server/utils/validation/fields";
import type { AuthConfig } from "~/types/auth";

const ParamsSchema = z.object({ id: UserIdSchema, identityId: IdentityIdSchema }).strict();
const QuerySchema = z
  .object({
    keep: z
      .string()
      .regex(/^\d{1,10}(,\d{1,10}){0,99}$/, { message: "keep is a comma-separated list of ids." })
      .transform((value) => value.split(",").map(Number))
      .optional(),
  })
  .strict();

function labelling(config: Partial<AuthConfig>) {
  const labels = providerLabelsByUid(config);
  return (uids: string[]) =>
    uids.filter((uid) => labels.has(uid)).map((uid) => labels.get(uid) as string);
}

function describedSignIns(identities: ResetIdentityFacts[], config: Partial<AuthConfig>) {
  const labelsOf = labelling(config);
  return identities.map((identity) => ({
    id: identity.id,
    kind: identity.kind,
    providerLabels: labelsOf(identity.providerUids),
    providerUid: identity.providerUid,
    externalKey: identity.externalKey,
    placeholder: identity.placeholder,
    creationDate: identity.creationDate,
  }));
}

function described(summary: ResetSummary, config: Partial<AuthConfig>, ownAccount: boolean) {
  const labelsOf = labelling(config);
  return {
    identityId: summary.identityId,
    kind: summary.kind,
    providerUid: summary.providerUid,
    providerLabels: labelsOf([summary.providerUid]),
    externalKey: summary.externalKey,
    boundAt: summary.boundAt,
    placeholderEmail: summary.placeholderEmail,
    pinnedProviderLabels: labelsOf(summary.pinnedProviderUids),
    addedSinceBind: describedSignIns(summary.addedSinceBind, config),
    removedIds: summary.removed.map((identity) => identity.id),
    keptIds: summary.kept.map((identity) => identity.id),
    passwordsCleared: summary.passwordsCleared.length,
    tokensRevoked: summary.tokensRevoked.map(({ name, prefix, creationDate }) => ({
      name,
      prefix,
      creationDate,
    })),
    sessionsEnded: summary.sessionsEnded,
    workingSignInAfter: summary.workingSignInAfter,
    ownAccount,
  };
}

export default defineEventHandler(async (event) => {
  const params = parseOrThrow(ParamsSchema, event.context.params ?? {}, {
    event,
    root: "params",
  });
  const query = parseOrThrow(QuerySchema, getQuery(event), { event, root: "query" });
  const admin = await requireAdmin(event);
  const request = { userId: params.id, identityId: params.identityId, keep: query.keep ?? [] };
  const ownAccount = admin.user.id === params.id;

  const config = await loadAuthConfig();
  const preview = await sequelize.transaction((transaction) =>
    previewReset(request, config, transaction),
  );
  if (preview.outcome === "reset") return described(preview.summary, config, ownAccount);
  if (preview.reason !== "lockoutGuard") throw createError(RESET_REFUSALS[preview.reason]);
  throw createError({
    ...RESET_REFUSALS.lockoutGuard,
    data: { keepable: describedSignIns(preview.keepable, config) },
  });
});
