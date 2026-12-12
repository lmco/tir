import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { signInAvailability } from "../../../server/auth/identityGuard";
import {
  ADMIN,
  USER,
  UTC_ISO,
  authConfig,
  openIdentityDb,
  type IdentityDb,
} from "../helpers/identityDb";

type ExternalLoginModule = typeof import("../../../server/auth/externalLogin");
type Profile = import("../../../server/auth/externalLogin").ExternalLoginProfile;
type Settings = import("../../../server/auth/externalLogin").ExternalLoginSettings;

const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };
const LDAP = { kind: "ldap" as const, uid: "uid-ldap" };
const SECRET = "$pbkdf2-sha256$i=600000,pepper=hmac-sha256$c2FsdA$aGFzaA";
const BEFORE = "2026-12-01T00:00:00.000Z";
const NOW = "2026-12-08T09:30:00.000Z";

const SETTINGS: Settings = {
  requireVerifiedEmail: true,
  createAccounts: true,
  available: signInAvailability(authConfig([OIDC, LDAP])),
  underLockoutGuardLock: true,
};

let db: IdentityDb;
let externalLogin: ExternalLoginModule;

beforeAll(async () => {
  db = await openIdentityDb();
  externalLogin = await import("../../../server/auth/externalLogin");
});

beforeEach(async () => {
  await db.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(() => db.close());

const oidcLogin = (fields: Partial<Profile> = {}): Profile => ({
  kind: "oidc",
  providerUid: OIDC.uid,
  externalKey: "sub-1",
  email: "ann@test",
  firstName: "Ann",
  lastName: "Example",
  ...fields,
});

const ldapLogin = (email: string[], fields: Partial<Profile> = {}): Profile => ({
  kind: "ldap",
  providerUid: LDAP.uid,
  externalKey: "uid=ann,ou=people,dc=test",
  email,
  firstName: "Ann",
  lastName: "Example",
  ...fields,
});

const signIn = (login: Profile, settings: Partial<Settings> = {}) =>
  db.inTransaction((transaction) =>
    externalLogin.signInExternal(login, { ...SETTINGS, ...settings }, transaction),
  );

const placeholderFor = (
  user: { id: number; email: string },
  fields: Record<string, unknown> = {},
) =>
  db.Identity.create({
    UserId: user.id,
    kind: "oidc",
    placeholder: true,
    placeholderEmail: user.email,
    pinnedProviderUids: [OIDC.uid],
    ...fields,
  });

const boundIdentityFor = (user: { id: number }, fields: Record<string, unknown> = {}) =>
  db.Identity.create({
    UserId: user.id,
    kind: "oidc",
    providerUid: OIDC.uid,
    externalKey: "sub-1",
    boundAt: BEFORE,
    ...fields,
  });

const counts = async () => ({
  users: await db.User.count(),
  identities: await db.Identity.count(),
});

const expectNothingWritten = async (identity: { id: number }, before: Record<string, number>) => {
  expect(await counts()).toEqual(before);
  const stored = await db.Identity.findByPk(identity.id, { rejectOnEmpty: true });
  expect(stored).toMatchObject({ externalKey: null, providerUid: null, boundAt: null });
  expect(stored.lastLogin).toBeNull();
};

describe("a login whose provider and key resolve to an Identity", () => {
  test("signs in to its account and records the login time in UTC", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const identity = await boundIdentityFor(user);

    const result = await signIn(oidcLogin());

    expect(result).toMatchObject({ outcome: "known", role: { from: USER, to: USER } });
    if (result.outcome !== "known") throw new Error("unreachable");
    expect(result.user.id).toBe(user.id);
    expect(result.identity.id).toBe(identity.id);
    const stored = await db.Identity.findByPk(identity.id, { rejectOnEmpty: true });
    expect(stored.lastLogin).toBe(NOW);
    expect(stored.lastUpdate).toBe(NOW);
    expect(stored.boundAt).toBe(BEFORE);
  });

  test("still reaches the account after its email changed and when the profile has no email", async () => {
    const user = await db.addUser({ email: "renamed@test" });
    await boundIdentityFor(user);
    const before = await counts();

    expect(await signIn(oidcLogin({ email: "ann@test" }))).toMatchObject({ outcome: "known" });
    expect(await signIn(oidcLogin({ email: "" }))).toMatchObject({ outcome: "known" });
    expect(await counts()).toEqual(before);
  });

  test("matches the key in its exact letter case", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await db.Identity.create({
      UserId: user.id,
      kind: "ldap",
      providerUid: LDAP.uid,
      externalKey: "uid=Ann,ou=people,dc=test",
    });

    expect(
      await signIn(ldapLogin(["ann@test"], { externalKey: "uid=Ann,ou=people,dc=test" })),
    ).toMatchObject({ outcome: "known" });
    expect(
      await signIn(ldapLogin(["ann@test"], { externalKey: "uid=ann,ou=people,dc=test" })),
    ).toEqual({ outcome: "connectRequired", userId: user.id });
  });

  test("is not reached through a provider added again under a new identifier", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await boundIdentityFor(user);
    expect(await signIn(oidcLogin({ providerUid: "uid-oidc-readded" }))).toEqual({
      outcome: "connectRequired",
      userId: user.id,
    });
  });

  test("is refused and changes nothing when its row was reset and rebound at another provider with the same key text after the lookup", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const rebound = {
      kind: "ldap",
      providerUid: LDAP.uid,
      externalKey: "shared-key",
      boundAt: NOW,
      claimName: "Right Person",
    };
    const identity = await placeholderFor(user, {
      pinnedProviderUids: [OIDC.uid, LDAP.uid],
      ...rebound,
    });
    const staleLookup = { id: identity.id, UserId: user.id } as any;
    vi.spyOn(db.Identity, "findOne").mockResolvedValueOnce(staleLookup);

    await expect(signIn(oidcLogin({ externalKey: "shared-key", name: "Wrong" }))).rejects.toThrow(
      externalLogin.SignInRemovedError,
    );
    const stored = await db.Identity.findByPk(identity.id, { rejectOnEmpty: true });
    expect(stored).toMatchObject({ ...rebound, lastLogin: null });
  });

  test("stores the reported name and groups and leaves the account's name alone", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const identity = await boundIdentityFor(user);

    await signIn(oidcLogin({ name: "Ann Q. Example", groups: ["staff", "auditors"] }));

    const stored = await db.Identity.findByPk(identity.id, { rejectOnEmpty: true });
    expect(stored.claimName).toBe("Ann Q. Example");
    expect(stored.claimGroups).toEqual(["staff", "auditors"]);
    const account = await db.User.findByPk(user.id, { rejectOnEmpty: true });
    expect([account.firstName, account.lastName]).toEqual([user.firstName, user.lastName]);
  });

  test("falls back to the first and last name when the provider reports no display name", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const identity = await boundIdentityFor(user, { claimGroups: ["old"] });
    await signIn(oidcLogin());
    const stored = await db.Identity.findByPk(identity.id, { rejectOnEmpty: true });
    expect(stored.claimName).toBe("Ann Example");
    expect(stored.claimGroups).toEqual([]);
  });
});

