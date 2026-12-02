import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { createError, type H3Event } from "h3";
import type { Transaction } from "sequelize";
import { auditLogger } from "./auditLogger";
import { auditRule, type BestEffortEvent, type ChangeEvent, type SessionEvent } from "./catalog";
import { auditSettings } from "./settings";
import { resolveSourceAddress } from "./sourceAddress";
import { AuditLog } from "~/db/models";

/** Passed in place of a request by an event that no signed-in user caused. */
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
  /** The account the event lands on, also when the target is something that belongs to it. */
  userId?: number;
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

/**
 * Records who a request acts as. The code that resolves the session user calls this once per
 * request, and nothing else supplies the actor of a request-scoped entry.
 */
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
    targetUserId: target?.userId ?? null,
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
  if (!actor && !rule.anonymous) {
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
    // The query string is left out, since a sign-in callback carries its code there.
    route: clip(source.path.split("?")[0]),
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

/**
 * Runs `log` once the outermost transaction has committed. Sequelize's own afterCommit hooks
 * also run when the commit fails, and a savepoint that commits can still be rolled back.
 */
function afterConfirmedCommit(transaction: Transaction, log: () => void) {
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
    if (!undone) log();
  };
}

/** The one insert, on the caller's transaction. The log line waits for the commit. */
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

/**
 * Writes one audit entry. An event that records a change takes the transaction that writes the
 * change and rejects when the entry cannot be written, so the two commit or roll back together.
 * Any other event is written on a best-effort basis and never rejects for a failed write. On
 * SQLite, which has one connection, a best-effort event must not be written while the request
 * holds a transaction open.
 */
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

/**
 * Opens a session and writes its entry as the failure policy says. Under `strict` the two share
 * one transaction, so a failed write leaves no session. Under `available` the session commits
 * first and a lost entry goes to the audit log stream at error level. `open` returns the new
 * session id and must run its queries on the transaction it is given.
 */
export async function auditSessionStart(
  event: H3Event,
  entry: SessionEvent & AuditFields & { actor: { id: number; email: string }; authMethod: string },
  open: (transaction?: Transaction) => Promise<string>,
): Promise<string> {
  const rowFor = (sessionId: string) =>
    buildRow(event, entry, {
      userId: entry.actor.id,
      label: entry.actor.email,
      authMethod: entry.authMethod,
      sessionRef: hashSessionId(sessionId),
    });

  if (auditSettings().failurePolicy === "strict") {
    return AuditLog.sequelize!.transaction(async (transaction) => {
      const sessionId = await open(transaction);
      await insertOrRefuse(rowFor(sessionId), transaction);
      return sessionId;
    });
  }

  const sessionId = await open();
  await insertBestEffort(rowFor(sessionId));
  return sessionId;
}
