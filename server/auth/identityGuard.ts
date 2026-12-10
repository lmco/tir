import type { AuthConfig } from "~/types/auth";

const ADMIN_ROLE_ID = 1;

export const LOCKOUT_REFUSAL = "This change would leave no administrator able to sign in.";

export interface GuardIdentity {
  id: number;
  kind: string;
  providerUid: string | null;
  secret: string | null;
  placeholder: boolean;
  pinnedProviderUids: string[];
}

export interface GuardUser {
  id: number;
  UserRoleId?: number | null;
  Identities: GuardIdentity[];
}

export interface SignInAvailability {
  local: boolean;
  /** Identifiers of the providers that exist and are enabled. */
  providerUids: ReadonlySet<string>;
}

export function signInAvailability(cfg: Partial<AuthConfig>): SignInAvailability {
  const providers = [...(cfg.ldap ?? []), ...(cfg.oidc ?? []), ...(cfg.oauth ?? [])];
  const enabledUids = providers.filter((p) => p.enable && p.uid).map((p) => p.uid as string);
  const anyProviderEnabled = providers.some((p) => p.enable);
  return {
    // The server falls back to local sign-in when nothing is enabled, as availableMethods has it.
    local: cfg.local?.enable === true || !anyProviderEnabled,
    providerUids: new Set(enabledUids),
  };
}

export function isWorkingIdentity(identity: GuardIdentity, available: SignInAvailability): boolean {
  if (identity.kind === "local") return available.local && Boolean(identity.secret);
  if (identity.providerUid) return available.providerUids.has(identity.providerUid);
  if (!identity.placeholder) return false;
  return identity.pinnedProviderUids.some((uid) => available.providerUids.has(uid));
}

export function isLastWorkingIdentity(
  identities: GuardIdentity[],
  identityId: number,
  available: SignInAvailability,
): boolean {
  const working = identities.filter((identity) => isWorkingIdentity(identity, available));
  return working.length === 1 && working[0].id === identityId;
}

export function anyAdminCanSignIn(users: GuardUser[], available: SignInAvailability): boolean {
  return users.some(
    (user) =>
      user.UserRoleId === ADMIN_ROLE_ID &&
      user.Identities.some((identity) => isWorkingIdentity(identity, available)),
  );
}

export function demotionLocksOut(
  users: GuardUser[],
  userId: number,
  available: SignInAvailability,
): boolean {
  if (!anyAdminCanSignIn(users, available)) return false;
  return !anyAdminCanSignIn(
    users.filter((user) => user.id !== userId),
    available,
  );
}
