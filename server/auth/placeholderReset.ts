import { Op, type Transaction } from "sequelize";
import { ConnectIntent, Identity, PendingConnect, Session, Token } from "../../db/models";
import { lockAccount } from "./accountLock";
import { isWorkingIdentity, signInAvailability } from "./identityGuard";
import { loadAdmins } from "./identityGuardState";
import {
  decideReset,
  identitiesAfterReset,
  type ResetCandidate,
  type ResetPlan,
  type ResetRefusal,
  type ResetRequest,
} from "./resetDecision";
import type { AuthConfig } from "~/types/auth";

const CANDIDATE_ATTRIBUTES = [
  "id",
  "UserId",
  "kind",
  "providerUid",
  "externalKey",
  "secret",
  "placeholder",
  "placeholderEmail",
  "pinnedProviderUids",
  "boundAt",
  "lastLogin",
  "passwordChangedAt",
  "creationDate",
  "rejectedKeys",
];

export interface ResetIdentityFacts {
  id: number;
  kind: string;
  providerUids: string[];
  providerUid: string | null;
  externalKey: string | null;
  placeholder: boolean;
  placeholderEmail: string | null;
  creationDate: string;
}

export interface RevokedToken {
  id: number;
  name: string;
  prefix: string;
  creationDate: string;
}

export interface ResetSummary {
  userId: number;
  identityId: number;
  kind: string;
  providerUid: string;
  externalKey: string;
  boundAt: string;
  lastLogin: string | null;
  placeholderEmail: string | null;
  pinnedProviderUids: string[];
  addedSinceBind: ResetIdentityFacts[];
  removed: ResetIdentityFacts[];
  kept: ResetIdentityFacts[];
  passwordsCleared: ResetIdentityFacts[];
  tokensRevoked: RevokedToken[];
  sessionsEnded: number;
  pendingConnectsDropped: number;
  connectIntentsDropped: number;
  workingSignInAfter: boolean;
}

export type ResetResult =
  | { outcome: "reset"; summary: ResetSummary }
  | { outcome: "refused"; reason: Exclude<ResetRefusal, "lockoutGuard"> }
  | { outcome: "refused"; reason: "lockoutGuard"; keepable: ResetIdentityFacts[] };

type ResetRefused = Extract<ResetResult, { outcome: "refused" }>;

interface Planned {
  plan: ResetPlan;
  owned: Identity[];
  tokens: Token[];
}

function candidateOf(identity: Identity): ResetCandidate {
  return {
    id: identity.id,
    UserId: identity.UserId,
    kind: identity.kind,
    providerUid: identity.providerUid,
    externalKey: identity.externalKey,
    secret: identity.secret,
    placeholder: identity.placeholder,
    pinnedProviderUids: identity.pinnedProviderUids,
    boundAt: identity.boundAt,
    passwordChangedAt: identity.passwordChangedAt,
    creationDate: identity.creationDate,
    rejectedKeys: identity.rejectedKeys,
  };
}

function identityFacts(identity: Identity): ResetIdentityFacts {
  return {
    id: identity.id,
    kind: identity.kind,
    providerUids: identity.providerUid ? [identity.providerUid] : identity.pinnedProviderUids,
    providerUid: identity.providerUid,
    externalKey: identity.externalKey,
    placeholder: identity.placeholder,
    placeholderEmail: identity.placeholderEmail,
    creationDate: identity.creationDate,
  };
}

