import { describe, expect, test, vi } from "vitest";
import type { GuardIdentity, GuardUser } from "../../../server/auth/identityGuard";
import type { AuthConfig } from "../../../types/auth";

vi.mock("../../../db/models", () => ({ Identity: {}, User: {} }));

const { accountsLosingSignIn, providerUsage } = await import("../../../server/auth/providerUsage");
const { guardStateAfter } = await import("../../../server/auth/identityGuardState");
const { anyAdminCanSignIn, signInAvailability } = await import(
  "../../../server/auth/identityGuard"
);

const DOOMED = "uid-doomed";
const OTHER = "uid-other";
const DISABLED = "uid-disabled";
const ADMIN = 1;
const USER = 2;

const config = (local = true) =>
  ({
    local: { enable: local },
    ldap: [{ id: "1", uid: DOOMED, enable: true }],
    oidc: [
      { id: "1", uid: OTHER, enable: true },
      { id: "2", uid: DISABLED, enable: false },
    ],
    oauth: [],
    defaultLoginProvider: "local",
  }) as unknown as AuthConfig;

let nextId = 1;
const identity = (fields: Partial<GuardIdentity>): GuardIdentity => ({
  id: nextId++,
  kind: "oidc",
  providerUid: null,
  secret: null,
  placeholder: false,
  pinnedProviderUids: [],
  ...fields,
});
const boundAt = (providerUid: string) => identity({ providerUid });
const waitingFor = (...pinnedProviderUids: string[]) =>
  identity({ placeholder: true, pinnedProviderUids });
const password = () => identity({ kind: "local", secret: "hash" });
const account = (id: number, Identities: GuardIdentity[], UserRoleId = USER): GuardUser => ({
  id,
  UserRoleId,
  Identities,
});

describe("the accounts a provider delete affects", () => {
  test("counts a sign-in bound at the provider and a placeholder pinned to it that waits for its first sign-in", () => {
    const accounts = [account(1, [boundAt(DOOMED)]), account(2, [waitingFor(DOOMED)])];

    expect(providerUsage(DOOMED, accounts, [], config())).toMatchObject({ accounts: 2 });
  });

  test("leaves out an account whose sign-ins are all at other providers", () => {
    const accounts = [account(1, [boundAt(OTHER)]), account(2, [waitingFor(OTHER)])];

    expect(providerUsage(DOOMED, accounts, [], config())).toMatchObject({ accounts: 0 });
  });

  test("leaves out a placeholder pinned to the provider but bound at another", () => {
    const bound = identity({ placeholder: true, providerUid: OTHER, pinnedProviderUids: [DOOMED] });

    expect(providerUsage(DOOMED, [account(1, [bound])], [], config())).toMatchObject({
      accounts: 0,
    });
  });

  test("counts an account once however many of its sign-ins use the provider", () => {
    const accounts = [account(1, [boundAt(DOOMED), waitingFor(DOOMED)])];

    expect(providerUsage(DOOMED, accounts, [], config())).toMatchObject({ accounts: 1 });
  });
});

describe("the accounts left with no other working sign-in", () => {
  test("counts one whose only sign-in is at the provider", () => {
    const usage = providerUsage(DOOMED, [account(1, [boundAt(DOOMED)])], [], config());

    expect(usage).toMatchObject({ accounts: 1, withoutOtherSignIn: 1 });
  });

  test("leaves out one with a password or a sign-in at another enabled provider", () => {
    const accounts = [
      account(1, [boundAt(DOOMED), password()]),
      account(2, [boundAt(DOOMED), boundAt(OTHER)]),
    ];

    expect(providerUsage(DOOMED, accounts, [], config())).toMatchObject({
      accounts: 2,
      withoutOtherSignIn: 0,
    });
  });

  test("leaves out a placeholder also pinned to another enabled provider", () => {
    const usage = providerUsage(DOOMED, [account(1, [waitingFor(DOOMED, OTHER)])], [], config());

    expect(usage).toMatchObject({ accounts: 1, withoutOtherSignIn: 0 });
  });

  test("counts one whose other sign-ins are at a disabled provider or a password with Local off", () => {
    const accounts = [account(1, [boundAt(DOOMED), boundAt(DISABLED), password()])];

    expect(providerUsage(DOOMED, accounts, [], config(false))).toMatchObject({
      withoutOtherSignIn: 1,
    });
  });
});