describe("a login that binds a placeholder", () => {
  test("fills the key, the provider and boundAt, and the next login resolves by key", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user);
    const before = await counts();

    const result = await signIn(oidcLogin());

    expect(result).toMatchObject({ outcome: "bind" });
    if (result.outcome !== "bind") throw new Error("unreachable");
    expect(result.user.id).toBe(user.id);
    expect(result.identity).toMatchObject({
      id: placeholder.id,
      providerUid: OIDC.uid,
      externalKey: "sub-1",
      placeholder: true,
      placeholderEmail: "ann@test",
    });
    const stored = await db.Identity.findByPk(placeholder.id, { rejectOnEmpty: true });
    expect([stored.boundAt, stored.lastLogin, stored.lastUpdate]).toEqual([NOW, NOW, NOW]);
    expect(await counts()).toEqual(before);

    await user.update({ email: "renamed@test" });
    expect(await signIn(oidcLogin())).toMatchObject({ outcome: "known" });
  });

  test("writes UTC values from the real clock too", async () => {
    vi.useRealTimers();
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user);
    await signIn(oidcLogin());
    const stored = await db.Identity.findByPk(placeholder.id, { rejectOnEmpty: true });
    for (const value of [
      stored.boundAt,
      stored.lastLogin,
      stored.lastUpdate,
      stored.creationDate,
    ]) {
      expect(value).toMatch(UTC_ISO);
    }
  });

  test("does not bind when the email differs in letter case", async () => {
    const user = await db.addUser({ email: "Ann@test" });
    const placeholder = await placeholderFor(user);

    const result = await signIn(oidcLogin({ email: "ann@test" }));

    expect(result).toMatchObject({ outcome: "create" });
    const stored = await db.Identity.findByPk(placeholder.id, { rejectOnEmpty: true });
    expect(stored.externalKey).toBeNull();
  });

  test("does not bind through a provider outside the pin", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user, { pinnedProviderUids: ["uid-other"] });
    const before = await counts();

    expect(await signIn(oidcLogin())).toEqual({ outcome: "connectRequired", userId: user.id });
    await expectNothingWritten(placeholder, before);
  });

  test("does not bind a key that a reset cleared", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user, {
      rejectedKeys: [{ providerUid: OIDC.uid, externalKey: "sub-1" }],
    });
    const before = await counts();

    expect(await signIn(oidcLogin())).toEqual({ outcome: "connectRequired", userId: user.id });
    await expectNothingWritten(placeholder, before);
    expect(await signIn(oidcLogin({ externalKey: "sub-2" }))).toMatchObject({ outcome: "bind" });
  });

  test("is rejected, and binds nothing, when the provider is no longer enabled", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user);
    const before = await counts();
    const available = signInAvailability(authConfig([{ ...OIDC, enable: false }, LDAP]));

    expect(await signIn(oidcLogin(), { available })).toEqual({
      outcome: "rejected",
      reason: "providerDisabled",
    });
    await expectNothingWritten(placeholder, before);
  });

  test("needs the lockout guard lock, and writes nothing without it", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user);
    const before = await counts();

    await expect(signIn(oidcLogin(), { underLockoutGuardLock: false })).rejects.toBeInstanceOf(
      externalLogin.BindNeedsLockError,
    );
    await expectNothingWritten(placeholder, before);
  });

  test("does not bind an address reported unverified unless the setting is off", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user);
    const before = await counts();
    const unverified = oidcLogin({ emailVerified: false });

    expect(await signIn(unverified)).toEqual({ outcome: "connectRequired", userId: user.id });
    await expectNothingWritten(placeholder, before);
    expect(await signIn(unverified, { requireVerifiedEmail: false })).toMatchObject({
      outcome: "bind",
    });
  });

  test("binds the placeholder with the lowest id when one account has several", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const first = await placeholderFor(user);
    const second = await placeholderFor(user);

    const result = await signIn(oidcLogin());

    expect(result).toMatchObject({ outcome: "bind" });
    if (result.outcome !== "bind") throw new Error("unreachable");
    expect(result.identity.id).toBe(Math.min(first.id, second.id));
    const other = await db.Identity.findByPk(Math.max(first.id, second.id), {
      rejectOnEmpty: true,
    });
    expect(other.externalKey).toBeNull();
  });

  test("binds a placeholder attached under an address that is not the account's email", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user, { placeholderEmail: "ann@corp.test" });
    const result = await signIn(oidcLogin({ email: "ann@corp.test" }));
    expect(result).toMatchObject({ outcome: "bind" });
    if (result.outcome !== "bind") throw new Error("unreachable");
    expect(result.identity.id).toBe(placeholder.id);
  });

  test("fails when another login bound the placeholder first", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user);
    const bindFirst = async (options: any) => {
      db.Identity.removeHook("beforeBulkUpdate", "raceWinner");
      await db.sequelize.query(
        `UPDATE "Identities" SET "externalKey" = 'sub-winner', "providerUid" = :uid WHERE id = :id`,
        { replacements: { uid: OIDC.uid, id: placeholder.id }, transaction: options.transaction },
      );
    };
    db.Identity.addHook("beforeBulkUpdate", "raceWinner", bindFirst);

    await expect(signIn(oidcLogin())).rejects.toBeInstanceOf(
      externalLogin.PlaceholderAlreadyBoundError,
    );
    const stored = await db.Identity.findByPk(placeholder.id, { rejectOnEmpty: true });
    expect(stored.externalKey).toBeNull();
  });
});