async function planReset(
  request: ResetRequest,
  storedConfig: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<Planned | ResetRefused> {
  const owned = await Identity.findAll({
    where: { UserId: request.userId },
    attributes: CANDIDATE_ATTRIBUTES,
    order: [["id", "ASC"]],
    transaction,
  });
  const tokens = await Token.findAll({
    where: { UserId: request.userId },
    attributes: ["id", "name", "prefix", "creationDate"],
    order: [["id", "ASC"]],
    transaction,
  });
  const guard = {
    admins: await loadAdmins(transaction),
    available: signInAvailability(storedConfig),
  };
  const decision = decideReset(request, owned.map(candidateOf), tokens, guard);
  if (decision.outcome === "reset") return { plan: decision.plan, owned, tokens };
  if (decision.reason !== "lockoutGuard") return decision;
  const keepable = owned.filter((identity) => decision.keepable.includes(identity.id));
  return { ...decision, keepable: keepable.map(identityFacts) };
}

async function summarize(
  { plan, owned, tokens }: Planned,
  storedConfig: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<ResetSummary> {
  const facts = (ids: number[]) =>
    owned.filter((identity) => ids.includes(identity.id)).map(identityFacts);
  const identity = owned.find((candidate) => candidate.id === plan.identityId) as Identity;
  const where = { UserId: plan.userId };
  const available = signInAvailability(storedConfig);
  return {
    userId: plan.userId,
    identityId: plan.identityId,
    kind: identity.kind,
    providerUid: plan.clearedKey.providerUid,
    externalKey: plan.clearedKey.externalKey,
    boundAt: plan.boundAt,
    lastLogin: identity.lastLogin,
    placeholderEmail: identity.placeholderEmail,
    pinnedProviderUids: identity.pinnedProviderUids,
    addedSinceBind: facts(plan.addedSinceBindIds),
    removed: facts(plan.removedIdentityIds),
    kept: facts(plan.keptIdentityIds),
    passwordsCleared: facts(plan.clearedPasswordIdentityIds),
    tokensRevoked: tokens
      .filter((token) => plan.revokedTokenIds.includes(token.id))
      .map(({ id, name, prefix, creationDate }) => ({ id, name, prefix, creationDate })),
    sessionsEnded: await Session.count({ where, transaction }),
    pendingConnectsDropped: await PendingConnect.count({ where, transaction }),
    connectIntentsDropped: await ConnectIntent.count({ where, transaction }),
    workingSignInAfter: identitiesAfterReset(owned.map(candidateOf), plan).some((candidate) =>
      isWorkingIdentity(candidate, available),
    ),
  };
}

export async function previewReset(
  request: ResetRequest,
  storedConfig: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<ResetResult> {
  const planned = await planReset(request, storedConfig, transaction);
  if ("outcome" in planned) return planned;
  return { outcome: "reset", summary: await summarize(planned, storedConfig, transaction) };
}

async function applyReset(plan: ResetPlan, transaction: Transaction): Promise<void> {
  const [unbound] = await Identity.update(
    {
      providerUid: null,
      externalKey: null,
      boundAt: null,
      claimName: null,
      claimGroups: [],
      grantedRoleId: null,
      lastLogin: null,
      rejectedKeys: plan.rejectedKeys,
    },
    { where: { id: plan.identityId, ...plan.clearedKey }, transaction },
  );
  if (unbound !== 1) throw new Error(`Identity ${plan.identityId} changed during its reset.`);

  if (plan.removedIdentityIds.length > 0) {
    await Identity.destroy({ where: { id: { [Op.in]: plan.removedIdentityIds } }, transaction });
  }
  if (plan.clearedPasswordIdentityIds.length > 0) {
    await Identity.update(
      { secret: null, passwordChangedAt: null },
      { where: { id: { [Op.in]: plan.clearedPasswordIdentityIds } }, transaction },
    );
  }
  if (plan.revokedTokenIds.length > 0) {
    await Token.destroy({ where: { id: { [Op.in]: plan.revokedTokenIds } }, transaction });
  }
  const where = { UserId: plan.userId };
  await Session.destroy({ where, transaction });
  await PendingConnect.destroy({ where, transaction });
  await ConnectIntent.destroy({ where, transaction });
}

export async function resetPlaceholder(
  request: Required<ResetRequest>,
  storedConfig: Partial<AuthConfig>,
  transaction: Transaction,
): Promise<ResetResult> {
  await lockAccount(request.userId, transaction);
  const planned = await planReset(request, storedConfig, transaction);
  if ("outcome" in planned) return planned;
  const summary = await summarize(planned, storedConfig, transaction);
  await applyReset(planned.plan, transaction);
  return { outcome: "reset", summary };
}
