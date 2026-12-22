import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { createError, type H3Event } from "h3";
import type { Transaction } from "sequelize";
import { auditLogger } from "./auditLogger";
import { auditRule, type BestEffortEvent, type ChangeEvent, type SessionEvent } from "./catalog";
import { auditSettings } from "./settings";
import { resolveSourceAddress } from "./sourceAddress";
import { AuditLog, User } from "~/db/models";

export const SYSTEM = Symbol("audit.system");
export type AuditSource = H3Event | typeof SYSTEM;

const MAX_TEXT_LENGTH = 512;

interface AuditActor {
  userId: number;
  label: string;
  authMethod: string | null;
  sessionRef: string | null;
}

export interface AuditTarget {
  type: string;
  id?: string | number;
  label?: string;
  affectedUserId?: number;
}

export interface AuditFields {
  target?: AuditTarget;
  relatedUserId?: number;
  detail?: Record<string, unknown>;
}

type AuditRow = Omit<AuditLog["dataValues"], "id">;

const actors = new WeakMap<H3Event, AuditActor>();

const hashSessionId = (sessionId: string) => createHash("sha256").update(sessionId).digest("hex");
const clip = (value: string | undefined) => value?.slice(0, MAX_TEXT_LENGTH) ?? null;
const pathWithoutQuery = (path: string) => path.split("?")[0];

export function setAuditActor(
  event: H3Event,
  user: { id: number; email: string },
  session: { id: string; authMethod: string },
) {
  actors.set(event, {
    userId: user.id,
    label: user.email,
    authMethod: session.authMethod,
    sessionRef: hashSessionId(session.id),
  });
}

export function setTokenAuditActor(
  event: H3Event,
  user: { id: number; email: string },
  tokenId: number,
) {
  actors.set(event, {
    userId: user.id,
    label: user.email,
    authMethod: "token",
    sessionRef: `token:${tokenId}`,
  });
}

function buildRow(
  source: AuditSource,
  entry: { action: string; outcome: string } & AuditFields,
  actor?: AuditActor,
): AuditRow {
  const rule = auditRule(entry.action, entry.outcome);
  const { target, detail } = entry;
  const row: AuditRow = {
    time: new Date().toISOString(),
    action: entry.action,
    outcome: entry.outcome,
    actorUserId: null,
    actorLabel: null,
    actorAuthMethod: null,
    actorIdentityId: null,
    targetType: target?.type ?? null,
    targetId: target?.id === undefined ? null : String(target.id),
    targetLabel: clip(target?.label),
    targetUserId: target?.affectedUserId ?? null,
    relatedUserId: entry.relatedUserId ?? null,
    sourceIp: null,
    sessionRef: null,
    userAgent: null,
    method: null,
    route: null,
    instance: hostname(),
    detail: detail ?? null,
  };
  if (source === SYSTEM) return row;

  actor ??= actors.get(source);
  if (!actor && !rule.allowsNoActor) {
    throw new Error(
      `Audit event ${entry.action} needs an actor, and this request has no session user.`,
    );
  }
  const { req } = source.node;
  const address = resolveSourceAddress(
    req.socket?.remoteAddress,
    req.headers["x-forwarded-for"],
    auditSettings().trustedProxyDepth,
  );
  return {
    ...row,
    actorUserId: actor?.userId ?? null,
    actorLabel: actor?.label ?? null,
    actorAuthMethod: actor?.authMethod ?? null,
    sourceIp: address.sourceIp,
    sessionRef: actor?.sessionRef ?? null,
    userAgent: clip(req.headers["user-agent"]),
    method: req.method ?? null,
    route: clip(pathWithoutQuery(source.path)),
    detail: address.forwardedFor ? { ...detail, forwardedFor: address.forwardedFor } : row.detail,
  };
}

function withoutNulls(row: AuditRow) {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
}

function logEntry(row: AuditRow, stored: boolean) {
  auditLogger.info({ message: `${row.action} ${row.outcome}`, ...withoutNulls(row), stored });
}

function logLostEntry(row: AuditRow, error: unknown) {
  auditLogger.error({
    message: `${row.action} ${row.outcome}, and its audit entry could not be stored`,
    ...withoutNulls(row),
    stored: false,
    storeError: error instanceof Error ? error.message : String(error),
  });
}

