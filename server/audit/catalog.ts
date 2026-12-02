export type AuditOutcome = "success" | "denied" | "failure";

/**
 * How an outcome is written.
 * - `change`: on the transaction that writes the change, and the change is refused without it.
 * - `session`: a session starting, which the deployment's failure policy governs.
 * - `bestEffort`: nothing to undo, so a failed write never refuses anything.
 */
type AuditWrite = "change" | "session" | "bestEffort";

interface OutcomeRule {
  write: AuditWrite;
  /** False keeps the outcome out of the table. It is still written to the audit log stream. */
  stored: boolean;
  /** A request-scoped event with no actor is an error unless its outcome sets this. */
  anonymous?: true;
}

// An error stopped the attempt. The helper writes this itself when an entry cannot be stored and
// the action is refused, so every event with a `change` or `session` outcome declares it.
const STOPPED = { write: "bestEffort", stored: false, anonymous: true } as const;

// The action names what was attempted and the outcome carries the result. An outcome that is not
// declared here cannot be written.
export const AUDIT_EVENTS = {
  "app.start": {
    success: { write: "bestEffort", stored: true },
  },
  "auth.login": {
    success: { write: "session", stored: true },
    // A caller with no session can produce these at will, so they stay out of the table.
    denied: { write: "bestEffort", stored: false, anonymous: true },
    failure: STOPPED,
  },
  "user.role.change": {
    success: { write: "change", stored: true },
    failure: STOPPED,
  },
} as const satisfies Record<string, Partial<Record<AuditOutcome, OutcomeRule>>>;

type Events = typeof AUDIT_EVENTS;
export type AuditAction = keyof Events;

type KeysWritten<W extends AuditWrite> = {
  [A in AuditAction]: {
    [O in keyof Events[A]]: Events[A][O] extends { write: W } ? { action: A; outcome: O } : never;
  }[keyof Events[A]];
}[AuditAction];

export type ChangeEvent = KeysWritten<"change">;
export type SessionEvent = KeysWritten<"session">;
export type BestEffortEvent = KeysWritten<"bestEffort">;

export function auditRule(action: string, outcome: string): OutcomeRule {
  const rule = (AUDIT_EVENTS as Record<string, Record<string, OutcomeRule>>)[action]?.[outcome];
  if (!rule) throw new Error(`No audit event is declared for ${action} with outcome ${outcome}.`);
  return rule;
}
