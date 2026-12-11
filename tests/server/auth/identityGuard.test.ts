import { describe, expect, test } from "vitest";
import {
  anyAdminCanSignIn,
  demotionLocksOut,
  isLastWorkingIdentity,
  isWorkingIdentity,
  signInAvailability,
  type GuardIdentity,
  type SignInAvailability,
} from "../../../server/auth/identityGuard";
import type { AuthConfig } from "../../../types/auth";

const OIDC = "uid-oidc";
const LDAP = "uid-ldap";
const DELETED = "uid-of-a-deleted-provider";

const available = (overrides: Partial<SignInAvailability> = {}): SignInAvailability => ({
  local: true,
  enabledProviderUids: new Set([OIDC, LDAP]),
  ...overrides,
});

let nextId = 1;
const identity = (overrides: Partial<GuardIdentity>): GuardIdentity => ({
  id: nextId++,
  kind: "oidc",
  providerUid: null,
  secret: null,
  placeholder: false,
  pinnedProviderUids: [],
  ...overrides,
});

const local = (secret: string | null = "$pbkdf2-sha256$...") => identity({ kind: "local", secret });
const boundAt = (providerUid: string) => identity({ providerUid });
const unboundPlaceholder = (...pinnedProviderUids: string[]) =>
  identity({ placeholder: true, pinnedProviderUids });

const admin = (id: number, ...Identities: GuardIdentity[]) => ({ id, UserRoleId: 1, Identities });
const member = (id: number, ...Identities: GuardIdentity[]) => ({ id, UserRoleId: 2, Identities });

describe("isWorkingIdentity", () => {
  test("a local Identity with a secret works while Local sign-in is on", () => {
    expect(isWorkingIdentity(local(), available())).toBe(true);
    expect(isWorkingIdentity(local(), available({ local: false }))).toBe(false);
  });

  test("a local Identity whose password a reset cleared does not work", () => {
    expect(isWorkingIdentity(local(null), available())).toBe(false);
  });

  test("a bound Identity works while its provider exists and is enabled", () => {
    expect(isWorkingIdentity(boundAt(OIDC), available())).toBe(true);
    expect(
      isWorkingIdentity(boundAt(OIDC), available({ enabledProviderUids: new Set([LDAP]) })),
    ).toBe(false);
  });

  test("an Identity at a provider that was deleted does not work", () => {
    expect(isWorkingIdentity(boundAt(DELETED), available())).toBe(false);
  });

  test("an unbound placeholder works at every provider in its pin", () => {
    expect(isWorkingIdentity(unboundPlaceholder(DELETED, LDAP), available())).toBe(true);
    expect(isWorkingIdentity(unboundPlaceholder(DELETED), available())).toBe(false);
    expect(isWorkingIdentity(unboundPlaceholder(), available())).toBe(false);
  });

  test("a bound placeholder goes by the provider it bound at, not by its pin", () => {
    const bound = identity({
      placeholder: true,
      providerUid: DELETED,
      pinnedProviderUids: [DELETED, OIDC],
    });
    expect(isWorkingIdentity(bound, available())).toBe(false);
  });

  test("an external Identity with neither a provider nor a pin does not work", () => {
    expect(isWorkingIdentity(identity({}), available())).toBe(false);
  });
});

describe("isLastWorkingIdentity", () => {
  test("is true for a User's only working Identity", () => {
    const only = boundAt(OIDC);
    expect(isLastWorkingIdentity([only], only.id, available())).toBe(true);
  });

  test("is false while another Identity of the User works", () => {
    const password = local();
    const sso = boundAt(OIDC);
    expect(isLastWorkingIdentity([password, sso], sso.id, available())).toBe(false);
  });

  test("does not count a local Identity without a password as the other one", () => {
    const cleared = local(null);
    const sso = boundAt(OIDC);
    expect(isLastWorkingIdentity([cleared, sso], sso.id, available())).toBe(true);
  });

  test("does not count an Identity at a deleted or disabled provider as the other one", () => {
    const stale = boundAt(DELETED);
    const password = local();
    expect(isLastWorkingIdentity([stale, password], password.id, available())).toBe(true);
  });

  test("does not count a local password while Local sign-in is off", () => {
    const password = local();
    const sso = boundAt(OIDC);
    const localOff = available({ local: false });
    expect(isLastWorkingIdentity([password, sso], sso.id, localOff)).toBe(true);
    expect(isLastWorkingIdentity([password, sso], password.id, localOff)).toBe(false);
  });

  test("is false for an Identity that does not work itself", () => {
    const stale = boundAt(DELETED);
    expect(isLastWorkingIdentity([stale], stale.id, available())).toBe(false);
    expect(isLastWorkingIdentity([stale, local()], stale.id, available())).toBe(false);
  });
});