async function insertBestEffort(row: AuditRow) {
  try {
    await AuditLog.create(row);
  } catch (error) {
    logLostEntry(row, error);
    return;
  }
  logEntry(row, true);
}

// Sequelize runs afterCommit hooks even when the commit fails, and a savepoint that commits can
// still be undone by one above it.
function afterConfirmedCommit(transaction: Transaction, log: () => void | Promise<void>) {
  let undone = false;
  let current: any = transaction;
  while (current.parent) {
    const rollback = current.rollback.bind(current);
    current.rollback = async () => {
      undone = true;
      await rollback();
    };
    current = current.parent;
  }
  const commit = current.commit.bind(current);
  current.commit = async () => {
    await commit();
    if (!undone) await log();
  };
}

async function insertOrRefuse(row: AuditRow, transaction: Transaction) {
  try {
    await AuditLog.create(row, { transaction });
  } catch (error) {
    auditLogger.error({
      message: `${row.action} refused, because its audit entry could not be stored`,
      ...withoutNulls(row),
      outcome: "failure",
      stored: false,
      storeError: error instanceof Error ? error.message : String(error),
    });
    throw createError({
      statusCode: 503,
      statusMessage: "The action was refused because its audit entry could not be written.",
    });
  }
  afterConfirmedCommit(transaction, () => logEntry(row, true));
}

/** SQLite has one connection, so never write a best-effort event inside an open transaction. */
export function audit(
  source: AuditSource,
  entry: ChangeEvent & AuditFields,
  transaction: Transaction,
): Promise<void>;
export function audit(source: AuditSource, entry: BestEffortEvent & AuditFields): Promise<void>;
export async function audit(
  source: AuditSource,
  entry: (ChangeEvent | BestEffortEvent) & AuditFields,
  transaction?: Transaction,
): Promise<void> {
  const rule = auditRule(entry.action, entry.outcome);
  const row = buildRow(source, entry);
  if (rule.write === "change") {
    if (!transaction)
      throw new Error(`Audit event ${entry.action} records a change and needs its transaction.`);
    return insertOrRefuse(row, transaction);
  }
  if (!rule.stored) return logEntry(row, false);
  await insertBestEffort(row);
}

type SessionStartEntry = SessionEvent &
  AuditFields & { actor: { id: number; email: string }; authMethod: string };

function sessionStartRow(event: H3Event, entry: SessionStartEntry, sessionId: string) {
  return buildRow(event, entry, {
    userId: entry.actor.id,
    label: entry.actor.email,
    authMethod: entry.authMethod,
    sessionRef: hashSessionId(sessionId),
  });
}

/** `openSession` must run its queries on the transaction it is given. */
export async function auditSessionStart(
  event: H3Event,
  entry: SessionStartEntry,
  openSession: (transaction?: Transaction) => Promise<string>,
  changeTransaction?: Transaction,
): Promise<string> {
  if (changeTransaction) {
    const sessionId = await openSession(changeTransaction);
    await insertOrRefuse(sessionStartRow(event, entry, sessionId), changeTransaction);
    return sessionId;
  }

  if (auditSettings().failurePolicy === "strict") {
    return AuditLog.sequelize!.transaction(async (transaction) => {
      const account = await User.findByPk(entry.actor.id, {
        attributes: ["id"],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!account) {
        throw createError({ statusCode: 401, statusMessage: "This account no longer exists." });
      }
      const sessionId = await openSession(transaction);
      await insertOrRefuse(sessionStartRow(event, entry, sessionId), transaction);
      return sessionId;
    });
  }

  const sessionId = await openSession();
  await insertBestEffort(sessionStartRow(event, entry, sessionId));
  return sessionId;
}

export async function auditSessionStartOn(
  event: H3Event,
  entry: SessionStartEntry,
  openSession: (transaction: Transaction) => Promise<string>,
  transaction: Transaction,
): Promise<string> {
  const sessionId = await openSession(transaction);
  const row = sessionStartRow(event, entry, sessionId);
  if (auditSettings().failurePolicy === "strict") {
    await insertOrRefuse(row, transaction);
    return sessionId;
  }
  afterConfirmedCommit(transaction, () => insertBestEffort(row));
  return sessionId;
}
