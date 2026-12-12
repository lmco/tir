import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { signInAvailability } from "../../../server/auth/identityGuard";
import {
  USER,
  UTC_ISO,
  authConfig,
  meetAtProviderCheck,
  openIdentityDb,
  type IdentityDb,
} from "../helpers/identityDb";

type ConnectModule = typeof import("../../../server/auth/identityConnect");
type ExternalLoginModule = typeof import("../../../server/auth/externalLogin");
type LocalLoginModule = typeof import("../../../server/auth/localLogin");
type Profile = import("../../../server/auth/externalLogin").ExternalLoginProfile;

const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };
const LDAP = { kind: "ldap" as const, uid: "uid-ldap" };
const CONFIG = authConfig([OIDC, LDAP]);
const AVAILABLE = signInAvailability(CONFIG);
const SECRET_KEY = "unit-test-pepper";
const PASSWORD = "Correct-Horse-1!";
const HELD_AT = new Date("2026-12-11T10:00:00.000Z");
const WITHIN = new Date("2026-12-11T10:09:59.999Z");
const AFTER = new Date("2026-12-11T10:10:00.000Z");

let db: IdentityDb;
let connect: ConnectModule;
let externalLogin: ExternalLoginModule;
let localLogin: LocalLoginModule;

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addConnectTables();
  connect = await import("../../../server/auth/identityConnect");
  externalLogin = await import("../../../server/auth/externalLogin");
  localLogin = await import("../../../server/auth/localLogin");
});

beforeEach(async () => {
  await db.PendingConnect.destroy({ where: {} });
  await db.clear();
});

afterAll(() => db.close());

const oidcLogin = (fields: Partial<Profile> = {}): Profile => ({
  kind: "oidc",
  providerUid: OIDC.uid,
  externalKey: "sub-ann",
  email: "ann@test",
  firstName: "Ann",
  lastName: "Example",
  groups: ["staff"],
  grantedRoleId: USER,
  ...fields,
});

const ldapLogin = (fields: Partial<Profile> = {}): Profile => ({
  kind: "ldap",
  providerUid: LDAP.uid,
  externalKey: "6f1c2a7e-0d43-4b8e-9a35-1f2e3d4c5b6a",
  email: ["ann.ldap@test", "ann@test"],
  firstName: "Ann",
  lastName: "Example",
  ...fields,
});

const withPassword = async (email: string) => {
  const user = await db.addUser({ email });
  await db.inTransaction((t) => localLogin.setLocalPassword(user.id, PASSWORD, SECRET_KEY, t));
  return user;
};

const signInExternal = (login: Profile) =>
  db.inTransaction((t) =>
    externalLogin.signInExternal(
      login,
      {
        requireVerifiedEmail: true,
        createAccounts: true,
        available: AVAILABLE,
        underLockoutGuardLock: true,
      },
      t,
    ),
  );

const signInLocal = (email: string) =>
  db.inTransaction((t) =>
    localLogin.signInLocal(
      { email, password: PASSWORD },
      { secretKey: SECRET_KEY, available: AVAILABLE },
      t,
    ),
  );

const hold = (login: Profile, userId: number, now = HELD_AT) =>
  db.inTransaction((t) => connect.holdPendingConnect(login, userId, t, now));

const consume = (token: string | undefined, userId: number, now = WITHIN, config = CONFIG) =>
  db.inTransaction((t) => connect.connectPendingLogin(token, userId, config, t, () => now));

const identitiesOf = (userId: number) =>
  db.Identity.findAll({ where: { UserId: userId }, order: [["id", "ASC"]] });

