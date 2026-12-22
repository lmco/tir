import { anyAdminCanSignIn, isLastWorkingIdentity, type GuardIdentity } from "./identityGuard";
import type { GuardState } from "./identityGuardState";

export type RemovalRefusal =
  | "notFound"
  | "notOwnIdentity"
  | "beganAsPlaceholder"
  | "ownPlaceholder"
  | "lastWorkingIdentity"
  | "lockoutGuard";

export type RemovalDecision =
  | { outcome: "remove" }
  | { outcome: "refused"; reason: RemovalRefusal };

export interface RemovalRequest {
  userId: number;
  asAdmin: boolean;
}

export interface OwnedIdentity extends GuardIdentity {
  UserId: number;
}

export function decideRemoval(
  by: RemovalRequest,
  identityId: number,
  owned: OwnedIdentity[],
  guard: GuardState,
): RemovalDecision {
  const refused = (reason: RemovalRefusal) => ({ outcome: "refused", reason }) as const;
  const identity = owned.find((candidate) => candidate.id === identityId);
  if (!identity) return refused("notFound");

  const ownAccount = identity.UserId === by.userId;
  if (!by.asAdmin && !ownAccount) return refused("notOwnIdentity");
  if (identity.placeholder && ownAccount) {
    return refused(by.asAdmin ? "ownPlaceholder" : "beganAsPlaceholder");
  }
  if (isLastWorkingIdentity(owned, identityId, guard.available)) {
    return refused("lastWorkingIdentity");
  }
  if (removalLocksOut(identityId, guard)) return refused("lockoutGuard");
  return { outcome: "remove" };
}

function removalLocksOut(identityId: number, guard: GuardState): boolean {
  if (!anyAdminCanSignIn(guard.admins, guard.available)) return false;
  const admins = guard.admins.map((admin) => ({
    ...admin,
    Identities: admin.Identities.filter((identity) => identity.id !== identityId),
  }));
  return !anyAdminCanSignIn(admins, guard.available);
}