describe("an LDAP entry with several mail values", () => {
  test("binds when a later value equals the placeholder's address", async () => {
    const user = await db.addUser({ email: "ann@corp.test" });
    const placeholder = await placeholderFor(user, {
      kind: "ldap",
      pinnedProviderUids: [LDAP.uid],
    });
    const before = await counts();

    const result = await signIn(ldapLogin(["ann@alias.test", "ann@corp.test"]));

    expect(result).toMatchObject({ outcome: "bind" });
    if (result.outcome !== "bind") throw new Error("unreachable");
    expect(result.identity.id).toBe(placeholder.id);
    expect(await counts()).toEqual(before);
  });

  test("binds nothing when the later value is also another account's email, and the first value alone decides", async () => {
    const holder = await db.addUser({ email: "holder@test" });
    await db.addUser({ email: "shared@test" });
    const placeholder = await placeholderFor(holder, {
      kind: "ldap",
      placeholderEmail: "shared@test",
      pinnedProviderUids: [LDAP.uid],
    });

    const result = await signIn(ldapLogin(["new@test", "shared@test"]));

    expect(result).toMatchObject({ outcome: "create" });
    if (result.outcome !== "create") throw new Error("unreachable");
    expect(result.user.email).toBe("new@test");
    const stored = await db.Identity.findByPk(placeholder.id, { rejectOnEmpty: true });
    expect(stored.externalKey).toBeNull();
  });

  test("binds nothing when the first value names another account, which has to be connected", async () => {
    const holder = await db.addUser({ email: "holder@test" });
    const other = await db.addUser({ email: "other@test" });
    const placeholder = await placeholderFor(holder, {
      kind: "ldap",
      pinnedProviderUids: [LDAP.uid],
    });
    const before = await counts();

    expect(await signIn(ldapLogin(["other@test", "holder@test"]))).toEqual({
      outcome: "connectRequired",
      userId: other.id,
    });
    await expectNothingWritten(placeholder, before);
  });

  test("binds nothing when the values reach placeholders of two accounts, and creates an account under the first value", async () => {
    const one = await db.addUser({ email: "one@test" });
    const two = await db.addUser({ email: "two@test" });
    const pin = { kind: "ldap", pinnedProviderUids: [LDAP.uid] };
    const first = await placeholderFor(one, pin);
    const second = await placeholderFor(two, pin);

    const result = await signIn(ldapLogin(["new@test", "one@test", "two@test"]));

    expect(result).toMatchObject({ outcome: "create" });
    if (result.outcome !== "create") throw new Error("unreachable");
    expect(result.user.email).toBe("new@test");
    expect(result.identity).toMatchObject({ kind: "ldap", providerUid: LDAP.uid });
    for (const placeholder of [first, second]) {
      const stored = await db.Identity.findByPk(placeholder.id, { rejectOnEmpty: true });
      expect(stored.externalKey).toBeNull();
    }
    expect(await db.User.count()).toBe(3);
  });
});

