export const LOGIN_REFUSALS = {
  noProviderUid:
    "This sign-in provider has no identifier yet. An administrator has to save the sign-in settings again.",
  bindRace: "Another sign-in completed this login at the same moment. Sign in again.",
  signInRemoved: "This sign-in was removed from its account while you signed in. Sign in again.",
  noEmail: "The login profile has no email address.",
  addressHeldByTwoUsers:
    "This email address is held by more than one account. Ask an administrator to resolve it.",
  addressUnverified:
    "The sign-in provider has not verified this email address. Verify it with the provider and sign in again.",
  accountCreationOff: "No account exists for this login. Ask an administrator to create one.",
  providerDisabled:
    "This sign-in provider is turned off. Sign in another way or ask an administrator.",
  notInPermittedGroup:
    "Your login is not in a group that is allowed to sign in. Ask an administrator for access.",
  githubTeamsUnknown:
    "Your GitHub team membership could not be checked. Sign in again or ask an administrator.",
  gitlabGroupsUnknown:
    "Your GitLab group membership could not be checked. Sign in again or ask an administrator.",
  bitbucketWorkspacesUnknown:
    "Your Bitbucket workspace membership could not be checked. Sign in again or ask an administrator.",
  unreachable: "The sign-in provider could not be reached. Try again later or sign in another way.",
  failed: "The sign-in could not be completed. Sign in again or sign in another way.",
} as const;

export type LoginRefusal = keyof typeof LOGIN_REFUSALS;

export function loginRefusalMessage(code: unknown): string | null {
  if (code === undefined) return null;
  if (typeof code !== "string" || !Object.hasOwn(LOGIN_REFUSALS, code)) {
    return LOGIN_REFUSALS.failed;
  }
  return LOGIN_REFUSALS[code as LoginRefusal];
}
