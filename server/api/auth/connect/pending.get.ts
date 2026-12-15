import { getCookie } from "h3";
import { CONNECT_COOKIE } from "~/server/utils/authCookies";
import { heldLoginFor } from "~/server/auth/identityConnect";
import { loadAuthConfig } from "~/server/utils/config/authConfig";

export default defineEventHandler(async (event) => {
  const token = getCookie(event, CONNECT_COOKIE);
  if (!token) return { pending: null };
  const held = await sequelize.transaction((transaction) => heldLoginFor(token, transaction));
  if (!held) return { pending: null };

  const config = await loadAuthConfig();
  const providers = [...(config.ldap ?? []), ...(config.oidc ?? []), ...(config.oauth ?? [])];
  const provider = providers.find((candidate) => candidate.uid === held.providerUid);
  return {
    pending: {
      kind: held.kind,
      providerLabel: provider?.label ?? null,
      email: held.email,
      expiresAt: held.expiresAt,
    },
  };
});
