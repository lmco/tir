import { defineEventHandler, getQuery, setCookie, sendRedirect, setResponseHeader } from "h3";
import { getAuthServiceManager } from "~/server/auth/authServiceManager";
import {
  AUTH_COOKIES,
  CONNECT_MODE_COOKIE,
  LOGIN_COOKIE_OPTIONS,
  clearAuthCookie,
  clearLoginCookies,
} from "~/server/utils/authCookies";
import { testResultPage } from "~/server/utils/testResultPage";

export default defineEventHandler(async (event) => {
  try {
    clearLoginCookies(event);

    const authService = getAuthServiceManager();
    const query = getQuery(event);
    // Test Login returns the profile and the role the mappings would grant, which is for Admins.
    if (query.test === "true") await requireAdmin(event);
    const connect = query.connect === "true";
    if (connect) await requireSessionUser(event);
    clearAuthCookie(event, CONNECT_MODE_COOKIE);

    let providerId = query.provider as string | undefined;
    if (!providerId) {
      const enabled = authService.getEnabledOIDCProviders();
      if (enabled.length === 0) throw new Error("No OIDC providers are enabled.");
      if (enabled.length > 1) throw new Error("Multiple OIDC providers are enabled -- specify ?provider=<id>.");
      providerId = enabled[0].id;
    }

    const result = await authService.authenticate(`oidc:${providerId}`, event, {});

    if (result.redirect) {
      setCookie(event, AUTH_COOKIES.STATE, event.context.auth.state, LOGIN_COOKIE_OPTIONS);
      setCookie(event, AUTH_COOKIES.NONCE, event.context.auth.nonce, LOGIN_COOKIE_OPTIONS);
      setCookie(event, AUTH_COOKIES.CODE_VERIFIER, event.context.auth.codeVerifier, LOGIN_COOKIE_OPTIONS);
      if (query.test === "true") {
        setCookie(event, AUTH_COOKIES.TEST_MODE, "1", { ...LOGIN_COOKIE_OPTIONS, maxAge: 300 });
      }
      if (connect) {
        setCookie(event, CONNECT_MODE_COOKIE, "1", { ...LOGIN_COOKIE_OPTIONS, maxAge: 600 });
      }
      return sendRedirect(event, result.redirect);
    }

    return { success: true, message: "Redirecting to OIDC provider..." };
  } catch (error: any) {
    // Only enabled providers are loaded, so a test of a disabled or unsaved one fails here.
    // The popup has to report that, or the admin page waits for a result that never comes.
    if (getQuery(event).test === "true") {
      setResponseHeader(event, "Content-Type", "text/html");
      return testResultPage({ error: error.message });
    }
    return { success: false, message: error.message };
  }
});