describe("holdPendingConnect", () => {
  test("stores the login under the hash of a fresh token, ten minutes in UTC", async () => {
    const ann = await withPassword("ann@test");
    const { token, expiresAt } = await hold(oidcLogin(), ann.id);

    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(expiresAt).toBe("2026-12-11T10:10:00.000Z");
    const rows = await db.PendingConnect.findAll();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).not.toBe(token);
    expect(rows[0]).toMatchObject({
      UserId: ann.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-ann",
      email: "ann@test",
      claimName: "Ann Example",
      claimGroups: ["staff"],
      grantedRoleId: USER,
      expiresAt,
    });
    expect(rows[0].creationDate).toMatch(UTC_ISO);
  });

  test("keeps the first LDAP mail value as the login's address", async () => {
    const ann = await withPassword("ann@test");
    await hold(ldapLogin(), ann.id);
    expect((await db.PendingConnect.findOne())?.email).toBe("ann.ldap@test");
  });

  test("drops held logins that have run out", async () => {
    const ann = await withPassword("ann@test");
    await hold(oidcLogin({ externalKey: "sub-old" }), ann.id, HELD_AT);
    await hold(oidcLogin(), ann.id, AFTER);
    const rows = await db.PendingConnect.findAll();
    expect(rows.map((row) => row.externalKey)).toEqual(["sub-ann"]);
  });

  test("goes with the account it names", async () => {
    const ann = await withPassword("ann@test");
    await hold(oidcLogin(), ann.id);
    await db.clear();
    expect(await db.PendingConnect.count()).toBe(0);
  });
});

describe("heldLoginFor and dropPendingConnect", () => {
  test("show a held login until it runs out, and drop it", async () => {
    const ann = await withPassword("ann@test");
    const { token } = await hold(oidcLogin(), ann.id);

    const seen = await db.inTransaction((t) => connect.heldLoginFor(token, t, WITHIN));
    expect(seen).toMatchObject({ UserId: ann.id, providerUid: OIDC.uid, email: "ann@test" });
    expect(await db.inTransaction((t) => connect.heldLoginFor(token, t, AFTER))).toBeNull();
    expect(await db.inTransaction((t) => connect.heldLoginFor("other", t, WITHIN))).toBeNull();
    expect(await db.inTransaction((t) => connect.heldLoginFor(undefined, t))).toBeNull();

    await db.inTransaction((t) => connect.dropPendingConnect(token, t));
    expect(await db.PendingConnect.count()).toBe(0);
  });
});

