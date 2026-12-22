import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { hashLocalSecret } from "../../../server/auth/localSecret";
import {
  ADMIN,
  USER,
  authConfig,
  openIdentityDb,
  previewedBind,
  untilALockIsAwaited,
  type IdentityDb,
} from "../helpers/identityDb";

type Profile = import("../../../server/auth/externalLogin").ExternalLoginProfile;
type User = import("../../../db/models").User;

const SECRET_KEY = "unit-test-pepper";
const PASSWORD = "Correct-Horse-1!";

await vi.hoisted(async () => {
  const { createError } = await import("h3");
  Object.assign(globalThis, {
    createError,
    useRuntimeConfig: () => ({ secret_key: "unit-test-pepper" }),
    logger: { info: vi.fn(), warning: vi.fn(), error: vi.fn(), debug: vi.fn() },
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    getPasswordViolations: () => Promise.resolve([]),
  });
});
const settings = vi.hoisted(() => ({
  failurePolicy: "strict",
  trustedProxyDepth: 0,
  problems: [],
}));
const stored = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));

vi.mock("../../../server/audit/settings", () => ({ auditSettings: () => settings }));
vi.mock("~/server/utils/config/authConfig", async (original) => ({
  ...(await original<typeof import("../../../server/utils/config/authConfig")>()),
  loadAuthConfig: () => Promise.resolve(stored.config),
}));
vi.mock("~/server/auth/authServiceManager", () => ({
  getAuthServiceManager: () => ({ reload: () => Promise.resolve() }),
}));
vi.mock("h3", async (original) => ({
  ...(await original<typeof import("h3")>()),
  setCookie: vi.fn(),
}));
vi.mock("~/server/utils/password", () => ({ getPasswordViolations: () => Promise.resolve([]) }));
vi.mock("~/server/utils/permissionCheck", () => ({
  requireSessionUser: (event: unknown) => (globalThis as any).requireSessionUser(event),
}));
vi.mock("~/server/auth/providerRedirect", () => ({
  startProviderRedirect: () =>
    Promise.resolve({
      state: "state-of-the-wrong-person",
      providerKey: "oidc:1",
      redirect: "/idp",
    }),
}));

const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };
const LDAP = { kind: "ldap" as const, uid: "uid-ldap" };
const BOUND_AT = "2026-12-10T15:00:00.000Z";
const WRONG_SESSION = "session-of-the-wrongly-bound-person";
const SIGN_IN_REMOVED =
  "This sign-in was removed from its account while you signed in. Sign in again.";
const SIGNED_OUT =
  "The sign-in was not connected because you were signed out. Sign in and start again from your profile.";

let db: IdentityDb;
let local: { authenticate: (event: any, credentials: any) => Promise<any> };
let external: { signIn: (event: any, fields?: Partial<Profile>) => Promise<any> };
let reset: typeof import("../../../server/auth/placeholderReset");
let lockAccount: typeof import("../../../server/auth/accountLock").lockAccount;
let refusals: string[];
let auditLogger: typeof import("../../../server/audit/auditLogger").auditLogger;
let setAuditActor: typeof import("../../../server/audit/audit").setAuditActor;
let routes: Record<
  | "attach"
  | "remove"
  | "setPassword"
  | "createUser"
  | "startConnect"
  | "editUser"
  | "deleteUser"
  | "saveAuthSettings"
  | "deleteToken"
  | "cancelProfileConnect",
  any
