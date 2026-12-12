import { isWorkingIdentity, signInAvailability, type GuardIdentity } from "./identityGuard";
import type { AuthConfig } from "~/types/auth";

export interface SummarizedIdentity extends GuardIdentity {
  externalKey: string | null;
}

export interface IdentitySummary {
  id: number;
  kind: string;
  /** Its provider when bound, its pinned providers when not. Deleted providers are left out. */
  providerLabels: string[];
  placeholder: boolean;
  bound: boolean;
  working: boolean;
}

export function providerLabelsByUid(config: Partial<AuthConfig>): Map<string, string> {
  const providers = [...(config.ldap ?? []), ...(config.oidc ?? []), ...(config.oauth ?? [])];
  return new Map(providers.filter((p) => p.uid).map((p) => [p.uid as string, p.label]));
}

export function summarizeIdentities(
  identities: SummarizedIdentity[],
  config: Partial<AuthConfig>,
): IdentitySummary[] {
  const labels = providerLabelsByUid(config);
  const available = signInAvailability(config);
  return identities.map((identity) => {
    const uids = identity.providerUid ? [identity.providerUid] : identity.pinnedProviderUids;
    return {
      id: identity.id,
      kind: identity.kind,
      providerLabels: uids.filter((uid) => labels.has(uid)).map((uid) => labels.get(uid) as string),
      placeholder: identity.placeholder,
      bound: Boolean(identity.externalKey),
      working: isWorkingIdentity(identity, available),
    };
  });
}