describe("connectPendingLogin", () => {
  test("attaches the held login to the named account and uses the hold up", async () => {
    const ann = await withPassword("ann@test");
    const { token } = await hold(oidcLogin(), ann.id);

    const result = await consume(token, ann.id);

    expect(result).toMatchObject({ outcome: "connected", pending: { UserId: ann.id } });
    const identities = await identitiesOf(ann.id);
    expect(identities.map((i) => i.kind)).toEqual(["local", "oidc"]);
    expect(identities[1]).toMatchObject({
      providerUid: OIDC.uid,
      externalKey: "sub-ann",
      placeholder: false,
      claimName: "Ann Example",
      claimGroups: ["staff"],
      grantedRoleId: USER,
      lastLogin: null,
    });
    expect(identities[1].boundAt).toMatch(UTC_ISO);
    expect(await db.PendingConnect.count()).toBe(0);
    expect(await consume(token, ann.id)).toEqual({ outcome: "none" });
  });

  test("attaches nothing for another account, and the hold is gone", async () => {
    const ann = await withPassword("ann@test");
    const bob = await withPassword("bob@test");
    const { token } = await hold(oidcLogin(), ann.id);

    expect(await consume(token, bob.id)).toMatchObject({
      outcome: "refused",
      reason: "otherAccount",
    });
    expect(await identitiesOf(bob.id)).toHaveLength(1);
    expect(await identitiesOf(ann.id)).toHaveLength(1);
    expect(await consume(token, ann.id)).toEqual({ outcome: "none" });
  });

  test("attaches nothing after ten minutes", async () => {
    const ann = await withPassword("ann@test");
    const { token } = await hold(oidcLogin(), ann.id);
    expect(await consume(token, ann.id, AFTER)).toMatchObject({ reason: "expired" });
    expect(await identitiesOf(ann.id)).toHaveLength(1);
  });

  test("attaches nothing when the hold runs out while the account lock is awaited", async () => {
    const ann = await withPassword("ann@test");
    const { token } = await hold(oidcLogin(), ann.id);
    let now = WITHIN;
    const findByPk = db.User.findByPk.bind(db.User);
    const lockWait = vi.spyOn(db.User, "findByPk").mockImplementation(async (...args) => {
      const found = await findByPk(...args);
      if (args[1]?.lock) now = AFTER;
      return found;
    });

    try {
      const result = await db.inTransaction((t) =>
        connect.connectPendingLogin(token, ann.id, CONFIG, t, () => now),
      );
      expect(result).toMatchObject({ outcome: "refused", reason: "expired" });
    } finally {
      lockWait.mockRestore();
    }
    expect(await identitiesOf(ann.id)).toHaveLength(1);
  });

  test("does nothing without a token or with an unknown one", async () => {
    const ann = await withPassword("ann@test");
    expect(await consume(undefined, ann.id)).toEqual({ outcome: "none" });
    expect(await consume("f".repeat(64), ann.id)).toEqual({ outcome: "none" });
  });

  test("attaches nothing when the key reached another account meanwhile", async () => {
    const ann = await withPassword("ann@test");
    const bob = await withPassword("bob@test");
    const { token } = await hold(oidcLogin(), ann.id);
    await db.Identity.create({
      UserId: bob.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-ann",
    });

    expect(await consume(token, ann.id)).toMatchObject({ reason: "keyHeldByAnotherAccount" });
    expect(await identitiesOf(ann.id)).toHaveLength(1);
  });

  test("does nothing when the key is on the account already", async () => {
    const ann = await withPassword("ann@test");
    const { token } = await hold(oidcLogin(), ann.id);
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-ann",
    });
    expect(await consume(token, ann.id)).toMatchObject({ outcome: "alreadyConnected" });
    expect(await identitiesOf(ann.id)).toHaveLength(2);
  });

  test("attaches nothing when the provider was deleted meanwhile", async () => {
    const ann = await withPassword("ann@test");
    const { token } = await hold(oidcLogin(), ann.id);
    const result = await consume(token, ann.id, WITHIN, authConfig([LDAP]));
    expect(result).toMatchObject({ reason: "providerGone" });
    expect(await identitiesOf(ann.id)).toHaveLength(1);
  });

  test("attaches nothing when the provider was turned off meanwhile", async () => {
    const ann = await withPassword("ann@test");
    const { token } = await hold(oidcLogin(), ann.id);
    const disabled = authConfig([{ ...OIDC, enable: false }, LDAP]);
    expect(await consume(token, ann.id, WITHIN, disabled)).toMatchObject({
      outcome: "refused",
      reason: "providerDisabled",
    });
    expect(await identitiesOf(ann.id)).toHaveLength(1);
    expect(await db.PendingConnect.count()).toBe(0);
  });

  test("attaches nothing through a provider the account already holds", async () => {
    const ann = await withPassword("ann@test");
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-ann-first",
    });
    const { token } = await hold(oidcLogin(), ann.id);
    expect(await consume(token, ann.id)).toMatchObject({
      outcome: "refused",
      reason: "providerAlreadyHeld",
    });
    expect(await identitiesOf(ann.id)).toHaveLength(2);
  });

  test("an LDAP login is attached by its key, whatever form the key has", async () => {
    const ann = await withPassword("ann@test");
    const { token } = await hold(ldapLogin(), ann.id);
    await consume(token, ann.id);
    const ldap = (await identitiesOf(ann.id)).find((i) => i.kind === "ldap");
    expect(ldap).toMatchObject({
      providerUid: LDAP.uid,
      externalKey: "6f1c2a7e-0d43-4b8e-9a35-1f2e3d4c5b6a",
    });
  });
});