>;

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addAuditAndSessionTables();
  await db.addConnectTables();
  await db.addTokenTable();
  await db.UserRole.sync();
  for (const name of ["Admin", "User"]) await db.UserRole.create({ name } as any);
  ({ auditLogger } = await import("../../../server/audit/auditLogger"));
  ({ setAuditActor } = await import("../../../server/audit/audit"));
  reset = await import("../../../server/auth/placeholderReset");
  ({ lockAccount } = await import("../../../server/auth/accountLock"));
  const { AuthProvider, CONNECT_REQUIRED_REFUSAL } = await import(
    "../../../server/auth/authProvider"
  );
  refusals = [SIGN_IN_REMOVED, SIGNED_OUT, CONNECT_REQUIRED_REFUSAL];
  class TestProvider extends AuthProvider {
    init = () => Promise.resolve();
    authenticate = () => Promise.resolve(null);
    signIn(event: any, fields: Partial<Profile> = {}) {
      return this.finalizeLogin(event, wrongPersonsLogin(fields), {
        requireVerifiedEmail: false,
        createAccounts: true,
      });
    }
  }
  external = new TestProvider();
  const { LocalAuthProvider, LOCAL_LOGIN_REFUSAL } = await import(
    "../../../server/auth/localAuthProvider"
  );
  local = new LocalAuthProvider({});
  refusals.push(LOCAL_LOGIN_REFUSAL);
  const { Timezone } = await import("../../../db/models");
  await Timezone.sync();
  await Timezone.create({ id: 1, name: "Etc/UTC" } as any);
  const route = async (path: string) => (await import(`../../../server/api/${path}`)).default;
  routes = {
    attach: await route("users/[id]/identities.post"),
    remove: await route("users/[id]/identities/[identityId].delete"),
    setPassword: await route("auth/setPW.post"),
    createUser: await route("users/create.post"),
    startConnect: await route("auth/connect/start.post"),
    editUser: await route("users/edit.put"),
    deleteUser: await route("users/delete.post"),
    saveAuthSettings: await route("config/authSave.post"),
    deleteToken: await route("users/tokens/[id].delete"),
    cancelProfileConnect: await route("auth/connect/confirm.delete"),
  };
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  stored.config = authConfig([OIDC, LDAP]) as Record<string, unknown>;
  await db.clearAuditAndSessions();
  await db.PendingConnect.destroy({ where: {} });
  await db.ConnectIntent.destroy({ where: {} });
  await db.Token.destroy({ where: {} });
  await db.clear();
});

afterAll(() => db.close());

const wrongPersonsLogin = (fields: Partial<Profile> = {}): Profile => ({
  kind: "oidc",
  providerUid: OIDC.uid,
  externalKey: "sub-wrong-person",
  email: "ann@test",
  firstName: "Wrong",
  lastName: "Person",
  grantedRoleId: null,
  ...fields,
});

const wrongDirectoryLogin = { kind: "ldap", providerUid: LDAP.uid, externalKey: "uid=wrong" };

function request(context: Record<string, unknown> = {}) {
  return {
    node: {
      req: { headers: { cookie: "" }, method: "POST", socket: { remoteAddress: "10.0.0.9" } },
      res: { getHeader: () => undefined, setHeader: vi.fn() },
    },
    path: "/api/auth/login",
    context,
  } as any;
}

async function wronglyBoundAccount() {
  const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
  await db.Identity.create({
    UserId: ann.id,
    kind: "local",
    secret: hashLocalSecret(PASSWORD, SECRET_KEY),
    passwordChangedAt: new Date().toISOString(),
  });
  const placeholder = await db.Identity.create({
    UserId: ann.id,
    kind: "oidc",
    placeholder: true,
    placeholderEmail: "ann@test",
    pinnedProviderUids: [OIDC.uid],
    providerUid: OIDC.uid,
    externalKey: "sub-wrong-person",
    boundAt: BOUND_AT,
  });
  await db.Session.create({
    id: WRONG_SESSION,
    UserId: ann.id,
    authMethod: "oidc",
    expiresAt: "2999-01-01T00:00:00.000Z",
  });
  return { ann, placeholder };
}

const resetNow = (ann: User, identityId: number) =>
  db.inTransaction(async (t) => {
    await lockAccount(ann.id, t);
    const previewed = await previewedBind(db, identityId, t);
    return reset.resetPlaceholder(
      { userId: ann.id, identityId, keep: [], previewed },
      stored.config as Record<string, never>,
      t,
    );
  });

const loginAsWrongPerson = () => external.signIn(request());

const passwordLoginAsWrongPerson = () =>
  local.authenticate(request(), { email: "ann@test", password: PASSWORD });

const connectAsWrongPerson = (ann: User) => {
  const event = request({ connectFor: { sessionId: WRONG_SESSION, user: ann } });
  setAuditActor(event, ann, { id: WRONG_SESSION, authMethod: "oidc" });
  return external.signIn(event, wrongDirectoryLogin as Partial<Profile>);
};

async function expectNoWayBackIn(ann: User, placeholderId: number) {
  const placeholder = await db.Identity.findByPk(placeholderId, { rejectOnEmpty: true });
  expect(placeholder).toMatchObject({
    externalKey: null,
    rejectedKeys: [{ providerUid: OIDC.uid, externalKey: "sub-wrong-person" }],
  });
  expect(await db.Session.count({ where: { UserId: ann.id } })).toBe(0);
  const keys = (await db.Identity.findAll({ where: { UserId: ann.id } })).map(
    (identity) => identity.externalKey,
  );
  expect(keys).not.toContain("uid=wrong");
  expect(keys).not.toContain("sub-wrong-person");
  const password = await db.Identity.findOne({ where: { UserId: ann.id, kind: "local" } });
  expect(password?.secret).toBeNull();
}

