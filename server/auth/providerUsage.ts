import {
  anyAdminCanSignIn,
  isWorkingIdentity,
  signInAvailability,
  signsInThrough,
  type GuardUser,
} from "./identityGuard";
import { guardStateAfter, withoutRekeyedIdentities, type GuardState } from "./identityGuardState";
import type { AuthConfig } from "~/types/auth";

export interface ProviderUsage {
  accounts: number;
  withoutOtherSignIn: number;
  locksOut: boolean;
}

export function configWithout(config: AuthConfig, providerUid: string): AuthConfig {
  const kept = <T extends { uid?: string }>(providers: T[]) =>
    providers.filter((provider) => provider.uid !== providerUid);
  return {
    ...config,
    ldap: kept(config.ldap),
    oidc: kept(config.oidc),
    oauth: kept(config.oauth),
  };
}

export function accountsLosingSignIn(
  providerUid: string,
  accounts: GuardUser[],
  storedConfig: AuthConfig,
  configAfter: AuthConfig,
): Pick<ProviderUsage, "accounts" | "withoutOtherSignIn"> {
  const reached = accounts.filter((account) =>
    account.Identities.some((identity) => signsInThrough(identity, providerUid)),
  );
  const availableAfter = signInAvailability(configAfter);
  const stranded = withoutRekeyedIdentities(reached, storedConfig, configAfter).filter(
    (account) =>
      !account.Identities.some((identity) => isWorkingIdentity(identity, availableAfter)),
  );
  return { accounts: reached.length, withoutOtherSignIn: stranded.length };
}

export function providerUsage(
  providerUid: string,
  accounts: GuardUser[],
  admins: GuardUser[],
  config: AuthConfig,
): ProviderUsage {
  const remaining = configWithout(config, providerUid);

  const before: GuardState = { admins, available: signInAvailability(config) };
  const after = guardStateAfter(before, { type: "signInSettingsSaved", config: remaining }, config);
  const locksOut =
    anyAdminCanSignIn(before.admins, before.available) &&
    !anyAdminCanSignIn(after.admins, after.available);

  return { ...accountsLosingSignIn(providerUid, accounts, config, remaining), locksOut };
}