describe("the connect prompt from login to login", () => {
  test("a refused login, a password sign-in, then the same login lands on the account", async () => {
    const ann = await withPassword("ann@test");

    const first = await signInExternal(oidcLogin());
    expect(first).toEqual({ outcome: "connectRequired", userId: ann.id });
    if (first.outcome !== "connectRequired") throw new Error("unreachable");
    const { token } = await hold(oidcLogin(), first.userId, new Date());

    const local = await signInLocal("ann@test");
    expect(local.outcome).toBe("signedIn");
    if (local.outcome !== "signedIn") throw new Error("unreachable");
    expect(await consume(token, local.user.id, new Date())).toMatchObject({
      outcome: "connected",
    });

    const again = await signInExternal(oidcLogin());
    expect(again).toMatchObject({ outcome: "known", user: { id: ann.id } });
  });

  test("an address a placeholder holds that the login cannot bind names that account", async () => {
    const ann = await withPassword("ann@test");
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "ann.sso@test",
      pinnedProviderUids: [LDAP.uid],
    });

    const first = await signInExternal(oidcLogin({ email: "ann.sso@test" }));
    expect(first).toEqual({ outcome: "connectRequired", userId: ann.id });
    if (first.outcome !== "connectRequired") throw new Error("unreachable");
    const { token } = await hold(oidcLogin({ email: "ann.sso@test" }), first.userId, new Date());

    const signedInThroughAnotherIdentity = await signInLocal("ann@test");
    if (signedInThroughAnotherIdentity.outcome !== "signedIn") throw new Error("unreachable");
    await consume(token, ann.id, new Date());
    expect(await signInExternal(oidcLogin({ email: "ann.sso@test" }))).toMatchObject({
      outcome: "known",
      user: { id: ann.id },
    });
  });

  test("the named account can be reached through an external Identity too", async () => {
    const ann = await withPassword("ann@test");
    await db.Identity.create({
      UserId: ann.id,
      kind: "ldap",
      providerUid: LDAP.uid,
      externalKey: "ldap-key-ann",
    });
    const first = await signInExternal(oidcLogin());
    if (first.outcome !== "connectRequired") throw new Error("unreachable");
    const { token } = await hold(oidcLogin(), first.userId, new Date());

    const throughLdap = await signInExternal(
      ldapLogin({ externalKey: "ldap-key-ann", email: "whatever@test" }),
    );
    expect(throughLdap).toMatchObject({ outcome: "known", user: { id: ann.id } });
    expect(await consume(token, ann.id, new Date())).toMatchObject({ outcome: "connected" });
  });
});

