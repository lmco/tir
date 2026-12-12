import { H3Error } from "h3";
import { getAuthServiceManager } from "~/server/auth/authServiceManager";
import { ConnectPromptError } from "~/server/auth/connectPromptError";

export default defineEventHandler(async (event) => {
  const { credentials } = await readBody(event);

  if (!credentials?.username || !credentials?.password) {
    throw new H3Error("Username and password are required");
  }

  logger.debug({
    service: "auth",
    message: `Received LDAP login request for username: ${credentials.username}`,
  });

  try {
    const authService = getAuthServiceManager();
    const query = getQuery(event);

    let providerId = query.provider as string | undefined;
    if (!providerId) {
      const enabledIds = authService.getEnabledLDAPIds();
      if (enabledIds.length === 0) throw new H3Error("LDAP authentication is not enabled.");
      providerId = enabledIds[0];
    }

    const ldapProvider = authService.getProvider(`ldap:${providerId}`);
    const result = await ldapProvider.authenticate(event, credentials);

    if (!result) return { success: false, message: "Invalid LDAP credentials" };

    return {
      success: true,
      message: "Authenticated via LDAP",
      sessionId: result.sessionId,
      userId: result.user.id,
      connect: result.connect,
    };
  } catch (error) {
    let errorMessage = "An unknown error occurred";
    if (error instanceof H3Error) {
      errorMessage = error.message;
    } else if (error instanceof Error) {
      errorMessage = error.message;
    }
    logger.error({ service: "auth", message: `LDAP Authentication error: ${errorMessage}` });
    return {
      success: false,
      message: errorMessage,
      connectPending: error instanceof ConnectPromptError,
    };
  }
});
