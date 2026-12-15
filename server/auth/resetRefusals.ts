import { LOCKOUT_REFUSAL } from "./identityGuard";
import type { ResetRefusal } from "./resetDecision";

type Refusal = { statusCode: number; statusMessage: string };

export const RESET_NOT_FOUND: Refusal = { statusCode: 404, statusMessage: "Sign-in not found." };

export const RESET_REFUSALS: Record<ResetRefusal, Refusal> = {
  notFound: RESET_NOT_FOUND,
  notPlaceholder: {
    statusCode: 400,
    statusMessage: "Only a sign-in an administrator added can be reset.",
  },
  changedSincePreview: {
    statusCode: 409,
    statusMessage: "This sign-in changed since you opened the dialog. Close it and check again.",
  },
  notBound: {
    statusCode: 400,
    statusMessage:
      "This sign-in is still waiting for its first sign-in, so there is nothing to reset.",
  },
  bindTimeUnknown: {
    statusCode: 400,
    statusMessage:
      "TIR does not know when this sign-in was first used, so it cannot reset it. Remove the sign-in and add it again.",
  },
  laterPlaceholderBound: {
    statusCode: 400,
    statusMessage:
      "Another sign-in an administrator added to this account was first used after this one. If that one is also wrong, reset it first. If it is right, remove it, reset this one, and add it again.",
  },
  keepNotAddedSinceBind: {
    statusCode: 400,
    statusMessage: "Only a sign-in added since this one was first used can be kept.",
  },
  lockoutGuard: { statusCode: 400, statusMessage: LOCKOUT_REFUSAL },
};