describe("a login that has to be connected", () => {
  test("is refused without a write when its email is an existing account's email", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await db.Identity.create({ UserId: user.id, kind: "local", secret: SECRET });
    const before = await counts();

    expect(await signIn(oidcLogin())).toEqual({ outcome: "connectRequired", userId: user.id });
    expect(await signIn(oidcLogin(), { createAccounts: false })).toEqual({
      outcome: "connectRequired",
      userId: user.id,
    });
    expect(await counts()).toEqual(before);
  });

  test("is refused when a placeholder it cannot bind holds the address", async () => {
    const holder = await db.addUser({ email: "holder@test" });
    await placeholderFor(holder, {
      placeholderEmail: "ann@test",
      externalKey: "sub-someone-else",
      providerUid: OIDC.uid,
    });
    const before = await counts();

    expect(await signIn(oidcLogin())).toEqual({ outcome: "connectRequired", userId: holder.id });
    expect(await counts()).toEqual(before);
  });

  test("goes by the account email when placeholders of two other accounts hold the address too", async () => {
    const owner = await db.addUser({ email: "ann@test" });
    const one = await db.addUser({ email: "one@test" });
    const two = await db.addUser({ email: "two@test" });
    await placeholderFor(one, { placeholderEmail: "ann@test" });
    await placeholderFor(two, { placeholderEmail: "ann@test" });

    expect(await signIn(oidcLogin())).toEqual({ outcome: "connectRequired", userId: owner.id });
  });
});

