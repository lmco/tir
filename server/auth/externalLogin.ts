import { DateTime } from "luxon";
import { Op, type Transaction } from "sequelize";
import { Identity, User } from "../../db/models";
import { utcNow } from "../../db/utcNow";
import { lockAccount } from "./accountLock";
import { demotionLocksOut, type SignInAvailability } from "./identityGuard";
import { loadAdmins } from "./identityGuardState";
import {
  decideLogin,
  loginAddresses,
  roleAfterLogin,
  type ExternalLogin,
  type LoginDecision,
  type LoginFacts,
  type LoginRejection,
} from "./loginDecision";

const ADMIN_ROLE_ID = 1;
const USER_ROLE_ID = 2;
const DEFAULT_TIMEZONE_ID = 1;

export interface ExternalLoginProfile extends ExternalLogin {
  firstName: string;
  lastName: string;
}

export interface ExternalLoginSettings {
  requireVerifiedEmail: boolean;
  createAccounts: boolean;
  available: SignInAvailability;
  underLockoutGuardLock: boolean;
}

export interface RoleSync {
  from: number;
  to: number;
  demotionKept: boolean;
}

export type ExternalLoginResult =
  | { outcome: "known" | "bind" | "create"; user: User; identity: Identity; role: RoleSync }
  | { outcome: "connectRequired"; userId: number }
  | { outcome: "rejected"; reason: LoginRejection };

export class PlaceholderAlreadyBoundError extends Error {
  constructor(identityId: number) {
    super(`Identity ${identityId} was bound by another login.`);
  }
}

export class SignInRemovedError extends Error {
  constructor(identityId: number) {
    super(`Identity ${identityId} was removed or reset during the login.`);
  }
}

export class BindNeedsLockError extends Error {
  constructor() {
    super("Binding a placeholder needs the lockout guard lock.");
  }
}

export function loginCanLowerARole(login: Pick<ExternalLogin, "grantedRoleId">): boolean {
  return Boolean(login.grantedRoleId) && login.grantedRoleId !== ADMIN_ROLE_ID;
}

export async function loadLoginFacts(
  login: Pick<ExternalLogin, "providerUid" | "externalKey" | "email">,
  settings: Pick<ExternalLoginSettings, "requireVerifiedEmail" | "createAccounts">,
  transaction: Transaction,
): Promise<LoginFacts> {
  const { requireVerifiedEmail, createAccounts } = settings;
  const nothingByEmail = {
    placeholders: [],
    emailOwners: [],
    requireVerifiedEmail,
    createAccounts,
  };

  const knownIdentity = await Identity.findOne({
    where: { providerUid: login.providerUid, externalKey: login.externalKey },
    attributes: ["id", "UserId"],
    transaction,
  });
  if (knownIdentity) {
    return {
      ...nothingByEmail,
      knownIdentity: { id: knownIdentity.id, UserId: knownIdentity.UserId },
    };
  }

  const addresses = loginAddresses(login.email);
  if (addresses.length === 0) return { ...nothingByEmail, knownIdentity: null };

  const placeholders = await Identity.findAll({
    where: { placeholder: true, placeholderEmail: { [Op.in]: addresses } },
    transaction,
  });
  const emailOwners = await User.findAll({
    where: { email: { [Op.in]: addresses } },
    attributes: ["id", "email"],
    transaction,
  });

  return {
    knownIdentity: null,
    placeholders: placeholders.map((p) => ({
      id: p.id,
      UserId: p.UserId,
      placeholderEmail: p.placeholderEmail as string,
      externalKey: p.externalKey,
      pinnedProviderUids: p.pinnedProviderUids,
      rejectedKeys: p.rejectedKeys,
    })),
    emailOwners: emailOwners.map((u) => ({ id: u.id, email: u.email })),
    requireVerifiedEmail,
    createAccounts,
  };
}

async function createAccount(
  login: ExternalLoginProfile,
  email: string,
  transaction: Transaction,
): Promise<Identity> {
  const now = DateTime.now().toISO();
  const user = await User.create(
    {
      firstName: login.firstName,
      lastName: login.lastName,
      email,
      UserRoleId: login.grantedRoleId ?? USER_ROLE_ID,
      TimezoneId: DEFAULT_TIMEZONE_ID,
      creationDate: now,
      lastUpdate: now,
    },
    { transaction },
  );
  return Identity.create(
    {
      UserId: user.id,
      kind: login.kind,
      providerUid: login.providerUid,
      externalKey: login.externalKey,
      boundAt: utcNow(),
    },
    { transaction },
  );
}

