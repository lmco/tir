import { decideLogin, type ExternalLogin, type LoginFacts } from "./loginDecision";

export const PENDING_CONNECT_MINUTES = 10;

export type ProviderState = "enabled" | "disabled" | "gone";

export type ConnectRefusal =
  | "expired"
  | "otherAccount"
  | "keyHeldByAnotherAccount"
  | "providerGone"
  | "providerDisabled"
  | "providerAlreadyHeld"
  | "preparedForAnotherAccount";

export type PendingConnectRefusal = Exclude<ConnectRefusal, "preparedForAnotherAccount">;

export type SignedInConnectRefusal = Extract<
  ConnectRefusal,
  | "keyHeldByAnotherAccount"
  | "preparedForAnotherAccount"
  | "providerDisabled"
  | "providerAlreadyHeld"
>;

export type PendingConnectDecision =
  | { outcome: "attach" }
  | { outcome: "alreadyConnected" }
  | { outcome: "refused"; reason: PendingConnectRefusal };

export type SignedInConnectDecision =
  | { outcome: "attach" }
  | { outcome: "bindOwn"; identityId: number }
  | { outcome: "alreadyConnected" }
  | { outcome: "refused"; reason: Exclude<SignedInConnectRefusal, "providerDisabled"> };

export interface PendingConnectFacts {
  keyHolderUserId: number | null;
  provider: ProviderState;
  accountHoldsProvider: boolean;
}

export function pendingConnectExpiry(now: Date): string {
  return new Date(now.getTime() + PENDING_CONNECT_MINUTES * 60_000).toISOString();
}

export function decidePendingConnect(
  pending: { UserId: number; expiresAt: string },
  signedInUserId: number,
  facts: PendingConnectFacts,
  now: Date,
): PendingConnectDecision {
  const refused = (reason: PendingConnectRefusal) => ({ outcome: "refused", reason }) as const;
  if (Date.parse(pending.expiresAt) <= now.getTime()) return refused("expired");
  if (pending.UserId !== signedInUserId) return refused("otherAccount");
  if (facts.keyHolderUserId === signedInUserId) return { outcome: "alreadyConnected" };
  if (facts.keyHolderUserId !== null) return refused("keyHeldByAnotherAccount");
  if (facts.provider === "gone") return refused("providerGone");
  if (facts.provider === "disabled") return refused("providerDisabled");
  if (facts.accountHoldsProvider) return refused("providerAlreadyHeld");
  return { outcome: "attach" };
}

export function decideSignedInConnect(
  userId: number,
  login: Pick<ExternalLogin, "providerUid" | "externalKey" | "email" | "emailVerified">,
  facts: LoginFacts,
  accountHoldsProvider: boolean,
): SignedInConnectDecision {
  const known = facts.knownIdentity;
  if (known?.UserId === userId) return { outcome: "alreadyConnected" };
  if (known) return { outcome: "refused", reason: "keyHeldByAnotherAccount" };

  const asALogin = decideLogin(login, { ...facts, createAccounts: true });
  if (asALogin.outcome === "bind" && asALogin.userId === userId) {
    return { outcome: "bindOwn", identityId: asALogin.identityId };
  }
  if (asALogin.outcome === "bind") {
    return { outcome: "refused", reason: "preparedForAnotherAccount" };
  }
  if (accountHoldsProvider) return { outcome: "refused", reason: "providerAlreadyHeld" };
  return { outcome: "attach" };
}

export type ConnectSessionRefusal = "expired" | "otherSession";

export function decideConnectSession(
  started: { UserId: number; sessionHash: string | null; expiresAt: string },
  current: { userId: number; sessionHash: string } | null,
  now: Date,
): { outcome: "continue" } | { outcome: "refused"; reason: ConnectSessionRefusal } {
  if (Date.parse(started.expiresAt) <= now.getTime())
    return { outcome: "refused", reason: "expired" };
  const sameSession =
    current !== null &&
    current.userId === started.UserId &&
    current.sessionHash === started.sessionHash;
  if (!sameSession) return { outcome: "refused", reason: "otherSession" };
  return { outcome: "continue" };
}