describe("a login that is rejected", () => {
  test("when placeholders of two accounts hold the address, bound or not and whatever the pin", async () => {
    const one = await db.addUser({ email: "one@test" });
    const two = await db.addUser({ email: "two@test" });
    await placeholderFor(one, { placeholderEmail: "ann@test" });
    await placeholderFor(two, {
      placeholderEmail: "ann@test",
      pinnedProviderUids: ["uid-other"],
      providerUid: "uid-other",
      externalKey: "sub-bound",
    });
    const before = await counts();

    expect(await signIn(oidcLogin())).toEqual({
      outcome: "rejected",
      reason: "addressHeldByTwoUsers",
    });
    expect(await counts()).toEqual(before);
  });

  test("when its profile carries no email and its key is unknown", async () => {
    expect(await signIn(oidcLogin({ email: "" }))).toEqual({
      outcome: "rejected",
      reason: "noEmail",
    });
    expect(await signIn(ldapLogin([]))).toEqual({ outcome: "rejected", reason: "noEmail" });
    expect(await counts()).toEqual({ users: 0, identities: 0 });
  });

  test("when nothing matches and account creation is off", async () => {
    expect(await signIn(oidcLogin(), { createAccounts: false })).toEqual({
      outcome: "rejected",
      reason: "accountCreationOff",
    });
    expect(await counts()).toEqual({ users: 0, identities: 0 });
  });
});

describe("a login that matches nothing", () => {
  test("creates an account that holds one bound Identity", async () => {
    const result = await signIn(oidcLogin({ groups: ["staff"] }));

    expect(result).toMatchObject({ outcome: "create", role: { from: USER, to: USER } });
    if (result.outcome !== "create") throw new Error("unreachable");
    expect(result.user).toMatchObject({
      email: "ann@test",
      firstName: "Ann",
      lastName: "Example",
      UserRoleId: USER,
    });
    const identities = await db.Identity.findAll({ where: { UserId: result.user.id } });
    expect(identities).toHaveLength(1);
    expect(identities[0]).toMatchObject({
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-1",
      placeholder: false,
      placeholderEmail: null,
      secret: null,
      claimName: "Ann Example",
      claimGroups: ["staff"],
      boundAt: NOW,
      lastLogin: NOW,
      creationDate: NOW,
      lastUpdate: NOW,
    });
    expect(await signIn(oidcLogin())).toMatchObject({ outcome: "known" });
  });

  test("gives the new account the role the provider's mappings grant", async () => {
    const result = await signIn(oidcLogin({ grantedRoleId: ADMIN }));
    expect(result).toMatchObject({ outcome: "create", role: { from: ADMIN, to: ADMIN } });
    if (result.outcome !== "create") throw new Error("unreachable");
    expect(result.user.UserRoleId).toBe(ADMIN);
    expect(result.identity.grantedRoleId).toBe(ADMIN);
  });
});

