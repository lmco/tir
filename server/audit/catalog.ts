export type AuditOutcome = "success" | "denied" | "failure";

type AuditWrite = "change" | "session" | "bestEffort";

interface OutcomeRule {
  write: AuditWrite;
  stored: boolean;
  allowsNoActor?: true;
}

const STOPPED = { write: "bestEffort", stored: false, allowsNoActor: true } as const;
const CHANGED = { write: "change", stored: true } as const;
const REFUSED = { write: "bestEffort", stored: true } as const;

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
  "user.create": { success: CHANGED, failure: STOPPED },
  "user.delete": { success: CHANGED, denied: REFUSED, failure: STOPPED },
  "user.role.change": { success: CHANGED, denied: REFUSED, failure: STOPPED },
  "user.email.change": { success: CHANGED, failure: STOPPED },
  "user.password.set": { success: CHANGED, failure: STOPPED },
  "identity.bind": { success: CHANGED, failure: STOPPED },
  "identity.attach": { success: CHANGED, failure: STOPPED },
  "identity.connect": { success: CHANGED, denied: REFUSED, failure: STOPPED },
  "identity.remove": { success: CHANGED, denied: REFUSED, failure: STOPPED },
  "identity.reset": { success: CHANGED, denied: REFUSED, failure: STOPPED },
  "token.create": { success: CHANGED, failure: STOPPED },
  "token.delete": { success: CHANGED, failure: STOPPED },
  "provider.create": { success: CHANGED, failure: STOPPED },
  "provider.update": { success: CHANGED, denied: REFUSED, failure: STOPPED },
  "provider.delete": { success: CHANGED, failure: STOPPED },
  "boundary.inheritance.change": { success: CHANGED, failure: STOPPED },
  "company.inheritance.change": { success: CHANGED, failure: STOPPED },
  "boundary.stig.attach": { success: CHANGED, failure: STOPPED },
  "boundary.stig.detach": { success: CHANGED, failure: STOPPED },
  "company.member.propagate": { success: CHANGED, failure: STOPPED },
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
