import type { Transaction } from "sequelize";
import { Identity } from "../../db/models";
import { decideRemoval, type RemovalRefusal, type RemovalRequest } from "./removalDecision";
import { signInAvailability } from "./identityGuard";
import { loadAdmins } from "./identityGuardState";
import type { AuthConfig } from "~/types/auth";

export interface RemovedIdentity {
  id: number;
  UserId: number;
  kind: string;
  providerUids: string[];
  placeholder: boolean;
  placeholderEmail: string | null;
  bound: boolean;
}

export type RemovalResult =
  | { outcome: "removed"; identity: RemovedIdentity }
  | { outcome: "refused"; reason: RemovalRefusal; UserId: number };

const OWNED_ATTRIBUTES = [
  "id",
  "UserId",
  "kind",
  "providerUid",
  "externalKey",
  "secret",
  "placeholder",
  "placeholderEmail",
  "pinnedProviderUids",
];

function removedIdentity(identity: Identity): RemovedIdentity {
  return {
    id: identity.id,
    UserId: identity.UserId,
    kind: identity.kind,
    providerUids: identity.providerUid ? [identity.providerUid] : identity.pinnedProviderUids,
    placeholder: identity.placeholder,
    placeholderEmail: identity.placeholderEmail,
    bound: Boolean(identity.externalKey),
  };
}

export async function removeIdentity(
  by: RemovalRequest,
  target: { userId: number; identityId: number },
  storedConfig: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<RemovalResult> {
  const { userId, identityId } = target;
  const owned = await Identity.findAll({
    where: { UserId: userId },
    attributes: OWNED_ATTRIBUTES,
    transaction,
  });
  const guard = {
    admins: await loadAdmins(transaction),
    available: signInAvailability(storedConfig),
  };
  const decision = decideRemoval(by, identityId, owned, guard);
  if (decision.outcome === "refused") return { ...decision, UserId: userId };

  const identity = owned.find((candidate) => candidate.id === identityId) as Identity;
  await identity.destroy({ transaction });
  return { outcome: "removed", identity: removedIdentity(identity) };
}