function pauseAtFirstAccountLock() {
  const findByPk = db.User.findByPk.bind(db.User) as (...args: any[]) => Promise<any>;
  let arrived!: () => void;
  let release!: () => void;
  const atLock = new Promise<void>((resolve) => (arrived = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  let paused = false;
  vi.spyOn(db.User, "findByPk").mockImplementation(async (...args: any[]) => {
    if (!paused && args[1]?.lock) {
      paused = true;
      arrived();
      await gate;
    }
    return findByPk(...args);
  });
  return { atLock, release };
}

function pauseResetBeforeItCommits() {
  const destroy = db.ConnectIntent.destroy.bind(db.ConnectIntent) as (...args: any[]) => any;
  let arrived!: () => void;
  let release!: () => void;
  const atCommit = new Promise<void>((resolve) => (arrived = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(db.ConnectIntent, "destroy").mockImplementationOnce(async (...args: any[]) => {
    arrived();
    await gate;
    return destroy(...args);
  });
  return { atCommit, release };
}

const finishedOrWaitingOnALock = (write: Promise<unknown>) =>
  Promise.race([write.then(noop, noop), untilALockIsAwaited(db).catch(noop)]);

function noop() {}

async function wronglyBoundAdmin() {
  await db.addUser({ email: "resetter@test", UserRoleId: ADMIN }).then((resetter) =>
    db.Identity.create({
      UserId: resetter.id,
      kind: "local",
      secret: hashLocalSecret(PASSWORD, SECRET_KEY),
    }),
  );
  const bound = await wronglyBoundAccount();
  await bound.ann.update({ UserRoleId: ADMIN });
  return bound;
}

function routeRequestBy(user: User, parts: { params?: object; body?: object } = {}) {
  const event = {
    ...request({ params: parts.params }),
    body: parts.body,
  };
  event.node.req.headers.cookie = `tirsession=${WRONG_SESSION}`;
  const signedIn = () => {
    setAuditActor(event, user, { id: WRONG_SESSION, authMethod: "oidc" });
    return Promise.resolve({ user, UserRoleId: user.UserRoleId, credential: "session" });
  };
  vi.stubGlobal("requireSessionUser", signedIn);
  vi.stubGlobal("requireAdmin", signedIn);
  vi.stubGlobal("requireSelfOrAdmin", signedIn);
  return event;
}

async function writeWhileTheResetCommits(
  ann: User,
  placeholderId: number,
  write: () => Promise<any>,
) {
  const { atCommit, release } = pauseResetBeforeItCommits();
  const resetting = resetNow(ann, placeholderId);
  await atCommit;
  const writing = write();
  await finishedOrWaitingOnALock(writing);
  release();
  expect((await resetting).outcome).toBe("reset");
  return await writing;
}

const SIGN_IN_AGAIN = { statusCode: 401, statusMessage: "Sign in again." };

describe("a reset overlapping the wrongly bound person's logins and connect", () => {
  test("leaves the cleared key no way back in, whichever finishes first", async () => {
    for (let round = 0; round < 4; round++) {
      await db.clearAuditAndSessions();
      await db.clear();
      const { ann, placeholder } = await wronglyBoundAccount();

      const settled = await Promise.allSettled([
        loginAsWrongPerson(),
        passwordLoginAsWrongPerson(),
        connectAsWrongPerson(ann),
        resetNow(ann, placeholder.id),
      ]);

      expect(settled[3]).toMatchObject({ status: "fulfilled", value: { outcome: "reset" } });
      for (const result of settled.slice(0, 3)) {
        if (result.status === "fulfilled") continue;
        expect(refusals).toContain(result.reason.message);
      }
      await expectNoWayBackIn(ann, placeholder.id);
    }
  }, 30_000);
});

describe.runIf(process.env.IDENTITY_TEST_POSTGRES_URL)(
  "a reset and a login at the same moment",
  () => {
    test("a login that read the account before the reset committed is refused", async () => {
      const { ann, placeholder } = await wronglyBoundAccount();
      const { atLock, release } = pauseAtFirstAccountLock();

      const login = loginAsWrongPerson();
      await atLock;
      expect((await resetNow(ann, placeholder.id)).outcome).toBe("reset");
      release();

      await expect(login).rejects.toMatchObject({ message: SIGN_IN_REMOVED });
      await expectNoWayBackIn(ann, placeholder.id);
    });

    test("a login through a sign-in the reset removed while it waited is refused and audited", async () => {
      const { ann, placeholder } = await wronglyBoundAccount();
      await db.Identity.create({
        UserId: ann.id,
        kind: "ldap",
        providerUid: LDAP.uid,
        externalKey: "uid=wrong",
        boundAt: new Date().toISOString(),
      });
      const { atLock, release } = pauseAtFirstAccountLock();

      const login = external.signIn(request(), wrongDirectoryLogin as Partial<Profile>);
      await atLock;
      expect((await resetNow(ann, placeholder.id)).outcome).toBe("reset");
      release();

      await expect(login).rejects.toMatchObject({ message: SIGN_IN_REMOVED });
      expect(auditLogger.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "auth.login",
          outcome: "denied",
          detail: { authMethod: "ldap", reason: "sign-in removed during login" },
        }),
      );
      await expectNoWayBackIn(ann, placeholder.id);
    });

    test("a login that waited while the reset and a rebind at another provider with the same key text committed is refused and changes nothing", async () => {
      const { ann, placeholder } = await wronglyBoundAccount();
      await placeholder.update({ pinnedProviderUids: [OIDC.uid, LDAP.uid] });
      const rightPersonsLogin = {
        kind: "ldap",
        providerUid: LDAP.uid,
        externalKey: "sub-wrong-person",
        name: "Right Person",
      };
      const { atLock, release } = pauseAtFirstAccountLock();

      const login = loginAsWrongPerson();
      await atLock;
      expect((await resetNow(ann, placeholder.id)).outcome).toBe("reset");
      await external.signIn(request(), rightPersonsLogin as Partial<Profile>);
      const rebound = await db.Identity.findByPk(placeholder.id, { rejectOnEmpty: true });
      release();

      await expect(login).rejects.toMatchObject({ message: SIGN_IN_REMOVED });
      expect(auditLogger.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "auth.login",
          outcome: "denied",
          detail: { authMethod: "oidc", reason: "sign-in removed during login" },
        }),
      );
      const stored = await db.Identity.findByPk(placeholder.id, { rejectOnEmpty: true });
      expect(stored.toJSON()).toEqual(rebound.toJSON());
      expect(stored).toMatchObject({
        providerUid: LDAP.uid,
        externalKey: "sub-wrong-person",
        claimName: "Right Person",
      });
      expect(await db.Session.count({ where: { UserId: ann.id } })).toBe(1);
    });

    test("a reset that starts while a login writes waits for it and then ends its session", async () => {
      const { ann, placeholder } = await wronglyBoundAccount();
      const create = db.Session.create.bind(db.Session) as (...args: any[]) => Promise<any>;
      let wrote!: () => void;
      let release!: () => void;
      const written = new Promise<void>((resolve) => (wrote = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      vi.spyOn(db.Session, "create").mockImplementation(async (...args: any[]) => {
        const session = await create(...args);
        wrote();
        await gate;
        return session;
      });

      const login = loginAsWrongPerson();
      await written;
      const resetting = resetNow(ann, placeholder.id);
      await untilALockIsAwaited(db);
      release();

      expect(await login).toMatchObject({ user: { id: ann.id } });
      expect((await resetting).outcome).toBe("reset");
      await expectNoWayBackIn(ann, placeholder.id);
    });

    test("a connect that waited for the reset finds its session ended and connects nothing", async () => {
      const { ann, placeholder } = await wronglyBoundAccount();
      const { atLock, release } = pauseAtFirstAccountLock();

      const connect = connectAsWrongPerson(ann);
      await atLock;
      expect((await resetNow(ann, placeholder.id)).outcome).toBe("reset");
      release();

      await expect(connect).rejects.toMatchObject({ outcome: "signedOut" });
      await expectNoWayBackIn(ann, placeholder.id);
    });
    test("an Admin attach to the account that waited for its reset is refused and attaches nothing", async () => {
      const { ann, placeholder } = await wronglyBoundAdmin();
      const { atLock, release } = pauseAtFirstAccountLock();

      const attaching = routes.attach(
        routeRequestBy(ann, {
          params: { id: String(ann.id) },
          body: { providerUid: LDAP.uid, email: "wrong@elsewhere.test" },
        }),
      );
      await atLock;
      expect((await resetNow(ann, placeholder.id)).outcome).toBe("reset");
      release();

      await expect(attaching).rejects.toMatchObject(SIGN_IN_AGAIN);
      expect(await db.Identity.count({ where: { UserId: ann.id, kind: "ldap" } })).toBe(0);
      await expectNoWayBackIn(ann, placeholder.id);
    });

    test("a sign-in remove by a session the reset is ending is refused on another account", async () => {
      const { ann, placeholder } = await wronglyBoundAdmin();
      const bob = await db.addUser({ email: "bob@test", UserRoleId: USER });
      await db.Identity.create({ UserId: bob.id, kind: "local", secret: "kept" });
      const bobs = await db.Identity.create({
        UserId: bob.id,
        kind: "ldap",
        providerUid: LDAP.uid,
        externalKey: "uid=bob",
        boundAt: BOUND_AT,
      });

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () =>
          routes.remove(
            routeRequestBy(ann, { params: { id: String(bob.id), identityId: String(bobs.id) } }),
          ),
        ),
      ).rejects.toMatchObject(SIGN_IN_AGAIN);
      expect(await db.Identity.count({ where: { id: bobs.id } })).toBe(1);
    });

    test("a password set by a session the reset is ending is refused on another account", async () => {
      const { ann, placeholder } = await wronglyBoundAdmin();
      const bob = await db.addUser({ email: "bob@test", UserRoleId: USER });
      await db.Identity.create({ UserId: bob.id, kind: "local", secret: "bobs-secret" });

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () =>
          routes.setPassword(
            routeRequestBy(ann, { body: { email: "bob@test", password: "Wrong-Persons-1!" } }),
          ),
        ),
      ).rejects.toMatchObject(SIGN_IN_AGAIN);
      const bobsPassword = await db.Identity.findOne({ where: { UserId: bob.id, kind: "local" } });
      expect(bobsPassword?.secret).toBe("bobs-secret");
    });

    test("an account create by a session the reset is ending is refused and creates nothing", async () => {
      const { ann, placeholder } = await wronglyBoundAdmin();

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () =>
          routes.createUser(
            routeRequestBy(ann, {
              body: {
                firstName: "Wrong",
                lastName: "Person",
                email: "way-back-in@test",
                UserRoleId: ADMIN,
                placeholder: { providerUid: OIDC.uid },
              },
            }),
          ),
        ),
      ).rejects.toMatchObject(SIGN_IN_AGAIN);
      expect(await db.User.count({ where: { email: "way-back-in@test" } })).toBe(0);
    });

    test("a role change by a session the reset is ending is refused on another account", async () => {
      const { ann, placeholder } = await wronglyBoundAdmin();
      const bob = await db.addUser({ email: "bob@test", UserRoleId: USER });

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () =>
          routes.editUser(routeRequestBy(ann, { body: { id: bob.id, UserRoleId: ADMIN } })),
        ),
      ).rejects.toMatchObject(SIGN_IN_AGAIN);
      expect((await db.User.findByPk(bob.id))?.UserRoleId).toBe(USER);
    });

    test("an account delete by a session the reset is ending is refused and deletes nothing", async () => {
      const { ann, placeholder } = await wronglyBoundAdmin();
      const bob = await db.addUser({ email: "bob@test", UserRoleId: USER });

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () =>
          routes.deleteUser(routeRequestBy(ann, { body: { id: bob.id } })),
        ),
      ).rejects.toMatchObject(SIGN_IN_AGAIN);
      expect(await db.User.count({ where: { id: bob.id } })).toBe(1);
    });

    test("an account delete by an Admin demoted while it waited is refused with a denied entry and deletes nothing", async () => {
      const { ann } = await wronglyBoundAdmin();
      const bob = await db.addUser({ email: "bob@test", UserRoleId: USER });
      let demoted!: () => void;
      let release!: () => void;
      const holding = new Promise<void>((resolve) => (demoted = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      const demoting = db.inTransaction(async (transaction) => {
        await lockAccount(ann.id, transaction);
        await db.User.update({ UserRoleId: USER }, { where: { id: ann.id }, transaction });
        demoted();
        await gate;
      });
      await holding;

      const deleting = routes.deleteUser(routeRequestBy(ann, { body: { id: bob.id } }));
      await untilALockIsAwaited(db);
      release();
      await demoting;

      await expect(deleting).rejects.toMatchObject({
        statusCode: 403,
        statusMessage: "Administrator role required.",
      });
      expect(await db.User.count({ where: { id: bob.id } })).toBe(1);
      const entries = (await db.auditEntries()).filter((entry) => entry.action === "user.delete");
      expect(entries).toMatchObject([
        {
          outcome: "denied",
          actorUserId: ann.id,
          targetUserId: bob.id,
          detail: { reason: "no longer an administrator" },
        },
      ]);
    });

    test("a sign-in settings save by a session the reset is ending is refused and saves nothing", async () => {
      const { ann, placeholder } = await wronglyBoundAdmin();
      const { TirConfig } = await import("../../../db/models/tirConfig");
      await TirConfig.destroy({ where: {} });

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () =>
          routes.saveAuthSettings(routeRequestBy(ann, { body: { local: { passwordLength: 20 } } })),
        ),
      ).rejects.toMatchObject(SIGN_IN_AGAIN);
      expect(await TirConfig.count()).toBe(0);
    });

    test("a token delete by a session the reset is ending is refused and keeps the older token", async () => {
      const { ann, placeholder } = await wronglyBoundAccount();
      const older = await db.Token.create({
        UserId: ann.id,
        name: "made before the bind",
        prefix: "tir_older",
        tokenHash: "hash-older",
        expiresAt: "2999-01-01T00:00:00.000Z",
        creationDate: "2026-12-10T14:00:00.000Z",
        lastUpdate: "2026-12-10T14:00:00.000Z",
      });

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () =>
          routes.deleteToken(routeRequestBy(ann, { params: { id: String(older.id) } })),
        ),
      ).rejects.toMatchObject({ statusCode: 401 });
      expect(await db.Token.count({ where: { id: older.id } })).toBe(1);
    });

    test("a profile connect cancel by a session the reset is ending is refused as signed out", async () => {
      const { ann, placeholder } = await wronglyBoundAccount();

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () =>
          routes.cancelProfileConnect(routeRequestBy(ann)),
        ),
      ).rejects.toMatchObject(SIGN_IN_AGAIN);
    });

    test("a connect start by a session the reset is ending is refused and records nothing", async () => {
      const { ann, placeholder } = await wronglyBoundAccount();

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () =>
          routes.startConnect(routeRequestBy(ann, { body: { kind: "oidc" } })),
        ),
      ).rejects.toMatchObject(SIGN_IN_AGAIN);
      expect(await db.ConnectIntent.count({ where: { UserId: ann.id } })).toBe(0);
    });

    test("a provider's answer to a profile connect is not held for a session the reset is ending", async () => {
      const { ann, placeholder } = await wronglyBoundAccount();
      const connectFor = { sessionId: WRONG_SESSION, user: ann, confirm: true };

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () => {
          const event = request({ connectFor });
          setAuditActor(event, ann, { id: WRONG_SESSION, authMethod: "oidc" });
          return external.signIn(event, wrongDirectoryLogin as Partial<Profile>);
        }),
      ).rejects.toMatchObject({ outcome: "signedOut" });
      expect(await db.PendingConnect.count({ where: { UserId: ann.id } })).toBe(0);
      await expectNoWayBackIn(ann, placeholder.id);
    });

    test("a profile connect confirm that waited for the reset is refused as signed out", async () => {
      const { ann, placeholder } = await wronglyBoundAccount();
      const { confirmProfileConnect } = await import("../../../server/auth/connectFlow");
      const { holdProfileConnect } = await import("../../../server/auth/identityConnect");
      const { secretHash } = await import("../../../server/auth/connectIntent");
      const { signInAvailability } = await import("../../../server/auth/identityGuard");
      const login = { ...wrongPersonsLogin(), ...wrongDirectoryLogin } as Profile;
      const held = await db.inTransaction((t) =>
        holdProfileConnect(
          { userId: ann.id, sessionHash: secretHash(WRONG_SESSION) },
          login,
          { requireVerifiedEmail: false, available: signInAvailability(stored.config as any) },
          t,
        ),
      );
      if (held.outcome !== "held") throw new Error("the profile connect was not held");
      const event = request();
      event.node.req.headers.cookie = `tirsession=${WRONG_SESSION}`;
      setAuditActor(event, ann, { id: WRONG_SESSION, authMethod: "oidc" });

      await expect(
        writeWhileTheResetCommits(ann, placeholder.id, () =>
          confirmProfileConnect(
            event,
            { token: held.token, holdId: secretHash(secretHash(held.token)) },
            ann,
          ),
        ),
      ).rejects.toMatchObject({ outcome: "signedOut" });
      await expectNoWayBackIn(ann, placeholder.id);
    });
  },
);
