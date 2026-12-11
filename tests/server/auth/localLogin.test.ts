import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { parseLocalSecret, verifyLocalSecret } from "../../../server/auth/localSecret";
import {
  UTC_ISO,
  openIdentityDb,
  untilALockIsAwaited,
  type IdentityDb,
} from "../helpers/identityDb";

type LocalLoginModule = typeof import("../../../server/auth/localLogin");

const SECRET_KEY = "unit-test-pepper";
const PASSWORD = "Correct-Horse-1!";
const NOW = "2026-12-08T09:30:00.000Z";
const LATER = "2026-12-09T10:45:00.000Z";
const ON = { secretKey: SECRET_KEY, available: { local: true } };
const OFF = { secretKey: SECRET_KEY, available: { local: false } };

let db: IdentityDb;
let localLogin: LocalLoginModule;

beforeAll(async () => {
  db = await openIdentityDb();
  localLogin = await import("../../../server/auth/localLogin");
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

const setPassword = (userId: number, password = PASSWORD) =>
  db.inTransaction((transaction) =>
    localLogin.setLocalPassword(userId, password, SECRET_KEY, transaction),
  );

const signIn = (email: string, password = PASSWORD, settings = ON) =>
  db.inTransaction((transaction) =>
    localLogin.signInLocal({ email, password }, settings, transaction),
  );

const localIdentityOf = (userId: number) =>
  db.Identity.findOne({ where: { UserId: userId, kind: "local" }, rejectOnEmpty: true });

describe("setLocalPassword", () => {
  test("gives an account with no local Identity one that verifies the password", async () => {
    const user = await db.addUser();
    await db.Identity.create({
      UserId: user.id,
      kind: "oidc",
      providerUid: "uid-oidc",
      externalKey: "sub-1",
    });

    const { identity, created } = await setPassword(user.id);

    expect(created).toBe(true);
    expect(identity).toMatchObject({ UserId: user.id, kind: "local", placeholder: false });
    const stored = await localIdentityOf(user.id);
    expect(parseLocalSecret(stored.secret)).not.toBeNull();
    expect(verifyLocalSecret(PASSWORD, stored.secret, SECRET_KEY)).toBe(true);
    expect([stored.passwordChangedAt, stored.creationDate, stored.lastUpdate]).toEqual([
      NOW,
      NOW,
      NOW,
    ]);
    expect(await db.Identity.count({ where: { UserId: user.id } })).toBe(2);
  });

  test("replaces the password on the existing local Identity and moves passwordChangedAt", async () => {
    const user = await db.addUser();
    const first = await setPassword(user.id);
    vi.setSystemTime(new Date(LATER));

    const second = await setPassword(user.id, "Another-Pass-2!");

    expect(second.created).toBe(false);
    expect(second.identity.id).toBe(first.identity.id);
    const stored = await localIdentityOf(user.id);
    expect(verifyLocalSecret("Another-Pass-2!", stored.secret, SECRET_KEY)).toBe(true);
    expect(verifyLocalSecret(PASSWORD, stored.secret, SECRET_KEY)).toBe(false);
    expect([stored.passwordChangedAt, stored.lastUpdate, stored.creationDate]).toEqual([
      LATER,
      LATER,
      NOW,
    ]);
    expect(await db.Identity.count({ where: { UserId: user.id, kind: "local" } })).toBe(1);
  });

  test("fills a local Identity whose password a reset cleared", async () => {
    const user = await db.addUser();
    const cleared = await db.Identity.create({ UserId: user.id, kind: "local", secret: null });
    const { identity, created } = await setPassword(user.id);
    expect([created, identity.id]).toEqual([false, cleared.id]);
    expect(await signIn(user.email)).toMatchObject({ outcome: "signedIn" });
  });

  test("writes a UTC value from the real clock too", async () => {
    vi.useRealTimers();
    const user = await db.addUser();
    await setPassword(user.id);
    expect((await localIdentityOf(user.id)).passwordChangedAt).toMatch(UTC_ISO);
  });

  test("keeps the secret out of the SQL log", async () => {
    const user = await db.addUser();
    const logged: string[] = [];
    db.sequelize.options.logging = (sql: string) => logged.push(sql);
    db.sequelize.options.logQueryParameters = true;
    try {
      await setPassword(user.id);
      await setPassword(user.id, "Another-Pass-2!");
    } finally {
      db.sequelize.options.logging = false;
      db.sequelize.options.logQueryParameters = false;
    }
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join("\n")).not.toContain("$pbkdf2-sha256$");
  });

  test("is undone when the caller's transaction rolls back", async () => {
    const user = await db.addUser();
    const failure = new Error("the audit entry could not be written");
    await expect(
      db.inTransaction(async (transaction) => {
        await localLogin.setLocalPassword(user.id, PASSWORD, SECRET_KEY, transaction);
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await db.Identity.count()).toBe(0);
  });

  test("the database refuses a second local Identity for one account", async () => {
    const user = await db.addUser();
    await setPassword(user.id);
    await expect(db.Identity.create({ UserId: user.id, kind: "local" })).rejects.toThrow();
  });
});

describe("signInLocal", () => {
  test("signs in with the account's email and password and records the login time in UTC", async () => {
    const user = await db.addUser({ email: "ann@test" });
    const { identity } = await setPassword(user.id);
    vi.setSystemTime(new Date(LATER));

    const result = await signIn("ann@test");

    expect(result).toMatchObject({ outcome: "signedIn" });
    if (result.outcome !== "signedIn") throw new Error("unreachable");
    expect([result.user.id, result.identity.id]).toEqual([user.id, identity.id]);
    const stored = await localIdentityOf(user.id);
    expect([stored.lastLogin, stored.passwordChangedAt]).toEqual([LATER, NOW]);
  });

  test("follows the account's email when it changes", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await setPassword(user.id);
    await user.update({ email: "renamed@test" });

    expect(await signIn("renamed@test")).toMatchObject({ outcome: "signedIn" });
    expect(await signIn("ann@test")).toEqual({
      outcome: "refused",
      reason: "unknownEmail",
      userId: null,
    });
  });

  test("refuses a wrong password and one hashed under another key, without recording a login", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await setPassword(user.id);
    const refused = { outcome: "refused", reason: "wrongPassword", userId: user.id };

    expect(await signIn("ann@test", "Wrong-Pass-9!")).toEqual(refused);
    expect(
      await signIn("ann@test", PASSWORD, {
        secretKey: "another-pepper",
        available: { local: true },
      }),
    ).toEqual(refused);
    expect((await localIdentityOf(user.id)).lastLogin).toBeNull();
  });

  test("refuses an account with no local Identity, or one whose password was cleared", async () => {
    const external = await db.addUser({ email: "external@test" });
    await db.Identity.create({
      UserId: external.id,
      kind: "ldap",
      providerUid: "uid-ldap",
      externalKey: "uid=external",
    });
    const cleared = await db.addUser({ email: "cleared@test" });
    await db.Identity.create({ UserId: cleared.id, kind: "local", secret: null });

    expect(await signIn("external@test")).toEqual({
      outcome: "refused",
      reason: "noPassword",
      userId: external.id,
    });
    expect(await signIn("cleared@test")).toEqual({
      outcome: "refused",
      reason: "noPassword",
      userId: cleared.id,
    });
  });

  test("refuses a correct password while Local sign-in is not available", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await setPassword(user.id);
    expect(await signIn("ann@test", PASSWORD, OFF)).toEqual({
      outcome: "refused",
      reason: "localSignInOff",
      userId: user.id,
    });
    expect((await localIdentityOf(user.id)).lastLogin).toBeNull();
  });

  test("does not sign in with another account's password", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    const bob = await db.addUser({ email: "bob@test" });
    await setPassword(ann.id);
    await setPassword(bob.id, "Bobs-Own-Pass-3!");
    expect(await signIn("bob@test", PASSWORD)).toMatchObject({ reason: "wrongPassword" });
  });

  test("the recorded login is undone when the caller's transaction rolls back", async () => {
    const user = await db.addUser({ email: "ann@test" });
    await setPassword(user.id);
    const failure = new Error("the session could not be created");
    await expect(
      db.inTransaction(async (transaction) => {
        await localLogin.signInLocal({ email: "ann@test", password: PASSWORD }, ON, transaction);
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect((await localIdentityOf(user.id)).lastLogin).toBeNull();
  });
});

describe("signInLocal against a removal of the password sign-in", () => {
  test("refuses once the removal has committed", async () => {
    const user = await db.addUser();
    await setPassword(user.id);
    await db.Identity.destroy({ where: { UserId: user.id, kind: "local" } });

    expect(await signIn(user.email)).toMatchObject({ outcome: "refused", reason: "noPassword" });
  });

  test.runIf(Boolean(process.env.IDENTITY_TEST_POSTGRES_URL))(
    "waits for a removal in flight and then refuses",
    async () => {
      vi.useRealTimers();
      const user = await db.addUser();
      await setPassword(user.id);
      let destroyed!: () => void;
      const destroyedInRemoval = new Promise<void>((resolve) => (destroyed = resolve));
      let commit!: () => void;
      const removalMayCommit = new Promise<void>((resolve) => (commit = resolve));
      const removal = db.inTransaction(async (transaction) => {
        await db.Identity.destroy({ where: { UserId: user.id, kind: "local" }, transaction });
        destroyed();
        await removalMayCommit;
      });

      try {
        await Promise.race([destroyedInRemoval, removal]);
        let loginSettled = false;
        const login = signIn(user.email).finally(() => (loginSettled = true));
        await untilALockIsAwaited(db, { query: '%FROM "Identities"%FOR UPDATE%' });
        expect(loginSettled).toBe(false);

        commit();
        await removal;
        expect(await login).toMatchObject({ outcome: "refused", reason: "noPassword" });
      } finally {
        commit();
      }
    },
  );
});