describe("a delete that leaves no external provider enabled, with Local off", () => {
  const onlyDoomedEnabled = () =>
    ({
      local: { enable: false },
      ldap: [{ id: "1", uid: DOOMED, enable: true }],
      oidc: [{ id: "2", uid: DISABLED, enable: false }],
      oauth: [],
      defaultLoginProvider: "local",
    }) as unknown as AuthConfig;

  test("counts a password as working, since the server then falls back to Local sign-in", () => {
    const accounts = [account(1, [boundAt(DOOMED), password()]), account(2, [boundAt(DOOMED)])];

    expect(providerUsage(DOOMED, accounts, [], onlyDoomedEnabled())).toMatchObject({
      accounts: 2,
      withoutOtherSignIn: 1,
    });
  });

  test("agrees with the lockout guard that an Admin with a password can still sign in", () => {
    const admin = account(1, [boundAt(DOOMED), password()], ADMIN);
    const stored = onlyDoomedEnabled();
    const saved = { ...stored, ldap: [] };
    const after = guardStateAfter(
      { admins: [admin], available: signInAvailability(stored) },
      { type: "signInSettingsSaved", config: saved },
      stored,
    );

    expect(anyAdminCanSignIn(after.admins, after.available)).toBe(true);
    expect(providerUsage(DOOMED, [admin], [admin], stored)).toMatchObject({ locksOut: false });
  });
});

describe("the accounts losing a sign-in, judged against the settings a save results in", () => {
  test("counts an account whose other sign-in is at a provider the same save removes", () => {
    const accounts = [account(1, [boundAt(DOOMED), boundAt(OTHER)])];
    const resulting = { ...config(), ldap: [], oidc: [] } as AuthConfig;

    expect(accountsLosingSignIn(DOOMED, accounts, config(), resulting)).toEqual({
      accounts: 1,
      withoutOtherSignIn: 1,
    });
  });

  const DIRECTORY = "uid-directory";
  const withDirectory = (template: string) =>
    ({
      local: { enable: false },
      ldap: [
        { id: "1", uid: DOOMED, enable: true, template: "openldap" },
        { id: "2", uid: DIRECTORY, enable: true, template },
      ],
      oidc: [],
      oauth: [],
      defaultLoginProvider: "ldap",
    }) as unknown as AuthConfig;
  const deletingDoomed = (template: string) => {
    const resulting = withDirectory(template);
    return { ...resulting, ldap: resulting.ldap.filter((p) => p.uid !== DOOMED) } as AuthConfig;
  };

  test("counts an account whose other sign-in is at a directory the same save moves from openldap to msad", () => {
    const accounts = [account(1, [boundAt(DOOMED), boundAt(DIRECTORY)])];

    expect(
      accountsLosingSignIn(DOOMED, accounts, withDirectory("openldap"), deletingDoomed("msad")),
    ).toEqual({ accounts: 1, withoutOtherSignIn: 1 });
  });

  test("leaves out an account whose other sign-in is at a directory that keeps its type", () => {
    const accounts = [account(1, [boundAt(DOOMED), boundAt(DIRECTORY)])];

    expect(
      accountsLosingSignIn(DOOMED, accounts, withDirectory("openldap"), deletingDoomed("openldap")),
    ).toEqual({ accounts: 1, withoutOtherSignIn: 0 });
  });

  test("leaves out an account with a password when the save turns Local on and rekeys its directory", () => {
    const accounts = [account(1, [boundAt(DOOMED), boundAt(DIRECTORY), password()])];
    const resulting = { ...deletingDoomed("msad"), local: { enable: true } } as AuthConfig;

    expect(accountsLosingSignIn(DOOMED, accounts, withDirectory("openldap"), resulting)).toEqual({
      accounts: 1,
      withoutOtherSignIn: 0,
    });
  });
});

describe("whether the delete alone would leave no Admin able to sign in", () => {
  test("does when the only Admin signs in only through the provider", () => {
    const admin = account(1, [boundAt(DOOMED)], ADMIN);

    expect(providerUsage(DOOMED, [admin], [admin], config())).toMatchObject({ locksOut: true });
  });

  test("does not when that Admin also has a working password", () => {
    const admin = account(1, [boundAt(DOOMED), password()], ADMIN);

    expect(providerUsage(DOOMED, [admin], [admin], config())).toMatchObject({ locksOut: false });
  });

  test("does not when another Admin signs in elsewhere", () => {
    const admin = account(1, [boundAt(DOOMED)], ADMIN);
    const other = account(2, [boundAt(OTHER)], ADMIN);

    expect(providerUsage(DOOMED, [admin], [admin, other], config())).toMatchObject({
      locksOut: false,
    });
  });

  test("does not when no Admin could sign in before the delete either", () => {
    const admin = account(1, [boundAt(DISABLED)], ADMIN);

    expect(providerUsage(DOOMED, [], [admin], config())).toMatchObject({ locksOut: false });
  });
});