describe("the role after a login", () => {
  const roleOf = async (user: { id: number }) =>
    (await db.User.findByPk(user.id, { rejectOnEmpty: true })).UserRoleId;

  test("is unchanged by a provider that grants no role", async () => {
    const user = await db.addUser({ email: "ann@test", UserRoleId: ADMIN });
    await boundIdentityFor(user, { grantedRoleId: USER });
    const result = await signIn(oidcLogin());
    expect(result).toMatchObject({ role: { from: ADMIN, to: ADMIN, demotionKept: false } });
    expect(await roleOf(user)).toBe(ADMIN);
  });

  test("follows the grant when the account's other Identities grant nothing", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await boundIdentityFor(user);
    await db.Identity.create({ UserId: user.id, kind: "local", secret: SECRET });

    const result = await signIn(oidcLogin({ grantedRoleId: ADMIN }));

    expect(result).toMatchObject({ role: { from: USER, to: ADMIN, demotionKept: false } });
    expect(await roleOf(user)).toBe(ADMIN);
  });

  test("does not change while another Identity of the account grants a different role", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await boundIdentityFor(user);
    const other = await boundIdentityFor(user, {
      kind: "ldap",
      providerUid: LDAP.uid,
      externalKey: "uid=ann",
      grantedRoleId: USER,
    });

    expect(await signIn(oidcLogin({ grantedRoleId: ADMIN }))).toMatchObject({
      role: { from: USER, to: USER, demotionKept: false },
    });
    expect(await roleOf(user)).toBe(USER);

    await other.update({ grantedRoleId: ADMIN });
    expect(await signIn(oidcLogin({ grantedRoleId: ADMIN }))).toMatchObject({
      role: { from: USER, to: ADMIN },
    });
    expect(await roleOf(user)).toBe(ADMIN);
  });

  test("applies to the account a placeholder bind reaches", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await placeholderFor(user);
    expect(await signIn(oidcLogin({ grantedRoleId: ADMIN }))).toMatchObject({
      outcome: "bind",
      role: { from: USER, to: ADMIN },
    });
    expect(await roleOf(user)).toBe(ADMIN);
  });

  test("keeps the Admin role when lowering it would leave no Admin with a working Identity", async () => {
    const user = await db.addUser({ email: "ann@test", UserRoleId: ADMIN });
    const identity = await boundIdentityFor(user, { grantedRoleId: ADMIN });
    const idle = await db.addUser({ UserRoleId: ADMIN });
    await db.Identity.create({ UserId: idle.id, kind: "local", secret: null });

    const result = await signIn(oidcLogin({ grantedRoleId: USER }));

    expect(result).toMatchObject({ role: { from: ADMIN, to: ADMIN, demotionKept: true } });
    expect(await roleOf(user)).toBe(ADMIN);
    const stored = await db.Identity.findByPk(identity.id, { rejectOnEmpty: true });
    expect(stored.grantedRoleId).toBe(USER);
  });

  test("lowers an Admin while another Admin keeps a working Identity", async () => {
    const user = await db.addUser({ email: "ann@test", UserRoleId: ADMIN });
    await boundIdentityFor(user);
    const other = await db.addUser({ UserRoleId: ADMIN });
    await db.Identity.create({ UserId: other.id, kind: "local", secret: SECRET });

    const result = await signIn(oidcLogin({ grantedRoleId: USER }));

    expect(result).toMatchObject({ role: { from: ADMIN, to: USER, demotionKept: false } });
    expect(await roleOf(user)).toBe(USER);
  });

  test("judges the remaining Admin by the sign-in settings the caller passes", async () => {
    const user = await db.addUser({ email: "ann@test", UserRoleId: ADMIN });
    await boundIdentityFor(user);
    const other = await db.addUser({ UserRoleId: ADMIN });
    await db.Identity.create({ UserId: other.id, kind: "local", secret: SECRET });
    const localOff = signInAvailability(authConfig([OIDC], false));

    const result = await signIn(oidcLogin({ grantedRoleId: USER }), { available: localOff });

    expect(result).toMatchObject({ role: { from: ADMIN, to: ADMIN, demotionKept: true } });
  });
});

describe("the caller's transaction", () => {
  const rolledBack = async (login: Profile) => {
    const failure = new Error("the audit entry could not be written");
    await expect(
      db.inTransaction(async (transaction) => {
        await externalLogin.signInExternal(login, SETTINGS, transaction);
        throw failure;
      }),
    ).rejects.toBe(failure);
  };

  test("takes a created account with it when it rolls back", async () => {
    await rolledBack(oidcLogin());
    expect(await counts()).toEqual({ users: 0, identities: 0 });
  });

  test("takes a bind and a role change with it when it rolls back", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user);
    const before = await counts();

    await rolledBack(oidcLogin({ grantedRoleId: ADMIN }));

    await expectNothingWritten(placeholder, before);
    const account = await db.User.findByPk(user.id, { rejectOnEmpty: true });
    expect(account.UserRoleId).toBe(USER);
  });

  test("takes a recorded login with it when it rolls back", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const identity = await boundIdentityFor(user, { lastLogin: BEFORE, claimName: "Before" });
    await rolledBack(oidcLogin({ name: "After" }));
    const stored = await db.Identity.findByPk(identity.id, { rejectOnEmpty: true });
    expect([stored.lastLogin, stored.claimName]).toEqual([BEFORE, "Before"]);
  });
});

