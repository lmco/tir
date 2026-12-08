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
  | { reason: "unknownProvider" };

export type AccountCreation =
  | { outcome: "created"; user: User; identity: Identity }
  | ({ outcome: "refused" } & AccountCreationRefusal);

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

export function providerKind(
  config: Partial<AuthConfig>,
  providerUid: string,
): ExternalIdentityKind | null {
  const holds = (kind: ExternalIdentityKind) =>
    (config[kind] ?? []).some((provider) => provider.uid === providerUid);
  return EXTERNAL_KINDS.find(holds) ?? null;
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
  placeholder: { providerUid: string; email: string },
  config: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<AccountCreation> {
  const kind = providerKind(config, placeholder.providerUid);
  if (!kind) return { outcome: "refused", reason: "unknownProvider" };

  for (const address of new Set([account.email, placeholder.email])) {
    const reason = await addressRefusal(address, transaction);
    if (reason) return { outcome: "refused", reason, address };
  }

  const user = await insertUser(account, transaction);
  const identity = await Identity.create(
    {
      UserId: user.id,
      kind,
      placeholder: true,
      placeholderEmail: placeholder.email,
      pinnedProviderUids: [placeholder.providerUid],
    },
    { transaction },
  );
  return { outcome: "created", user, identity };
}
