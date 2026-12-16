import { randomBytes } from "node:crypto";
import { Op, type Transaction } from "sequelize";
import { Identity, PendingConnect } from "../../db/models";
import { utcNow } from "../../db/utcNow";
import { findProvider, holdsProvider } from "./accountCreation";
import { lockAccount } from "./accountLock";
import { secretHash } from "./connectIntent";
import {
  decidePendingConnect,
  decideSignedInConnect,
  pendingConnectExpiry,
  type SignedInConnectDecision,
  type PendingConnectRefusal,
  type ProviderState,
  type SignedInConnectRefusal,
} from "./connectDecision";
import {
  bindPlaceholder,
  BindNeedsLockError,
  loadLoginFacts,
  loginClaims,
  type ExternalLoginProfile,
} from "./externalLogin";
import type { SignInAvailability } from "./identityGuard";
import { loginAddresses, type ExternalIdentityKind } from "./loginDecision";
import type { AuthConfig } from "~/types/auth";

export interface HeldLogin {
  UserId: number;
  kind: string;
  providerUid: string;
  externalKey: string;
  email: string;
  expiresAt: string;
}

export type PendingConnectResult =
  | { outcome: "none" }
  | { outcome: "connected"; identity: Identity; pending: HeldLogin }
  | { outcome: "alreadyConnected"; pending: HeldLogin }
  | { outcome: "refused"; reason: PendingConnectRefusal; pending: HeldLogin };

export interface SignedInConnectSettings {
  requireVerifiedEmail: boolean;
  available: SignInAvailability;
  underLockoutGuardLock: boolean;
}

export type SignedInConnectResult =
  | { outcome: "connected" | "bound"; identity: Identity }
  | { outcome: "alreadyConnected" }
  | { outcome: "refused"; reason: SignedInConnectRefusal };

export interface HeldProfileConnect extends HeldLogin {
  holdId: string;
  sessionHash: string | null;
  login: ExternalLoginProfile;
}

export type ProfileHoldResult =
  | { outcome: "held"; token: string; expiresAt: string }
  | { outcome: "alreadyConnected" }
  | { outcome: "refused"; reason: SignedInConnectRefusal };

function heldLogin(pending: PendingConnect): HeldLogin {
  return {
    UserId: pending.UserId,
    kind: pending.kind,
    providerUid: pending.providerUid,
    externalKey: pending.externalKey,
    email: pending.email,
    expiresAt: pending.expiresAt,
  };
}

function dropExpired(now: Date, transaction: Transaction) {
  return PendingConnect.destroy({
    where: { expiresAt: { [Op.lte]: now.toISOString() } },
    transaction,
  });
}

export async function holdPendingConnect(
  login: ExternalLoginProfile,
  userId: number,
  transaction: Transaction,
  now = new Date(),
): Promise<{ token: string; expiresAt: string }> {
  await dropExpired(now, transaction);
  const token = randomBytes(32).toString("hex");
  const expiresAt = pendingConnectExpiry(now);
  await PendingConnect.create(
    {
      id: secretHash(token),
      UserId: userId,
      purpose: "signIn",
      kind: login.kind,
      providerUid: login.providerUid,
      externalKey: login.externalKey,
      email: loginAddresses(login.email)[0] ?? "",
      ...loginClaims(login),
      expiresAt,
    },
    { transaction },
  );
  return { token, expiresAt };
}

export async function heldLoginFor(
  token: string | undefined,
  transaction: Transaction,
  now = new Date(),
): Promise<HeldLogin | null> {
  if (!token) return null;
  const pending = await PendingConnect.findByPk(secretHash(token), { transaction });
  if (!pending || pending.purpose !== "signIn") return null;
  if (Date.parse(pending.expiresAt) <= now.getTime()) return null;
  return heldLogin(pending);
}

export async function dropPendingConnect(token: string | undefined, transaction: Transaction) {
  if (!token) return;
  await PendingConnect.destroy({
    where: { id: secretHash(token), purpose: "signIn" },
    transaction,
  });
}

export async function connectPendingLogin(
  token: string | undefined,
  userId: number,
  config: Partial<AuthConfig>,
  transaction: Transaction,
  clock = () => new Date(),
): Promise<PendingConnectResult> {
  if (!token) return { outcome: "none" };
  await lockAccount(userId, transaction);
  const pending = await PendingConnect.findByPk(secretHash(token), { transaction });
  if (!pending || pending.purpose !== "signIn") return { outcome: "none" };
  const taken = await PendingConnect.destroy({ where: { id: pending.id }, transaction });
  if (taken !== 1) return { outcome: "none" };

  const keyHolder = await Identity.findOne({
    where: { providerUid: pending.providerUid, externalKey: pending.externalKey },
    attributes: ["UserId"],
    transaction,
  });
  const facts = {
    keyHolderUserId: keyHolder?.UserId ?? null,
    provider: providerState(config, pending.providerUid),
    accountHoldsProvider: await holdsProvider(userId, pending.providerUid, transaction),
  };
  const decision = decidePendingConnect(pending, userId, facts, clock());
  const held = heldLogin(pending);
  if (decision.outcome !== "attach") return { ...decision, pending: held };

  const identity = await Identity.create(
    {
      UserId: userId,
      kind: pending.kind as ExternalIdentityKind,
      providerUid: pending.providerUid,
      externalKey: pending.externalKey,
      boundAt: utcNow(),
      claimName: pending.claimName,
      claimGroups: pending.claimGroups,
      grantedRoleId: pending.grantedRoleId,
    },
    { transaction },
  );
  return { outcome: "connected", identity, pending: held };
}