describe.runIf(process.env.IDENTITY_TEST_POSTGRES_URL)("two logins at the same moment", () => {
  test("only one binds a placeholder they both could", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const placeholder = await placeholderFor(user);

    const settled = await Promise.allSettled([
      signIn(oidcLogin({ externalKey: "sub-a" })),
      signIn(oidcLogin({ externalKey: "sub-b" })),
    ]);

    const binds = settled.filter((s) => s.status === "fulfilled" && s.value.outcome === "bind");
    expect(binds).toHaveLength(1);
    const loser = settled.find((s) => !binds.includes(s))!;
    if (loser.status === "rejected") {
      expect(loser.reason).toBeInstanceOf(externalLogin.PlaceholderAlreadyBoundError);
    } else {
      expect(loser.value).toEqual({ outcome: "connectRequired", userId: user.id });
    }
    const stored = await db.Identity.findByPk(placeholder.id, { rejectOnEmpty: true });
    expect(["sub-a", "sub-b"]).toContain(stored.externalKey);
    expect(await counts()).toEqual({ users: 1, identities: 1 });
  });

  test("only one creates the account for a new person", async () => {
    const settled = await Promise.allSettled([signIn(oidcLogin()), signIn(oidcLogin())]);

    const created = settled.filter((s) => s.status === "fulfilled" && s.value.outcome === "create");
    expect(created.length).toBeGreaterThanOrEqual(1);
    for (const other of settled.filter((s) => !created.includes(s))) {
      expect(other.status === "rejected" || other.value.outcome === "known").toBe(true);
    }
    expect(await counts()).toEqual({ users: 1, identities: 1 });
  });
});

describe("loadLoginFacts", () => {
  const facts = (login: Partial<Profile>) =>
    db.inTransaction((transaction) =>
      externalLogin.loadLoginFacts(oidcLogin(login), SETTINGS, transaction),
    );

  test("returns every placeholder that holds one of the addresses, bound or not, and every account that owns one", async () => {
    const owner = await db.addUser({ email: "ann@test" });
    const holder = await db.addUser({ email: "holder@test" });
    await db.addUser({ email: "bystander@test" });
    const unbound = await placeholderFor(holder, {
      placeholderEmail: "ann@test",
      rejectedKeys: [{ providerUid: OIDC.uid, externalKey: "sub-old" }],
    });
    const bound = await placeholderFor(holder, {
      placeholderEmail: "second@test",
      providerUid: OIDC.uid,
      externalKey: "sub-bound",
    });
    await placeholderFor(holder, { placeholderEmail: "unrelated@test" });
    await db.Identity.create({ UserId: owner.id, kind: "local", secret: SECRET });

    const loaded = await facts({ email: ["ann@test", "second@test"] });

    expect(loaded.knownIdentity).toBeNull();
    expect(loaded.emailOwners).toEqual([{ id: owner.id, email: "ann@test" }]);
    expect(loaded.placeholders.sort((a, b) => a.id - b.id)).toEqual([
      {
        id: unbound.id,
        UserId: holder.id,
        placeholderEmail: "ann@test",
        externalKey: null,
        pinnedProviderUids: [OIDC.uid],
        rejectedKeys: [{ providerUid: OIDC.uid, externalKey: "sub-old" }],
      },
      {
        id: bound.id,
        UserId: holder.id,
        placeholderEmail: "second@test",
        externalKey: "sub-bound",
        pinnedProviderUids: [OIDC.uid],
        rejectedKeys: [],
      },
    ]);
    expect(loaded).toMatchObject({ requireVerifiedEmail: true, createAccounts: true });
  });

  test("returns the known Identity and nothing by email", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const identity = await boundIdentityFor(user);
    await placeholderFor(user);
    expect(await facts({})).toMatchObject({
      knownIdentity: { id: identity.id, UserId: user.id },
      placeholders: [],
      emailOwners: [],
    });
  });

  test("does not take the same key at another provider for the known Identity", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await boundIdentityFor(user, { providerUid: "uid-other" });
    expect((await facts({})).knownIdentity).toBeNull();
  });
});

describe("loginCanLowerARole", () => {
  test("is true only for a login whose mappings grant a role below Admin", () => {
    expect(externalLogin.loginCanLowerARole({ grantedRoleId: USER })).toBe(true);
    expect(externalLogin.loginCanLowerARole({ grantedRoleId: ADMIN })).toBe(false);
    expect(externalLogin.loginCanLowerARole({ grantedRoleId: null })).toBe(false);
    expect(externalLogin.loginCanLowerARole({})).toBe(false);
  });
});
