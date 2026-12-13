import { setCookie, type H3Event } from "h3";
import { getAuthServiceManager } from "./authServiceManager";
import type { RedirectPurpose } from "./redirectState";
import { AUTH_COOKIES, LOGIN_COOKIE_OPTIONS, clearLoginCookies } from "~/server/utils/authCookies";

export type RedirectFamily = "oidc" | "oauth";

const FAMILY_NAMES: Record<RedirectFamily, string> = { oidc: "OIDC", oauth: "OAuth" };

function chooseProvider(family: RedirectFamily, providerId: string | undefined): string {
  if (providerId) return providerId;
  const authService = getAuthServiceManager();
  const enabled =
    family === "oidc"
      ? authService.getEnabledOIDCProviders()
      : authService.getEnabledOAuthProviders();
  const name = FAMILY_NAMES[family];
  if (enabled.length === 0) throw new Error(`No ${name} providers are enabled.`);
  if (enabled.length > 1) {
    throw new Error(`Multiple ${name} providers are enabled -- specify ?provider=<id>.`);
  }
  return enabled[0].id;
}

export async function startProviderRedirect(
  event: H3Event,
  family: RedirectFamily,
  providerId: string | undefined,
  purpose: RedirectPurpose = "login",
): Promise<{ redirect: string; state: string; providerKey: string } | null> {
  clearLoginCookies(event);
  const providerKey = `${family}:${chooseProvider(family, providerId)}`;
  const result = await getAuthServiceManager().authenticate(providerKey, event, { purpose });
  if (!result.redirect) return null;

  const { state, nonce, codeVerifier } = event.context.auth;
  setCookie(event, AUTH_COOKIES.STATE, state, LOGIN_COOKIE_OPTIONS);
  if (family === "oidc") {
    setCookie(event, AUTH_COOKIES.NONCE, nonce, LOGIN_COOKIE_OPTIONS);
    setCookie(event, AUTH_COOKIES.CODE_VERIFIER, codeVerifier, LOGIN_COOKIE_OPTIONS);
  }
  return { redirect: String(result.redirect), state, providerKey };
}
