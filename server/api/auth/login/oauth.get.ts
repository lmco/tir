import { defineEventHandler, getQuery, setCookie, sendRedirect, setResponseHeader } from "h3";
import {
  logProviderFailure,
  opensPage,
  sendFailedStartToLoginPage,
} from "~/server/auth/loginRefusal";
import { startProviderRedirect } from "~/server/auth/providerRedirect";
import { AUTH_COOKIES, LOGIN_COOKIE_OPTIONS } from "~/server/utils/authCookies";
import { testResultPage } from "~/server/utils/testResultPage";

export default defineEventHandler(async (event) => {
  try {
    const query = getQuery(event);
    // Test Login returns the profile and the role the mappings would grant, which is for Admins.
    if (query.test === "true") await requireAdmin(event);

    const providerId = query.provider as string | undefined;
    const started = await startProviderRedirect(event, "oauth", providerId);
    if (!started) return { success: true, message: "Redirecting to OAuth provider..." };

    if (query.test === "true") {
      setCookie(event, AUTH_COOKIES.TEST_MODE, "1", { ...LOGIN_COOKIE_OPTIONS, maxAge: 300 });
    }
    return sendRedirect(event, started.redirect);
  } catch (error: any) {
    // Only enabled providers are loaded, so a test of a disabled or unsaved one fails here.
    // The popup has to report that, or the admin page waits for a result that never comes.
    if (getQuery(event).test === "true") {
      setResponseHeader(event, "Content-Type", "text/html");
      return testResultPage({ error: error.message });
    }
    if (!opensPage(event)) return { success: false, message: error.message };
    logProviderFailure("OAuth sign-in start", error, error.message);
    return sendFailedStartToLoginPage(event, error);
  }
});
