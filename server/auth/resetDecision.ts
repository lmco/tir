import type { RejectedKey } from "../../db/models/identity";
import { anyAdminCanSignIn, type GuardIdentity } from "./identityGuard";
import type { GuardState } from "./identityGuardState";

export interface ResetCandidate extends GuardIdentity {
  UserId: number;
  externalKey: string | null;
  boundAt: string | null;
  passwordChangedAt: string | null;
  creationDate: string;
  rejectedKeys: RejectedKey[];
}

export interface DatedToken {
  id: number;
  creationDate: string;
}

export interface PreviewedSignIn {
  id: number;
  providerUid: string | null;
  externalKey: string | null;
}

export interface PreviewedBind {
  providerUid: string;
  externalKey: string;
  boundAt: string;
  addedSinceBind: PreviewedSignIn[];
}

export interface ResetRequest {
  userId: number;
  identityId: number;
  keep: number[];
  previewed?: PreviewedBind;
}

export type ResetRefusal =
  | "notFound"
  | "notPlaceholder"
  | "changedSincePreview"
  | "notBound"
  | "bindTimeUnknown"
  | "laterPlaceholderBound"
  | "keepNotAddedSinceBind"
  | "lockoutGuard";

export interface ResetPlan {
  userId: number;
  identityId: number;
  boundAt: string;
  clearedKey: RejectedKey;
  rejectedKeys: RejectedKey[];
  addedSinceBindIds: number[];
  removedIdentityIds: number[];
  keptIdentityIds: number[];
  clearedPasswordIdentityIds: number[];
  revokedTokenIds: number[];
}

export type ResetDecision =
  | { outcome: "reset"; plan: ResetPlan }
  | { outcome: "refused"; reason: Exclude<ResetRefusal, "lockoutGuard"> }
  | { outcome: "refused"; reason: "lockoutGuard"; keepable: number[] };

export function atOrAfter(instant: number, stamp: string | null | undefined): boolean {
  if (!stamp) return false;
  const at = Date.parse(stamp);
  return Number.isFinite(at) && at >= instant;
}

function passwordSetSince(identity: ResetCandidate, boundAt: number, added: boolean): boolean {
  if (identity.kind !== "local" || !identity.secret) return false;
  return added || atOrAfter(boundAt, identity.passwordChangedAt);
}

function withClearedKey(rejectedKeys: RejectedKey[], cleared: RejectedKey): RejectedKey[] {
  const known = rejectedKeys.some(
    (key) => key.providerUid === cleared.providerUid && key.externalKey === cleared.externalKey,
  );
  return known ? rejectedKeys : [...rejectedKeys, cleared];
}

function bindDiffers(identity: ResetCandidate, previewed: PreviewedBind): boolean {
  return (
    identity.providerUid !== previewed.providerUid ||
    identity.externalKey !== previewed.externalKey ||
    Date.parse(identity.boundAt ?? "") !== Date.parse(previewed.boundAt)
  );
}

function sameSignIns(added: ResetCandidate[], previewed: PreviewedSignIn[]): boolean {
  const shown = new Map(previewed.map((signIn) => [signIn.id, signIn]));
  return (
    shown.size === previewed.length &&
    shown.size === added.length &&
    added.every((candidate) => {
      const signIn = shown.get(candidate.id);
      return (
        signIn !== undefined &&
        signIn.providerUid === candidate.providerUid &&
        signIn.externalKey === candidate.externalKey
      );
    })
  );
}

export function identitiesAfterReset<T extends GuardIdentity>(
  identities: T[],
  plan: ResetPlan,
): T[] {
  const removed = new Set(plan.removedIdentityIds);
  const cleared = new Set(plan.clearedPasswordIdentityIds);
  return identities
    .filter((identity) => !removed.has(identity.id))
    .map((identity) => {
      if (identity.id === plan.identityId) return { ...identity, providerUid: null };
      if (cleared.has(identity.id)) return { ...identity, secret: null };
      return identity;
    });
}

export function guardAfterReset(state: GuardState, plan: ResetPlan): GuardState {
  const admins = state.admins.map((admin) =>
    admin.id === plan.userId
      ? {
          ...admin,
          Identities: identitiesAfterReset(admin.Identities, plan).filter(
            (identity) => identity.id !== plan.identityId,
          ),
        }
      : admin,
  );
  return { admins, available: state.available };
}

function resetLocksOut(guard: GuardState, plan: ResetPlan): boolean {
  if (!anyAdminCanSignIn(guard.admins, guard.available)) return false;
  const after = guardAfterReset(guard, plan);
  return !anyAdminCanSignIn(after.admins, after.available);
}

export function decideReset(
  request: ResetRequest,
  owned: ResetCandidate[],
  tokens: DatedToken[],
  guard: GuardState,
): ResetDecision {
  const refused = (reason: Exclude<ResetRefusal, "lockoutGuard">) =>
    ({ outcome: "refused", reason }) as const;
  const identity = owned.find(
    (candidate) => candidate.id === request.identityId && candidate.UserId === request.userId,
  );
  if (!identity) return refused("notFound");
  if (!identity.placeholder) return refused("notPlaceholder");
  const { previewed } = request;
  if (previewed && bindDiffers(identity, previewed)) return refused("changedSincePreview");
  if (!identity.externalKey || !identity.providerUid) return refused("notBound");
  const boundAt = Date.parse(identity.boundAt ?? "");
  if (!Number.isFinite(boundAt)) return refused("bindTimeUnknown");

  const others = owned.filter((candidate) => candidate.id !== identity.id);
  const added = others.filter((candidate) => atOrAfter(boundAt, candidate.creationDate));
  const addedIds = added.map(({ id }) => id);
  if (previewed && !sameSignIns(added, previewed.addedSinceBind)) {
    return refused("changedSincePreview");
  }
  const older = others.filter((candidate) => !added.includes(candidate));
  const boundLater = older.some(
    (candidate) => candidate.placeholder && atOrAfter(boundAt, candidate.boundAt),
  );
  if (boundLater) return refused("laterPlaceholderBound");

  const removable = added.filter((candidate) => candidate.kind !== "local").map(({ id }) => id);
  if (request.keep.some((id) => !removable.includes(id))) return refused("keepNotAddedSinceBind");

  const clearedKey = { providerUid: identity.providerUid, externalKey: identity.externalKey };
  const plan: ResetPlan = {
    userId: request.userId,
    identityId: identity.id,
    boundAt: identity.boundAt as string,
    clearedKey,
    rejectedKeys: withClearedKey(identity.rejectedKeys, clearedKey),
    addedSinceBindIds: addedIds,
    removedIdentityIds: removable.filter((id) => !request.keep.includes(id)),
    keptIdentityIds: removable.filter((id) => request.keep.includes(id)),
    clearedPasswordIdentityIds: others
      .filter((candidate) => passwordSetSince(candidate, boundAt, added.includes(candidate)))
      .map(({ id }) => id),
    revokedTokenIds: tokens
      .filter((token) => atOrAfter(boundAt, token.creationDate))
      .map(({ id }) => id),
  };
  if (resetLocksOut(guard, plan)) {
    return { outcome: "refused", reason: "lockoutGuard", keepable: removable };
  }
  return { outcome: "reset", plan };
}
