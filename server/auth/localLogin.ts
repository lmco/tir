import type { Transaction } from "sequelize";
import { Identity, User } from "../../db/models";
import { utcNow } from "../../db/utcNow";
import { lockAccount } from "./accountLock";
import type { SignInAvailability } from "./identityGuard";
import { hashLocalSecret, verifyLocalSecret } from "./localSecret";

const KEEP_THE_SECRET_OUT_OF_THE_SQL_LOG = { logging: false } as const;

export type LocalLoginRefusal = "unknownEmail" | "localSignInOff" | "noPassword" | "wrongPassword";

export type LocalLoginResult =
  | { outcome: "signedIn"; user: User; identity: Identity }
  | { outcome: "refused"; reason: LocalLoginRefusal; userId: number | null };

export interface LocalLoginSettings {
  secretKey: string;
  available: Pick<SignInAvailability, "local">;
}

const localIdentityOf = (userId: number, transaction: Transaction) =>
  Identity.findOne({ where: { UserId: userId, kind: "local" }, transaction });

const lockedLocalIdentityOf = (userId: number, transaction: Transaction) =>
  Identity.findOne({
    where: { UserId: userId, kind: "local" },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

export async function signInLocal(
  credentials: { email: string; password: string },
  settings: LocalLoginSettings,
  transaction: Transaction,
): Promise<LocalLoginResult> {
  const user = await User.findOne({ where: { email: credentials.email }, transaction });
  if (!user) return { outcome: "refused", reason: "unknownEmail", userId: null };

  const refused = (reason: LocalLoginRefusal) =>
    ({ outcome: "refused", reason, userId: user.id }) as const;
  if (!settings.available.local) return refused("localSignInOff");

  await lockAccount(user.id, transaction);
  const identity = await lockedLocalIdentityOf(user.id, transaction);
  if (!identity?.secret) return refused("noPassword");
  if (!verifyLocalSecret(credentials.password, identity.secret, settings.secretKey)) {
    return refused("wrongPassword");
  }

  await identity.update({ lastLogin: utcNow() }, { transaction });
  return { outcome: "signedIn", user, identity };
}

export async function setLocalPassword(
  userId: number,
  password: string,
  secretKey: string,
  transaction: Transaction,
): Promise<{ identity: Identity; created: boolean }> {
  const credential = { secret: hashLocalSecret(password, secretKey), passwordChangedAt: utcNow() };
  const options = { transaction, ...KEEP_THE_SECRET_OUT_OF_THE_SQL_LOG };

  const existing = await localIdentityOf(userId, transaction);
  if (existing) return { identity: await existing.update(credential, options), created: false };

  const identity = await Identity.create({ UserId: userId, kind: "local", ...credential }, options);
  return { identity, created: true };
}