function providerState(config: Partial<AuthConfig>, providerUid: string): ProviderState {
  const provider = findProvider(config, providerUid);
  if (!provider) return "gone";
  return provider.enabled ? "enabled" : "disabled";
}

async function decideSignedIn(
  userId: number,
  login: ExternalLoginProfile,
  settings: Omit<SignedInConnectSettings, "underLockoutGuardLock">,
  transaction: Transaction,
): Promise<SignedInConnectDecision | { outcome: "refused"; reason: "providerDisabled" }> {
  if (!settings.available.enabledProviderUids.has(login.providerUid)) {
    return { outcome: "refused", reason: "providerDisabled" };
  }
  const facts = await loadLoginFacts(
    login,
    { requireVerifiedEmail: settings.requireVerifiedEmail, createAccounts: true },
    transaction,
  );
  const holdsIt = await holdsProvider(userId, login.providerUid, transaction);
  return decideSignedInConnect(userId, login, facts, holdsIt);
}

export async function connectSignedInLogin(
  userId: number,
  login: ExternalLoginProfile,
  settings: SignedInConnectSettings,
  transaction: Transaction,
): Promise<SignedInConnectResult> {
  await lockAccount(userId, transaction);
  const decision = await decideSignedIn(userId, login, settings, transaction);
  if (decision.outcome === "alreadyConnected" || decision.outcome === "refused") return decision;

  if (decision.outcome === "bindOwn") {
    if (!settings.underLockoutGuardLock) throw new BindNeedsLockError();
    const bound = await bindPlaceholder(decision.identityId, login, transaction);
    return { outcome: "bound", identity: await bound.update(loginClaims(login), { transaction }) };
  }

  const identity = await Identity.create(
    {
      UserId: userId,
      kind: login.kind,
      providerUid: login.providerUid,
      externalKey: login.externalKey,
      boundAt: utcNow(),
      ...loginClaims(login),
    },
    { transaction },
  );
  return { outcome: "connected", identity };
}

export async function holdProfileConnect(
  held: { userId: number; sessionHash: string },
  login: ExternalLoginProfile,
  settings: Omit<SignedInConnectSettings, "underLockoutGuardLock">,
  transaction: Transaction,
  now = new Date(),
): Promise<ProfileHoldResult> {
  const decision = await decideSignedIn(held.userId, login, settings, transaction);
  if (decision.outcome === "alreadyConnected" || decision.outcome === "refused") return decision;

  await dropExpired(now, transaction);
  await PendingConnect.destroy({
    where: { UserId: held.userId, purpose: "profile" },
    transaction,
  });
  const token = randomBytes(32).toString("hex");
  const expiresAt = pendingConnectExpiry(now);
  await PendingConnect.create(
    {
      id: secretHash(token),
      UserId: held.userId,
      purpose: "profile",
      sessionHash: held.sessionHash,
      kind: login.kind,
      providerUid: login.providerUid,
      externalKey: login.externalKey,
      email: loginAddresses(login.email)[0] ?? "",
      emailVerified: login.emailVerified ?? null,
      ...loginClaims(login),
      expiresAt,
    },
    { transaction },
  );
  return { outcome: "held", token, expiresAt };
}

function heldProfileConnect(pending: PendingConnect): HeldProfileConnect {
  return {
    ...heldLogin(pending),
    holdId: secretHash(pending.id),
    sessionHash: pending.sessionHash,
    login: {
      kind: pending.kind as ExternalIdentityKind,
      providerUid: pending.providerUid,
      externalKey: pending.externalKey,
      email: pending.email,
      emailVerified: pending.emailVerified,
      name: pending.claimName,
      groups: pending.claimGroups,
      grantedRoleId: pending.grantedRoleId,
      firstName: "",
      lastName: "",
    },
  };
}

async function findProfileConnect(token: string | undefined, transaction: Transaction) {
  if (!token) return null;
  const pending = await PendingConnect.findByPk(secretHash(token), { transaction });
  if (!pending || pending.purpose !== "profile") return null;
  return pending;
}

export async function profileConnectFor(
  token: string | undefined,
  transaction: Transaction,
): Promise<HeldProfileConnect | null> {
  const pending = await findProfileConnect(token, transaction);
  return pending && heldProfileConnect(pending);
}

export async function takeProfileConnect(
  token: string | undefined,
  transaction: Transaction,
): Promise<HeldProfileConnect | null> {
  const pending = await findProfileConnect(token, transaction);
  if (!pending) return null;
  const taken = await PendingConnect.destroy({ where: { id: pending.id }, transaction });
  if (taken !== 1) return null;
  return heldProfileConnect(pending);
}

export async function dropProfileConnect(
  token: string | undefined,
  userId: number,
  transaction: Transaction,
) {
  if (!token) return;
  await PendingConnect.destroy({
    where: { id: secretHash(token), UserId: userId, purpose: "profile" },
    transaction,
  });
}
