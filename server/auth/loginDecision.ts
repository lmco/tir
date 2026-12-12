import type { RejectedKey } from "../../db/models/identity";

export type ExternalIdentityKind = "ldap" | "oidc" | "oauth";

export interface ExternalLogin {
  kind: ExternalIdentityKind;
  providerUid: string;
  externalKey: string;
  /** Several values only from LDAP. The first is the login's own address, the rest can only bind a placeholder. */
  email: string | string[];
  /** False only when the provider says the address is unverified. Leave it unset when the provider says nothing. */
  emailVerified?: boolean | null;
  name?: string | null;
  groups?: string[];
  grantedRoleId?: number | null;
}

export interface PlaceholderFact {
  id: number;
  UserId: number;
  placeholderEmail: string;
  externalKey: string | null;
  pinnedProviderUids: string[];
  rejectedKeys: RejectedKey[];
}

export interface LoginFacts {
  knownIdentity: { id: number; UserId: number } | null;
  /** Every placeholder Identity, bound or not, that holds one of the login's addresses. */
  placeholders: PlaceholderFact[];
  emailOwners: { id: number; email: string }[];
  requireVerifiedEmail: boolean;
  createAccounts: boolean;
}

export type LoginRejection =
  | "noEmail"
  | "addressHeldByTwoUsers"
  | "addressUnverified"
  | "accountCreationOff"
  | "providerDisabled";

export type LoginDecision =
  | { outcome: "known"; identityId: number; userId: number }
  | { outcome: "bind"; identityId: number; userId: number }
  | { outcome: "connectRequired"; userId: number }
  | { outcome: "create"; email: string }
  | { outcome: "rejected"; reason: LoginRejection };

export function loginAddresses(email: string | string[]): string[] {
  const values = Array.isArray(email) ? email : [email];
  return [...new Set(values.filter(Boolean))];
}

export function rejectsKey(
  rejectedKeys: RejectedKey[],
  login: Pick<ExternalLogin, "providerUid" | "externalKey">,
): boolean {
  return rejectedKeys.some(
    (key) => key.providerUid === login.providerUid && key.externalKey === login.externalKey,
  );
}

export function decideLogin(
  login: Pick<ExternalLogin, "providerUid" | "externalKey" | "email" | "emailVerified">,
  facts: LoginFacts,
): LoginDecision {
  const { knownIdentity, placeholders, emailOwners } = facts;
  if (knownIdentity) {
    return { outcome: "known", identityId: knownIdentity.id, userId: knownIdentity.UserId };
  }

  const addresses = loginAddresses(login.email);
  const primary = addresses[0];
  if (!primary) return { outcome: "rejected", reason: "noEmail" };

  const holdersOf = (address: string) =>
    new Set(placeholders.filter((p) => p.placeholderEmail === address).map((p) => p.UserId));
  const ownerOf = (address: string) => emailOwners.find((u) => u.email === address);
  const usersNamedBy = (address: string) => {
    const users = holdersOf(address);
    const owner = ownerOf(address);
    if (owner) users.add(owner.id);
    return users;
  };

  const addressUnverified = facts.requireVerifiedEmail && login.emailVerified === false;
  const bindable = placeholders
    .filter(
      (p) =>
        !addressUnverified &&
        p.externalKey === null &&
        addresses.includes(p.placeholderEmail) &&
        p.pinnedProviderUids.includes(login.providerUid) &&
        !rejectsKey(p.rejectedKeys, login) &&
        usersNamedBy(p.placeholderEmail).size === 1,
    )
    .sort((a, b) => a.id - b.id);

  const accountsInPlay = new Set([...usersNamedBy(primary), ...bindable.map((p) => p.UserId)]);
  if (bindable.length > 0 && accountsInPlay.size === 1) {
    return { outcome: "bind", identityId: bindable[0].id, userId: bindable[0].UserId };
  }

  const owner = ownerOf(primary);
  if (owner) return { outcome: "connectRequired", userId: owner.id };

  const holders = [...holdersOf(primary)];
  if (holders.length > 1) return { outcome: "rejected", reason: "addressHeldByTwoUsers" };
  if (holders.length === 1) return { outcome: "connectRequired", userId: holders[0] };

  if (addressUnverified) return { outcome: "rejected", reason: "addressUnverified" };
  if (!facts.createAccounts) return { outcome: "rejected", reason: "accountCreationOff" };
  return { outcome: "create", email: primary };
}

/** `otherGrants` are the stored grants of the User's other Identities, null for one that grants no role. */
export function roleAfterLogin(
  currentRoleId: number,
  loginGrant: number | null | undefined,
  otherGrants: (number | null | undefined)[],
): number {
  if (!loginGrant) return currentRoleId;
  const disagreement = otherGrants.some((grant) => Boolean(grant) && grant !== loginGrant);
  return disagreement ? currentRoleId : loginGrant;
}