describe("connectSignedInLogin", () => {
  const settings = {
    requireVerifiedEmail: true,
    available: AVAILABLE,
    underLockoutGuardLock: true,
  };
  const connectAs = (userId: number, login: Profile, overrides: Partial<typeof settings> = {}) =>
    db.inTransaction((t) =>
      connect.connectSignedInLogin(userId, login, { ...settings, ...overrides }, t),
    );

  test("connects a login with a different email, and it then signs in to the account", async () => {
    const ann = await withPassword("ann@test");
    const login = oidcLogin({ email: "someone.else@test", externalKey: "sub-other" });

    const result = await connectAs(ann.id, login);

    expect(result).toMatchObject({ outcome: "connected", identity: { UserId: ann.id } });
    expect(await signInExternal(login)).toMatchObject({ outcome: "known", user: { id: ann.id } });
  });

  test("connects a login whose email is another account's email: the key decides", async () => {
    const ann = await withPassword("ann@test");
    await withPassword("bob@test");
    const login = oidcLogin({ email: "bob@test", externalKey: "sub-ann-2" });
    expect(await connectAs(ann.id, login)).toMatchObject({ outcome: "connected" });
    expect(await signInExternal(login)).toMatchObject({ user: { id: ann.id } });
  });

  test("does nothing for a key the account holds, refuses one another account holds", async () => {
    const ann = await withPassword("ann@test");
    const bob = await withPassword("bob@test");
    await db.Identity.create({
      UserId: bob.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-bob",
    });
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-ann",
    });

    expect(await connectAs(ann.id, oidcLogin())).toEqual({ outcome: "alreadyConnected" });
    expect(await connectAs(ann.id, oidcLogin({ externalKey: "sub-bob" }))).toEqual({
      outcome: "refused",
      reason: "keyHeldByAnotherAccount",
    });
    expect(await identitiesOf(ann.id)).toHaveLength(2);
  });

  test("refuses a login another account's placeholder is waiting for", async () => {
    const ann = await withPassword("ann@test");
    const bob = await db.addUser({ email: "bob@test" });
    await db.Identity.create({
      UserId: bob.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "bob@test",
      pinnedProviderUids: [OIDC.uid],
    });
    const result = await connectAs(
      ann.id,
      oidcLogin({ email: "bob@test", externalKey: "sub-bob" }),
    );
    expect(result).toEqual({ outcome: "refused", reason: "preparedForAnotherAccount" });
    expect(await identitiesOf(ann.id)).toHaveLength(1);
  });

  test("binds the account's own placeholder, which stays one that began as a placeholder", async () => {
    const ann = await withPassword("ann@test");
    const own = await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "ann@test",
      pinnedProviderUids: [OIDC.uid],
    });

    const result = await connectAs(ann.id, oidcLogin());

    expect(result).toMatchObject({ outcome: "bound", identity: { id: own.id } });
    await own.reload();
    expect(own).toMatchObject({ placeholder: true, providerUid: OIDC.uid, externalKey: "sub-ann" });
    expect(own.boundAt).toMatch(UTC_ISO);
    expect(await identitiesOf(ann.id)).toHaveLength(2);
  });

  test("a bind needs the lockout guard lock and an enabled provider", async () => {
    const ann = await withPassword("ann@test");
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "ann@test",
      pinnedProviderUids: [OIDC.uid],
    });

    await expect(connectAs(ann.id, oidcLogin(), { underLockoutGuardLock: false })).rejects.toThrow(
      externalLogin.BindNeedsLockError,
    );
    const ldapOnly = signInAvailability(authConfig([{ ...OIDC, enable: false }, LDAP]));
    expect(await connectAs(ann.id, oidcLogin(), { available: ldapOnly })).toEqual({
      outcome: "refused",
      reason: "providerDisabled",
    });
    const own = await db.Identity.findOne({ where: { UserId: ann.id, kind: "oidc" } });
    expect(own?.externalKey).toBeNull();
  });

  test("refuses a new sign-in through a provider the account already holds", async () => {
    const ann = await withPassword("ann@test");
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-ann",
    });
    const second = oidcLogin({ email: "ann.two@test", externalKey: "sub-ann-two" });
    expect(await connectAs(ann.id, second)).toEqual({
      outcome: "refused",
      reason: "providerAlreadyHeld",
    });
    expect(await identitiesOf(ann.id)).toHaveLength(2);
  });

  test("refuses a placeholder the account holds at the provider under another address", async () => {
    const ann = await withPassword("ann@test");
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "ann@test",
      pinnedProviderUids: [OIDC.uid],
    });
    const other = oidcLogin({ email: "ann.two@test", externalKey: "sub-ann-two" });
    expect(await connectAs(ann.id, other)).toMatchObject({ reason: "providerAlreadyHeld" });
  });

  test("refuses any login through a turned-off provider, not only a bind", async () => {
    const ann = await withPassword("ann@test");
    const ldapOnly = signInAvailability(authConfig([{ ...OIDC, enable: false }, LDAP]));
    const login = oidcLogin({ email: "x@test", externalKey: "sub-x" });
    expect(await connectAs(ann.id, login, { available: ldapOnly })).toEqual({
      outcome: "refused",
      reason: "providerDisabled",
    });
    expect(await identitiesOf(ann.id)).toHaveLength(1);
  });

  test("a connect never writes a second local Identity", async () => {
    const ann = await withPassword("ann@test");
    await connectAs(ann.id, oidcLogin({ email: "x@test", externalKey: "sub-x" }));
    expect(await db.Identity.count({ where: { UserId: ann.id, kind: "local" } })).toBe(1);
  });

  test("a held login cannot become a second local Identity, the table refuses one", async () => {
    const ann = await withPassword("ann@test");
    await expect(db.Identity.create({ UserId: ann.id, kind: "local" })).rejects.toThrow();
  });
});

