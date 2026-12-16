export const HELD_LOGIN_OUTCOMES = {
  connected: "The held login is now connected to your account. You can sign in with it next time.",
  alreadyConnected: "The held login was already connected to your account.",
  expired: "The held login expired before you signed in. It was not connected.",
  otherAccount:
    "You signed in to a different account than the one the held login belongs to. It was not connected.",
  keyHeldByAnotherAccount:
    "The held login is connected to another account. It was not connected to yours.",
  providerGone: "The held login's sign-in provider no longer exists. It was not connected.",
  providerDisabled: "The held login's sign-in provider is turned off. It was not connected.",
  providerAlreadyHeld:
    "This account already has a sign-in through this provider. The held login was not connected.",
} as const;

export type HeldLoginOutcome = keyof typeof HELD_LOGIN_OUTCOMES;

export const PROFILE_CONNECT_OUTCOMES = {
  connected: "The login is now connected to your account.",
  bound: "The login is now connected to your account.",
  alreadyConnected: "This login is already connected to your account.",
  keyHeldByAnotherAccount: "This login is already connected to another account.",
  preparedForAnotherAccount:
    "An administrator added this login to another account. Ask an administrator.",
  providerDisabled: "This sign-in provider is turned off.",
  providerAlreadyHeld: "This account already has a sign-in through this provider.",
  bindRace: "Another sign-in completed this login at the same moment. Try again.",
  expired:
    "The sign-in was not connected because the request expired or was already used. Start again from your profile.",
  otherSession:
    "The sign-in was not connected because it was started in a different session. Start again from your profile.",
  holdChanged:
    "The sign-in was not connected because a newer one is waiting for confirmation. Check it and connect again.",
  signedOut:
    "The sign-in was not connected because you were signed out. Sign in and start again from your profile.",
  failed: "The login could not be connected.",
} as const;

export type ProfileConnectOutcome = keyof typeof PROFILE_CONNECT_OUTCOMES;

const PROFILE_CONNECT_SUCCESSES: ProfileConnectOutcome[] = [
  "connected",
  "bound",
  "alreadyConnected",
];

export function heldLoginNotice(code: unknown) {
  if (typeof code !== "string" || !Object.hasOwn(HELD_LOGIN_OUTCOMES, code)) return null;
  const outcome = code as HeldLoginOutcome;
  return {
    type: outcome === "connected" || outcome === "alreadyConnected" ? "success" : "error",
    title: "Connect a login",
    message: HELD_LOGIN_OUTCOMES[outcome],
  } as const;
}

export function profileConnectNotice(code: unknown) {
  if (typeof code !== "string" || !Object.hasOwn(PROFILE_CONNECT_OUTCOMES, code)) return null;
  const outcome = code as ProfileConnectOutcome;
  return {
    type: PROFILE_CONNECT_SUCCESSES.includes(outcome) ? "success" : "error",
    title: "Connect a sign-in",
    message: PROFILE_CONNECT_OUTCOMES[outcome],
  } as const;
}
