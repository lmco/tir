import type { Transaction } from "sequelize";
import { Identity, User } from "../../db/models";
import {
  anyAdminCanSignIn,
  isLastWorkingIdentity,
  signInAvailability,
  type GuardIdentity,
  type GuardUser,
  type SignInAvailability,
} from "./identityGuard";
import { directoryKeyAttribute } from "./ldapUtils";
import type { AuthConfig } from "~/types/auth";

const ADMIN_ROLE_ID = 1;
const GUARD_ATTRIBUTES = [
  "id",
  "kind",
  "providerUid",
  "secret",
  "placeholder",
  "pinnedProviderUids",
] as const;

export type GuardedChange =
  | { type: "signInSettingsSaved"; config: Partial<AuthConfig> }
  | { type: "roleLowered"; userId: number }
  | { type: "accountDeleted"; userId: number }
  | { type: "identityRemoved"; identityId: number };

export interface GuardState {
  admins: GuardUser[];
  available: SignInAvailability;
}

function guardIdentity(identity: Identity): GuardIdentity {
  return {
    id: identity.id,
    kind: identity.kind,
    providerUid: identity.providerUid,
    secret: identity.secret,
    placeholder: identity.placeholder,
    pinnedProviderUids: identity.pinnedProviderUids,
  };
}

export async function loadAdmins(transaction: Transaction): Promise<GuardUser[]> {
  const admins = await User.findAll({
    where: { UserRoleId: ADMIN_ROLE_ID },
    attributes: ["id", "UserRoleId"],
    include: [{ model: Identity, attributes: [...GUARD_ATTRIBUTES] }],
    transaction,
  });
  return admins.map((admin) => ({
    id: admin.id,
    UserRoleId: admin.UserRoleId,
    Identities: (admin.Identities ?? []).map(guardIdentity),
  }));
}

type LdapKeySettings = { uid?: string; template?: string; keyAttribute?: string };

function rekeyedProviderUids(stored: Partial<AuthConfig>, saved: Partial<AuthConfig>): Set<string> {
  const effectiveKey = (provider: LdapKeySettings) =>
    directoryKeyAttribute({ template: provider.template ?? "", ...provider }).toLowerCase();
  const storedKeys = new Map<string, string>();
  for (const provider of stored.ldap ?? []) {
    if (provider.uid) storedKeys.set(provider.uid, effectiveKey(provider));
  }
  const rekeyed = (saved.ldap ?? []).filter((provider) => {
    if (!provider.uid || !storedKeys.has(provider.uid)) return false;
    return storedKeys.get(provider.uid) !== effectiveKey(provider);
  });
  return new Set(rekeyed.map((provider) => provider.uid as string));
}

export function guardStateAfter(
  state: GuardState,
  change: GuardedChange,
  storedConfig: Partial<AuthConfig>,
): GuardState {
  if (change.type === "signInSettingsSaved") {
    const rekeyed = rekeyedProviderUids(storedConfig, change.config);
    const admins = state.admins.map((admin) => ({
      ...admin,
      Identities: admin.Identities.filter(
        (identity) => !identity.providerUid || !rekeyed.has(identity.providerUid),
      ),
    }));
    return { admins, available: signInAvailability(change.config) };
  }
  if (change.type === "identityRemoved") {
    const admins = state.admins.map((admin) => ({
      ...admin,
      Identities: admin.Identities.filter((identity) => identity.id !== change.identityId),
    }));
    return { admins, available: state.available };
  }
  return {
    admins: state.admins.filter((admin) => admin.id !== change.userId),
    available: state.available,
  };
}

export async function changeLocksOut(
  change: GuardedChange,
  storedConfig: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<boolean> {
  const before = {
    admins: await loadAdmins(transaction),
    available: signInAvailability(storedConfig),
  };
  if (!anyAdminCanSignIn(before.admins, before.available)) return false;
  const after = guardStateAfter(before, change, storedConfig);
  return !anyAdminCanSignIn(after.admins, after.available);
}

export async function removesLastWorkingIdentity(
  identityId: number,
  storedConfig: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<boolean> {
  const identity = await Identity.findByPk(identityId, { attributes: ["UserId"], transaction });
  if (!identity) return false;
  const owned = await Identity.findAll({
    where: { UserId: identity.UserId },
    attributes: [...GUARD_ATTRIBUTES],
    transaction,
  });
  return isLastWorkingIdentity(
    owned.map(guardIdentity),
    identityId,
    signInAvailability(storedConfig),
  );
}
