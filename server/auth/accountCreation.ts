import { DateTime } from "luxon";
import { Op, type Transaction } from "sequelize";
import { Identity, User } from "../../db/models";
import { setLocalPassword } from "./localLogin";
import type { ExternalIdentityKind } from "./loginDecision";
import type { AuthConfig } from "~/types/auth";

const EXTERNAL_KINDS: ExternalIdentityKind[] = ["ldap", "oidc", "oauth"];

export interface NewAccount {
  firstName: string;
  lastName: string;
  email: string;
  UserRoleId: number;
  TimezoneId: number;
}

export type AddressRefusal = "heldByAnAccount" | "heldByAPlaceholder";

export type AccountCreationRefusal =
  | { reason: AddressRefusal; address: string }
  | { reason: "unknownProvider" | "providerDisabled" };

export type AccountCreation =
  | { outcome: "created"; user: User; identity: Identity }
  | ({ outcome: "refused" } & AccountCreationRefusal);

export interface NewPlaceholder {
  providerUid: string;
  email: string;
}

export type AttachRefusal =
  | { reason: AddressRefusal; address: string }
  | { reason: "unknownProvider" | "providerDisabled" | "providerAlreadyHeld" };

export type PlaceholderAttach =
  | { outcome: "attached"; identity: Identity }
  | ({ outcome: "refused" } & AttachRefusal);

export async function addressRefusal(
  address: string,
  transaction: Transaction,
  exceptUserId?: number,
): Promise<AddressRefusal | null> {
  const someoneElse = exceptUserId === undefined ? {} : { [Op.ne]: exceptUserId };
  const owner = await User.findOne({
    where: { email: address, id: { [Op.not]: null, ...someoneElse } },
    attributes: ["id"],
    transaction,
  });
  if (owner) return "heldByAnAccount";

  const placeholder = await Identity.findOne({
    where: {
      placeholder: true,
      placeholderEmail: address,
      UserId: { [Op.not]: null, ...someoneElse },
    },
    attributes: ["id"],
    transaction,
  });
  return placeholder ? "heldByAPlaceholder" : null;
}

export function findProvider(config: Partial<AuthConfig>, providerUid: string) {
  for (const kind of EXTERNAL_KINDS) {
    const provider = (config[kind] ?? []).find((candidate) => candidate.uid === providerUid);
    if (provider) return { kind, enabled: provider.enable };
  }
  return null;
}

function addPlaceholder(
  userId: number,
  kind: ExternalIdentityKind,
  placeholder: NewPlaceholder,
  transaction: Transaction,
) {
  return Identity.create(
    {
      UserId: userId,
      kind,
      placeholder: true,
      placeholderEmail: placeholder.email,
      pinnedProviderUids: [placeholder.providerUid],
    },
    { transaction },
  );
}

export async function lockAccount(userId: number, transaction: Transaction): Promise<void> {
  await User.findByPk(userId, { attributes: ["id"], transaction, lock: transaction.LOCK.UPDATE });
}

export async function holdsProvider(userId: number, providerUid: string, transaction: Transaction) {
  const identities = await Identity.findAll({
    where: { UserId: userId },
    attributes: ["providerUid", "pinnedProviderUids"],
    transaction,
  });
  return identities.some((identity) =>
    identity.providerUid
      ? identity.providerUid === providerUid
      : identity.pinnedProviderUids.includes(providerUid),
  );
}

function insertUser(account: NewAccount, transaction: Transaction) {
  const now = DateTime.now().toISO();
  return User.create({ ...account, creationDate: now, lastUpdate: now }, { transaction });
}

export async function createAccountWithPassword(
  account: NewAccount,
  password: string,
  secretKey: string,
  transaction: Transaction,
): Promise<AccountCreation> {
  const reason = await addressRefusal(account.email, transaction);
  if (reason) return { outcome: "refused", reason, address: account.email };

  const user = await insertUser(account, transaction);
  const { identity } = await setLocalPassword(user.id, password, secretKey, transaction);
  return { outcome: "created", user, identity };
}

export async function createAccountWithPlaceholder(
  account: NewAccount,
  placeholder: NewPlaceholder,
  config: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<AccountCreation> {
  const provider = findProvider(config, placeholder.providerUid);
  if (!provider) return { outcome: "refused", reason: "unknownProvider" };
  if (!provider.enabled) return { outcome: "refused", reason: "providerDisabled" };

  for (const address of new Set([account.email, placeholder.email])) {
    const reason = await addressRefusal(address, transaction);
    if (reason) return { outcome: "refused", reason, address };
  }

  const user = await insertUser(account, transaction);
  const identity = await addPlaceholder(user.id, provider.kind, placeholder, transaction);
  return { outcome: "created", user, identity };
}

export async function attachPlaceholder(
  userId: number,
  placeholder: NewPlaceholder,
  config: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<PlaceholderAttach> {
  const provider = findProvider(config, placeholder.providerUid);
  if (!provider) return { outcome: "refused", reason: "unknownProvider" };
  if (!provider.enabled) return { outcome: "refused", reason: "providerDisabled" };
  await lockAccount(userId, transaction);
  if (await holdsProvider(userId, placeholder.providerUid, transaction)) {
    return { outcome: "refused", reason: "providerAlreadyHeld" };
  }

  const reason = await addressRefusal(placeholder.email, transaction, userId);
  if (reason) return { outcome: "refused", reason, address: placeholder.email };

  const identity = await addPlaceholder(userId, provider.kind, placeholder, transaction);
  return { outcome: "attached", identity };
}
