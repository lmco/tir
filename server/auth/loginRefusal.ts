import { getRequestHeader, H3Error, sendRedirect, type H3Event } from "h3";
import { LOGIN_REFUSALS, type LoginRefusal } from "~/utils/loginRefusal";

export class LoginRefusedError extends H3Error {
  readonly refusal: LoginRefusal;

  constructor(refusal: LoginRefusal) {
    super(LOGIN_REFUSALS[refusal]);
    this.refusal = refusal;
  }
}

export class ProviderNotActiveError extends Error {}

export class ProviderUnreachableError extends Error {}

export function loginRefusalOf(error: unknown): LoginRefusal {
  if (error instanceof LoginRefusedError) return error.refusal;
  if (error instanceof ProviderNotActiveError) return "providerDisabled";
  if (error instanceof ProviderUnreachableError) return "unreachable";
  return "failed";
}

export function opensPage(event: H3Event): boolean {
  return getRequestHeader(event, "accept")?.includes("text/html") ?? false;
}

export function sendToLoginPage(event: H3Event, error: unknown) {
  return sendRedirect(event, `/?refused=${loginRefusalOf(error)}`);
}

export function sendFailedStartToLoginPage(event: H3Event, error: unknown) {
  return sendToLoginPage(event, error instanceof ProviderNotActiveError ? undefined : error);
}

export function logProviderFailure(what: string, error: unknown, message: string) {
  if (error instanceof ProviderNotActiveError) {
    logger.info({
      service: "auth",
      message: `${what} refused: the requested provider is not loaded`,
    });
    return;
  }
  logger.error({ service: "auth", message: `${what} error: ${message}` });
}
