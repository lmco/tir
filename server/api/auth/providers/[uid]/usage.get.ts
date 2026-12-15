import { z } from "zod";
import { loadAccountsSigningInThrough, loadAdmins } from "~/server/auth/identityGuardState";
import { providerUsage } from "~/server/auth/providerUsage";
import { parseOrThrow } from "~/server/utils/apiValidation";
import { loadAuthConfig } from "~/server/utils/config/authConfig";

const ParamsSchema = z.object({ uid: z.string().uuid() }).strict();

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const { uid } = parseOrThrow(ParamsSchema, event.context.params ?? {}, { event, root: "params" });

  const config = await loadAuthConfig();
  const providers = [...config.ldap, ...config.oidc, ...config.oauth];
  if (!providers.some((provider) => provider.uid === uid)) {
    throw createError({
      statusCode: 404,
      statusMessage: "No sign-in provider has this identifier.",
    });
  }

  return sequelize.transaction(async (transaction) => {
    const accounts = await loadAccountsSigningInThrough(uid, transaction);
    return providerUsage(uid, accounts, await loadAdmins(transaction), config);
  });
});
