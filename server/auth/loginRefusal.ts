import { H3Error } from "h3";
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