describe("holdProfileConnect and its hold", () => {
  const SESSION_HASH = "a".repeat(64);
  const settings = { requireVerifiedEmail: true, available: AVAILABLE };
  const holdFor = (userId: number, login: Profile, now = HELD_AT) =>
    db.inTransaction((t) =>
      connect.holdProfileConnect({ userId, sessionHash: SESSION_HASH }, login, settings, t, now),
    );

  test("holds the login for the account and session and writes no Identity", async () => {
    const ann = await withPassword("ann@test");
    const held = await holdFor(ann.id, oidcLogin({ email: "other@test", emailVerified: true }));

    expect(held).toMatchObject({ outcome: "held", expiresAt: "2026-12-11T10:10:00.000Z" });
    expect(await identitiesOf(ann.id)).toHaveLength(1);
    const rows = await db.PendingConnect.findAll();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      UserId: ann.id,
      purpose: "profile",
      sessionHash: SESSION_HASH,
      email: "other@test",
      emailVerified: true,
      claimGroups: ["staff"],
    });
  });

  test("keeps one hold per account, the latest", async () => {
    const ann = await withPassword("ann@test");
    await holdFor(ann.id, oidcLogin({ externalKey: "sub-first" }));
    await holdFor(ann.id, oidcLogin({ externalKey: "sub-second" }));
    expect((await db.PendingConnect.findAll()).map((row) => row.externalKey)).toEqual([
      "sub-second",
    ]);
  });

  test("holds nothing for a login it would refuse or that is connected already", async () => {
    const ann = await withPassword("ann@test");
    const bob = await withPassword("bob@test");
    await db.Identity.create({
      UserId: bob.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-bob",
    });
    await db.Identity.create({
      UserId: ann.id,
      kind: "ldap",
      providerUid: LDAP.uid,
      externalKey: "key-ann",
    });

    expect(await holdFor(ann.id, oidcLogin({ externalKey: "sub-bob" }))).toEqual({
      outcome: "refused",
      reason: "keyHeldByAnotherAccount",
    });
    expect(await holdFor(ann.id, ldapLogin({ externalKey: "key-ann" }))).toEqual({
      outcome: "alreadyConnected",
    });
    expect(await db.PendingConnect.count()).toBe(0);
  });

  test("takeProfileConnect hands the login back once, with its claims", async () => {
    const ann = await withPassword("ann@test");
    const held = await holdFor(ann.id, oidcLogin({ email: "other@test", name: "Ann E." }));
    if (held.outcome !== "held") throw new Error("not held");

    const taken = await db.inTransaction((t) => connect.takeProfileConnect(held.token, t));
    expect(taken).toMatchObject({
      UserId: ann.id,
      sessionHash: SESSION_HASH,
      login: {
        kind: "oidc",
        providerUid: OIDC.uid,
        externalKey: "sub-ann",
        email: "other@test",
        name: "Ann E.",
        groups: ["staff"],
        grantedRoleId: USER,
      },
    });
    expect(await db.inTransaction((t) => connect.takeProfileConnect(held.token, t))).toBeNull();
  });

  test("a profile hold and a sign-in hold never stand in for each other", async () => {
    const ann = await withPassword("ann@test");
    const profile = await holdFor(ann.id, oidcLogin({ externalKey: "sub-profile" }));
    if (profile.outcome !== "held") throw new Error("not held");
    const prompt = await hold(oidcLogin({ externalKey: "sub-prompt" }), ann.id);

    expect(
      await db.inTransaction((t) => connect.heldLoginFor(profile.token, t, WITHIN)),
    ).toBeNull();
    expect(
      await db.inTransaction((t) =>
        connect.connectPendingLogin(profile.token, ann.id, CONFIG, t, () => WITHIN),
      ),
    ).toEqual({ outcome: "none" });
    expect(await db.inTransaction((t) => connect.profileConnectFor(prompt.token, t))).toBeNull();
    expect(await db.inTransaction((t) => connect.takeProfileConnect(prompt.token, t))).toBeNull();
    await db.inTransaction((t) => connect.dropPendingConnect(profile.token, t));
    await db.inTransaction((t) => connect.dropProfileConnect(prompt.token, ann.id, t));
    expect(await db.PendingConnect.count()).toBe(2);
  });

  test("dropProfileConnect drops only the named account's hold", async () => {
    const ann = await withPassword("ann@test");
    const bob = await withPassword("bob@test");
    const held = await holdFor(ann.id, oidcLogin());
    if (held.outcome !== "held") throw new Error("not held");

    await db.inTransaction((t) => connect.dropProfileConnect(held.token, bob.id, t));
    expect(await db.PendingConnect.count()).toBe(1);
    await db.inTransaction((t) => connect.dropProfileConnect(held.token, ann.id, t));
    expect(await db.PendingConnect.count()).toBe(0);
  });
});

