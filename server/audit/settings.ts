export type AuditFailurePolicy = "strict" | "available";

export interface AuditSettings {
  failurePolicy: AuditFailurePolicy;
  trustedProxyDepth: number;
  problems: string[];
}

export function readAuditSettings(env: Record<string, string | undefined>): AuditSettings {
  const problems: string[] = [];

  let failurePolicy: AuditFailurePolicy = "strict";
  const policy = env.AUDIT_FAILURE_POLICY?.trim().toLowerCase();
  if (policy === "strict" || policy === "available") failurePolicy = policy;
  else if (policy)
    problems.push(`AUDIT_FAILURE_POLICY is not "strict" or "available", using strict.`);

  let trustedProxyDepth = 0;
  const depth = env.TRUSTED_PROXY_DEPTH?.trim();
  if (depth && /^\d+$/.test(depth)) trustedProxyDepth = Number(depth);
  else if (depth) problems.push("TRUSTED_PROXY_DEPTH is not a whole number, using 0.");

  return { failurePolicy, trustedProxyDepth, problems };
}

let settings: AuditSettings | undefined;

// Read from the process environment and not runtimeConfig, which is fixed when the image is
// built. The first call pins the values until the process ends.
export function auditSettings(): AuditSettings {
  settings ??= readAuditSettings(process.env);
  return settings;
}