describe("anyAdminCanSignIn", () => {
  test("is true while an Admin holds a working Identity", () => {
    expect(anyAdminCanSignIn([admin(1, boundAt(OIDC))], available())).toBe(true);
    expect(anyAdminCanSignIn([admin(1, unboundPlaceholder(LDAP))], available())).toBe(true);
  });

  test("is false when the only Admin's provider is disabled or deleted", () => {
    const users = [admin(1, boundAt(OIDC))];
    expect(anyAdminCanSignIn(users, available({ enabledProviderUids: new Set([LDAP]) }))).toBe(
      false,
    );
  });

  test("counts a local password only while Local sign-in is on", () => {
    const users = [admin(1, local(), boundAt(DELETED))];
    expect(anyAdminCanSignIn(users, available())).toBe(true);
    expect(anyAdminCanSignIn(users, available({ local: false }))).toBe(false);
  });

  test("is false for an Admin with no Identity", () => {
    expect(anyAdminCanSignIn([admin(1)], available())).toBe(false);
  });

  test("ignores accounts without the Admin role", () => {
    expect(anyAdminCanSignIn([member(1, local())], available())).toBe(false);
  });

  test("is satisfied by any one Admin", () => {
    const users = [admin(1, boundAt(DELETED)), admin(2, local())];
    expect(anyAdminCanSignIn(users, available())).toBe(true);
  });
});

describe("demotionLocksOut", () => {
  test("is true for the only Admin who can sign in", () => {
    expect(demotionLocksOut([admin(1, local())], 1, available())).toBe(true);
  });

  test("is false while another Admin can sign in", () => {
    const users = [admin(1, local()), admin(2, boundAt(LDAP))];
    expect(demotionLocksOut(users, 1, available())).toBe(false);
  });

  test("is true when the other Admin holds no working Identity", () => {
    const users = [admin(1, local()), admin(2, boundAt(DELETED), local(null))];
    expect(demotionLocksOut(users, 1, available())).toBe(true);
  });

  test("is false when no Admin could sign in already", () => {
    expect(demotionLocksOut([admin(1, boundAt(DELETED))], 1, available())).toBe(false);
  });

  test("the same check refuses deleting the provider that holds the last Admin's logins", () => {
    const users = [admin(1, boundAt(OIDC)), member(2, local())];
    const afterDelete = available({ enabledProviderUids: new Set([LDAP]) });
    expect(anyAdminCanSignIn(users, available())).toBe(true);
    expect(anyAdminCanSignIn(users, afterDelete)).toBe(false);
  });
});

describe("signInAvailability", () => {
  const provider = (uid: string | undefined, enable: boolean) => ({ id: "1", uid, enable });
  const config = (overrides: Record<string, unknown>) =>
    ({
      local: { enable: true },
      ldap: [],
      oidc: [],
      oauth: [],
      ...overrides,
    }) as Partial<AuthConfig>;

  test("lists the identifiers of enabled providers of every kind", () => {
    const result = signInAvailability(
      config({
        ldap: [provider(LDAP, true)],
        oidc: [provider(OIDC, true), provider("uid-off", false)],
        oauth: [provider("uid-oauth", true)],
      }),
    );
    expect([...result.enabledProviderUids].sort()).toEqual([LDAP, OIDC, "uid-oauth"].sort());
    expect(result.local).toBe(true);
  });

  test("leaves out a provider that has no identifier yet", () => {
    const result = signInAvailability(config({ oidc: [provider(undefined, true)] }));
    expect(result.enabledProviderUids.size).toBe(0);
  });

  test("turns Local off only when it is disabled and another provider is enabled", () => {
    const localOff = { local: { enable: false } };
    expect(signInAvailability(config({ ...localOff, oidc: [provider(OIDC, true)] })).local).toBe(
      false,
    );
    expect(signInAvailability(config({ ...localOff, oidc: [provider(OIDC, false)] })).local).toBe(
      true,
    );
    expect(signInAvailability(config(localOff)).local).toBe(true);
  });
});
