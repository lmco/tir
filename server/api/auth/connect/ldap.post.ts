import { getCookie } from "h3";
import { getAuthServiceManager } from "~/server/auth/authServiceManager";
import { ConnectRefusedError } from "~/server/auth/connectPromptError";
import { SESSION_COOKIE_NAME } from "~/server/auth/sessionService";
import { PROFILE_CONNECT_OUTCOMES, type ProfileConnectOutcome } from "~/utils/identityConnect";

const answer = (outcome: ProfileConnectOutcome, success: boolean) => ({
  success,
  outcome,
  message: PROFILE_CONNECT_OUTCOMES[outcome],
});

export default defineEventHandler(async (event) => {
  const { user } = await requireSessionUser(event);
  const { credentials } = await readBody(event);
  if (!credentials?.username || !credentials?.password) {
    throw createError({ statusCode: 400, statusMessage: "Username and password are required" });
  }

  const authService = getAuthServiceManager();
  const providerId =
    (getQuery(event).provider as string | undefined) ?? authService.getEnabledLDAPIds()[0];
  if (!providerId) return { success: false, message: "LDAP authentication is not enabled." };

  event.context.connectFor = { sessionId: getCookie(event, SESSION_COOKIE_NAME), user };
  try {
    const result = await authService
      .getProvider(`ldap:${providerId}`)
      .authenticate(event, credentials);
    if (!result) return { success: false, message: "Invalid LDAP credentials" };
    return answer(result.connect, true);
  } catch (error) {
    if (error instanceof ConnectRefusedError) return answer(error.outcome, false);
    const message = error instanceof Error ? error.message : "";
    return { success: false, message: message || PROFILE_CONNECT_OUTCOMES.failed };
  }
});