export async function bindPlaceholder(
  identityId: number,
  login: ExternalLogin,
  transaction: Transaction,
): Promise<Identity> {
  const [bound] = await Identity.update(
    { providerUid: login.providerUid, externalKey: login.externalKey, boundAt: utcNow() },
    { where: { id: identityId, externalKey: null }, transaction },
  );
  if (bound !== 1) throw new PlaceholderAlreadyBoundError(identityId);
  return Identity.findByPk(identityId, { transaction, rejectOnEmpty: true });
}

export function loginClaims(login: ExternalLoginProfile) {
  const reportedName = login.name || `${login.firstName} ${login.lastName}`.trim();
  return {
    claimName: reportedName || null,
    claimGroups: login.groups ?? [],
    grantedRoleId: login.grantedRoleId ?? null,
  };
}

async function recordLogin(
  identity: Identity,
  login: ExternalLoginProfile,
  transaction: Transaction,
): Promise<void> {
  const recorded = { ...loginClaims(login), lastLogin: utcNow() };
  const [changed] = await Identity.update(recorded, {
    where: { id: identity.id, providerUid: login.providerUid, externalKey: login.externalKey },
    transaction,
  });
  if (changed !== 1) throw new SignInRemovedError(identity.id);
  identity.set(recorded);
}

async function syncRole(
  user: User,
  identity: Identity,
  login: ExternalLogin,
  available: SignInAvailability,
  transaction: Transaction,
): Promise<RoleSync> {
  const from = user.UserRoleId;
  const others = await Identity.findAll({
    where: { UserId: user.id, id: { [Op.ne]: identity.id } },
    attributes: ["grantedRoleId"],
    transaction,
  });
  const to = roleAfterLogin(
    from,
    login.grantedRoleId,
    others.map((other) => other.grantedRoleId),
  );
  if (to === from) return { from, to, demotionKept: false };

  const lowersAnAdmin = from === ADMIN_ROLE_ID;
  if (lowersAnAdmin && demotionLocksOut(await loadAdmins(transaction), user.id, available)) {
    return { from, to: from, demotionKept: true };
  }
  await user.update({ UserRoleId: to, lastUpdate: DateTime.now().toISO() }, { transaction });
  return { from, to, demotionKept: false };
}

async function knownIdentity(
  identityId: number,
  login: ExternalLogin,
  transaction: Transaction,
): Promise<Identity> {
  const identity = await Identity.findByPk(identityId, { transaction });
  const sameBinding =
    identity?.providerUid === login.providerUid && identity.externalKey === login.externalKey;
  if (!identity || !sameBinding) throw new SignInRemovedError(identityId);
  return identity;
}

function identityOf(
  decision: Extract<LoginDecision, { outcome: "known" | "bind" | "create" }>,
  login: ExternalLoginProfile,
  transaction: Transaction,
): Promise<Identity> {
  if (decision.outcome === "create") return createAccount(login, decision.email, transaction);
  if (decision.outcome === "bind") return bindPlaceholder(decision.identityId, login, transaction);
  return knownIdentity(decision.identityId, login, transaction);
}

export async function signInExternal(
  login: ExternalLoginProfile,
  settings: ExternalLoginSettings,
  transaction: Transaction,
): Promise<ExternalLoginResult> {
  const decision = decideLogin(login, await loadLoginFacts(login, settings, transaction));
  if (decision.outcome === "rejected" || decision.outcome === "connectRequired") return decision;
  if (decision.outcome === "bind") {
    if (!settings.underLockoutGuardLock) throw new BindNeedsLockError();
    if (!settings.available.enabledProviderUids.has(login.providerUid)) {
      return { outcome: "rejected", reason: "providerDisabled" };
    }
  }

  if (decision.outcome !== "create") await lockAccount(decision.userId, transaction);
  const identity = await identityOf(decision, login, transaction);
  await recordLogin(identity, login, transaction);

  const user = await User.findByPk(identity.UserId, { transaction, rejectOnEmpty: true });
  const role = await syncRole(user, identity, login, settings.available, transaction);
  return { outcome: decision.outcome, user, identity, role };
}