describe("one hold used by two sign-ins at once", () => {
  test.skipIf(!process.env.IDENTITY_TEST_POSTGRES_URL)(
    "attaches once, the other sign-in finds nothing",
    async () => {
      const ann = await withPassword("ann@test");
      const { token } = await hold(oidcLogin(), ann.id, new Date());
      const results = await Promise.allSettled([
        consume(token, ann.id, new Date()),
        consume(token, ann.id, new Date()),
      ]);
      const outcomes = results.map((r) => (r.status === "fulfilled" ? r.value.outcome : "error"));
      expect(outcomes.sort()).toEqual(["connected", "none"]);
      expect(await identitiesOf(ann.id)).toHaveLength(2);
    },
  );
});

describe("two logins at one provider connected to one account at once", () => {
  afterEach(() => vi.restoreAllMocks());

  const settings = {
    requireVerifiedEmail: true,
    available: AVAILABLE,
    underLockoutGuardLock: true,
  };
  const connectNow = (userId: number, login: Profile) =>
    db.inTransaction((t) => connect.connectSignedInLogin(userId, login, settings, t));
  const atOidc = async (userId: number) =>
    (await identitiesOf(userId)).filter((identity) => identity.providerUid === OIDC.uid);
  const outcomesOf = (results: PromiseSettledResult<{ outcome: string; reason?: string }>[]) =>
    results
      .map((r) => (r.status === "fulfilled" ? r.value.reason ?? r.value.outcome : "error"))
      .sort();

  test("from the profile, the second is refused as a provider the account holds", async () => {
    const ann = await withPassword("ann@test");
    meetAtProviderCheck(db);

    const results = await Promise.allSettled([
      connectNow(ann.id, oidcLogin({ externalKey: "sub-one", email: "one@test" })),
      connectNow(ann.id, oidcLogin({ externalKey: "sub-two", email: "two@test" })),
    ]);

    expect(outcomesOf(results)).toEqual(["connected", "providerAlreadyHeld"]);
    expect(await atOidc(ann.id)).toHaveLength(1);
  });

  test("from two held logins at sign-in, the second is refused as a provider the account holds", async () => {
    const ann = await withPassword("ann@test");
    const now = new Date();
    const first = await hold(oidcLogin({ externalKey: "sub-one", email: "ann@test" }), ann.id, now);
    const second = await hold(
      oidcLogin({ externalKey: "sub-two", email: "ann@test" }),
      ann.id,
      now,
    );
    meetAtProviderCheck(db);

    const results = await Promise.allSettled([
      consume(first.token, ann.id, new Date()),
      consume(second.token, ann.id, new Date()),
    ]);

    expect(outcomesOf(results)).toEqual(["connected", "providerAlreadyHeld"]);
    expect(await atOidc(ann.id)).toHaveLength(1);
  });

  test("a profile connect and an Admin attach at once leave one sign-in at the provider", async () => {
    const { attachPlaceholder } = await import("../../../server/auth/accountCreation");
    const ann = await withPassword("ann@test");
    meetAtProviderCheck(db);

    const results = await Promise.allSettled([
      connectNow(ann.id, oidcLogin({ externalKey: "sub-one", email: "one@test" })),
      db.inTransaction((t) =>
        attachPlaceholder(ann.id, { providerUid: OIDC.uid, email: "two@test" }, CONFIG, t),
      ),
    ]);

    expect(outcomesOf(results)).toHaveLength(2);
    expect(outcomesOf(results)).toContain("providerAlreadyHeld");
    const identities = await identitiesOf(ann.id);
    const atProvider = identities.filter(
      (identity) =>
        identity.providerUid === OIDC.uid || identity.pinnedProviderUids.includes(OIDC.uid),
    );
    expect(atProvider).toHaveLength(1);
  });
});
