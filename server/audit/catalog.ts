export type AuditOutcome = "success" | "denied" | "failure";

type AuditWrite = "change" | "session" | "bestEffort";

interface OutcomeRule {
  write: AuditWrite;
  stored: boolean;
  allowsNoActor?: true;
}

const STOPPED = { write: "bestEffort", stored: false, allowsNoActor: true } as const;

export const AUDIT_EVENTS = {
  "app.start": {
    success: { write: "bestEffort", stored: true },
  },
  "auth.login": {
    success: { write: "session", stored: true },
    // A caller with no session can produce these at will, so they stay out of the table.
    denied: { write: "bestEffort", stored: false, allowsNoActor: true },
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
