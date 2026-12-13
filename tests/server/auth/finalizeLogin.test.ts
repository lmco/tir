import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { Transaction } from "sequelize";
import { hashLocalSecret } from "../../../server/auth/localSecret";
import { ADMIN, USER, authConfig, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

type Profile = import("../../../server/auth/externalLogin").ExternalLoginProfile;
type AuthProviderModule = typeof import("../../../server/auth/authProvider");
type LoginPolicy = import("../../../server/auth/authProvider").LoginPolicy;

const generalLog = vi.hoisted(() => {
  const logger = { info: vi.fn(), warning: vi.fn(), error: vi.fn(), debug: vi.fn() };
  Object.assign(globalThis, { logger });
  return logger;
});
const settings = vi.hoisted(() => ({
  failurePolicy: "strict",
  trustedProxyDepth: 0,
  problems: [],
}));
const stored = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));

vi.mock("../../../server/audit/settings", () => ({ auditSettings: () => settings }));
vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: () => Promise.resolve(stored.config),
}));
vi.mock("../../../server/auth/lockoutGuardLock", async (original) => {
  const actual = await original<typeof import("../../../server/auth/lockoutGuardLock")>();
  return { withLockoutGuardLock: vi.fn(actual.withLockoutGuardLock) };
});
vi.mock("h3", async (original) => ({
  ...(await original<typeof import("h3")>()),
  setCookie: vi.fn(),
}));

const { setCookie } = await import("h3");

const LDAP = { kind: "ldap" as const, uid: "uid-ldap" };
const LIBRARY_MANAGER = 3;
const FRY = "fry@planetexpress.com";
const HERMES = "hermes@planetexpress.com";
const DN = "uid=fry,ou=people,dc=planetexpress";
const ON_POSTGRES = Boolean(process.env.IDENTITY_TEST_POSTGRES_URL);

let db: IdentityDb;
let authProvider: AuthProviderModule;
let auditLogger: typeof import("../../../server/audit/auditLogger").auditLogger;
let withLockoutGuardLock: typeof import("../../../server/auth/lockoutGuardLock").withLockoutGuardLock;
let provider: {
  signIn: (
    fields?: Partial<Profile>,
    policy?: Partial<LoginPolicy>,
  ) => Promise<{ sessionId: string; user: any }>;
};

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addAuditAndSessionTables();
  await db.addConnectTables();
  authProvider = await import("../../../server/auth/authProvider");
  ({ auditLogger } = await import("../../../server/audit/auditLogger"));
  ({ withLockoutGuardLock } = await import("../../../server/auth/lockoutGuardLock"));

  class TestProvider extends authProvider.AuthProvider {
    init = () => Promise.resolve();
    authenticate = () => Promise.resolve(null);
    signIn(fields: Partial<Profile> = {}, policy: Partial<LoginPolicy> = {}) {
      return this.finalizeLogin(request(), ldapLogin(fields), {
        requireVerifiedEmail: false,
        createAccounts: true,
        ...policy,
      });
    }
  }
  provider = new TestProvider();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(setCookie).mockClear();
  vi.mocked(withLockoutGuardLock).mockClear();
  Object.values(generalLog).forEach((line) => line.mockClear());
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  settings.failurePolicy = "strict";
  stored.config = authConfig([LDAP]) as Record<string, unknown>;
  await db.clearAuditAndSessions();
  await db.clear();
});

afterAll(() => db.close());

function request() {
  return {
    node: { req: { headers: {}, method: "POST", socket: { remoteAddress: "10.0.0.9" } } },
    path: "/api/auth/login/ldap",
  } as any;
}

const ldapLogin = (fields: Partial<Profile> = {}): Profile => ({
  kind: "ldap",
  providerUid: LDAP.uid,
  externalKey: DN,
  email: [FRY],
  firstName: "Philip",
  lastName: "Fry",
  groups: [],
  grantedRoleId: null,
  ...fields,
});

const knownAccount = async (email: string, UserRoleId: number, externalKey = DN) => {
  const user = await db.addUser({ email, UserRoleId });
  await db.Identity.create({ UserId: user.id, kind: "ldap", providerUid: LDAP.uid, externalKey });
  return user;
};
const withLocalPassword = (user: { id: number }) =>
  db.Identity.create({
    UserId: user.id,
    kind: "local",
    secret: hashLocalSecret("Correct-Horse-1!", "pepper"),
  });
const placeholderFor = (user: { id: number; email: string }) =>
  db.Identity.create({
    UserId: user.id,
    kind: "ldap",
    placeholder: true,
    placeholderEmail: user.email,
    pinnedProviderUids: [LDAP.uid],
  });

const EARLIER = "2026-12-01T00:00:00.000Z";
const lastSignedInAt = (lastLogin: string) =>
  db.Identity.update({ lastLogin }, { where: { externalKey: DN } });
const lastLogin = async () =>
  (await db.Identity.findOne({ where: { externalKey: DN }, rejectOnEmpty: true })).lastLogin;
const actions = async () =>
  (await db.auditEntries()).map((entry) => `${entry.action} ${entry.outcome}`);
const roleOf = async (email: string) => (await db.User.findOne({ where: { email } }))?.UserRoleId;
const sessions = () => db.Session.count();
const entryCannotBeWritten = () =>
  vi.spyOn(db.AuditLog, "create").mockRejectedValue(new Error("disk full"));
const streamed = (fields: Record<string, unknown>) =>
  expect(auditLogger.info).toHaveBeenCalledWith(expect.objectContaining(fields));

describe("a first external login that matches nothing", () => {
  test("creates the account with one bound Identity as a system event, with the login entry and the session", async () => {
    const { user } = await provider.signIn({ grantedRoleId: USER });

    const identities = await db.Identity.findAll({ where: { UserId: user.id } });
    expect(identities).toMatchObject([
      { kind: "ldap", providerUid: LDAP.uid, externalKey: DN, placeholder: false },
    ]);
    expect(await db.auditEntries()).toMatchObject([
      {
        action: "user.create",
        outcome: "success",
        actorUserId: null,
        sourceIp: null,
        targetUserId: user.id,
        targetLabel: FRY,
        detail: {
          UserRoleId: USER,
          identity: { id: identities[0]!.id, kind: "ldap", providerUid: LDAP.uid, externalKey: DN },
          appliedBy: "first external login",
        },
      },
      { action: "auth.login", outcome: "success", actorUserId: user.id, actorAuthMethod: "ldap" },
    ]);
    expect(await sessions()).toBe(1);
    expect(setCookie).toHaveBeenCalledTimes(1);
  });

  test.each(["strict", "available"])(
    "under %s is refused, and leaves no account, no Identity and no session, when an entry cannot be written",
    async (policy) => {
      settings.failurePolicy = policy;
      entryCannotBeWritten();

      await expect(provider.signIn()).rejects.toMatchObject({ statusCode: 503 });

      expect(await db.User.count()).toBe(0);
      expect(await db.Identity.count()).toBe(0);
      expect(await sessions()).toBe(0);
      expect(setCookie).not.toHaveBeenCalled();
    },
  );
});

describe("a provider with its create-accounts switch off", () => {
  const switchedOff = { createAccounts: false };

  test("refuses a first login that matches nothing and creates no account", async () => {
    await expect(provider.signIn({}, switchedOff)).rejects.toMatchObject({
      refusal: "accountCreationOff",
      message: "No account exists for this login. Ask an administrator to create one.",
    });

    expect(await db.User.count()).toBe(0);
    expect(await db.Identity.count()).toBe(0);
    expect(await sessions()).toBe(0);
    streamed({ detail: { authMethod: "ldap", reason: "account creation off" } });
  });

  test("still binds an unbound placeholder", async () => {
    const fry = await db.addUser({ email: FRY });
    await placeholderFor(fry);

    const { user } = await provider.signIn({}, switchedOff);

    expect(user.id).toBe(fry.id);
    expect(await actions()).toEqual(["identity.bind success", "auth.login success"]);
  });

  test("still signs in a known login", async () => {
    const fry = await knownAccount(FRY, USER);

    const { user } = await provider.signIn({}, switchedOff);

    expect(user.id).toBe(fry.id);
  });

  test("still asks to connect a login whose address is an existing account's email", async () => {
    await db.addUser({ email: FRY });

    await expect(provider.signIn({}, switchedOff)).rejects.toThrow(
      authProvider.CONNECT_REQUIRED_REFUSAL,
    );

    expect(await db.User.count()).toBe(1);
  });
});

describe("a login whose address the provider reports unverified, with the setting on", () => {
  const unverified = { emailVerified: false };
  const settingOn = { requireVerifiedEmail: true };

  test("signs in when its key is already known", async () => {
    const fry = await knownAccount(FRY, USER);

    const { user } = await provider.signIn(unverified, settingOn);

    expect(user.id).toBe(fry.id);
  });

  test("that matches nobody is refused and creates no account, with the create switch on", async () => {
    await expect(provider.signIn(unverified, settingOn)).rejects.toMatchObject({
      refusal: "addressUnverified",
      message:
        "The sign-in provider has not verified this email address. Verify it with the provider and sign in again.",
    });

    expect(await db.User.count()).toBe(0);
    expect(await db.Identity.count()).toBe(0);
    streamed({ detail: { authMethod: "ldap", reason: "address unverified" } });
  });

  test("whose address is an existing account's email asks to connect", async () => {
    await db.addUser({ email: FRY });

    await expect(provider.signIn(unverified, settingOn)).rejects.toThrow(
      authProvider.CONNECT_REQUIRED_REFUSAL,
    );
  });

  test("never binds a placeholder", async () => {
    const fry = await db.addUser({ email: FRY });
    await placeholderFor(fry);

    await expect(provider.signIn(unverified, settingOn)).rejects.toThrow(
      authProvider.CONNECT_REQUIRED_REFUSAL,
    );

    expect(await db.Identity.count({ where: { externalKey: DN } })).toBe(0);
  });
});

describe("a first external login that binds a placeholder", () => {
  test("writes the bind as a system event on the account, with the login entry and the session", async () => {
    const fry = await db.addUser({ email: FRY });
    const placeholder = await placeholderFor(fry);

    const { user } = await provider.signIn();

    expect(user.id).toBe(fry.id);
    expect(await db.auditEntries()).toMatchObject([
      {
        action: "identity.bind",
        outcome: "success",
        actorUserId: null,
        targetType: "Identity",
        targetId: String(placeholder.id),
        targetUserId: fry.id,
        detail: { kind: "ldap", providerUid: LDAP.uid, externalKey: DN, placeholderEmail: FRY },
      },
      { action: "auth.login", outcome: "success", actorUserId: fry.id },
    ]);
    expect(await sessions()).toBe(1);
  });

  test("under available is refused, and leaves the placeholder unbound, when an entry cannot be written", async () => {
    settings.failurePolicy = "available";
    const fry = await db.addUser({ email: FRY });
    const placeholder = await placeholderFor(fry);
    entryCannotBeWritten();

    await expect(provider.signIn()).rejects.toMatchObject({ statusCode: 503 });

    await placeholder.reload();
    expect(placeholder.externalKey).toBeNull();
    expect(await sessions()).toBe(0);
  });

  test("binds under the lockout guard lock even when the grant cannot lower a role", async () => {
    const fry = await db.addUser({ email: FRY });
    const placeholder = await placeholderFor(fry);
    const lock = vi.mocked(withLockoutGuardLock);
    const realLock = lock.getMockImplementation()!;
    let locked = false;
    lock.mockImplementationOnce(async (change) => {
      locked = true;
      try {
        return await realLock(change);
      } finally {
        locked = false;
      }
    });
    const update = db.Identity.update.bind(db.Identity);
    const bindsUnderLock: boolean[] = [];
    vi.spyOn(db.Identity, "update").mockImplementation((...args: Parameters<typeof update>) => {
      if ("externalKey" in args[0]) bindsUnderLock.push(locked);
      return update(...args);
    });

    await provider.signIn({ grantedRoleId: ADMIN });

    expect(bindsUnderLock).toEqual([true]);
    await placeholder.reload();
    expect(placeholder.externalKey).toBe(DN);
    expect(await sessions()).toBe(1);
  });

  test("is refused, and leaves the placeholder unbound, when its provider was turned off while the login ran", async () => {
    const fry = await db.addUser({ email: FRY });
    const placeholder = await placeholderFor(fry);
    const lock = vi.mocked(withLockoutGuardLock);
    const realLock = lock.getMockImplementation()!;
    lock.mockImplementationOnce((change) => {
      stored.config = authConfig([{ ...LDAP, enable: false }]) as Record<string, unknown>;
      return realLock(change);
    });

    await expect(provider.signIn()).rejects.toMatchObject({
      refusal: "providerDisabled",
      message: expect.stringContaining("sign-in provider is turned off"),
    });

    await placeholder.reload();
    expect(placeholder.externalKey).toBeNull();
    expect(await sessions()).toBe(0);
    expect(await db.auditEntries()).toEqual([]);
    streamed({
      action: "auth.login",
      outcome: "denied",
      detail: { authMethod: "ldap", reason: "provider disabled" },
    });
  });

  test("is refused with a retry message when another login bound it first", async () => {
    const fry = await db.addUser({ email: FRY });
    await placeholderFor(fry);
    vi.spyOn(db.Identity, "update").mockResolvedValueOnce([0] as any);

    await expect(provider.signIn()).rejects.toMatchObject({
      refusal: "bindRace",
      message: authProvider.BIND_RACE_REFUSAL,
    });

    expect(await db.auditEntries()).toEqual([]);
    expect(await sessions()).toBe(0);
    streamed({ action: "auth.login", outcome: "denied", stored: false });
  });
});

describe("a login whose group mappings grant another role", () => {
  test("changes the role as a system event, with the old and new role", async () => {
    const fry = await knownAccount(FRY, USER);

    const { user } = await provider.signIn({ grantedRoleId: ADMIN });

    expect(user.UserRoleId).toBe(ADMIN);
    expect(await roleOf(FRY)).toBe(ADMIN);
    expect(await db.auditEntries()).toMatchObject([
      {
        action: "user.role.change",
        outcome: "success",
        actorUserId: null,
        targetUserId: fry.id,
        detail: {
          from: { UserRoleId: USER },
          to: { UserRoleId: ADMIN },
          appliedBy: "ldap group mappings",
        },
      },
      { action: "auth.login", outcome: "success", actorUserId: fry.id },
    ]);
  });

  test.each(["strict", "available"])(
    "under %s is refused, and saves neither the role nor a session, when an entry cannot be written",
    async (policy) => {
      settings.failurePolicy = policy;
      await knownAccount(FRY, USER);
      entryCannotBeWritten();

      await expect(provider.signIn({ grantedRoleId: ADMIN })).rejects.toMatchObject({
        statusCode: 503,
      });

      expect(await roleOf(FRY)).toBe(USER);
      expect(await sessions()).toBe(0);
      expect(setCookie).not.toHaveBeenCalled();
    },
  );

  test("rolls the role and its entry back when the session cannot be saved", async () => {
    await knownAccount(FRY, USER);
    vi.spyOn(db.Session, "create").mockRejectedValueOnce(new Error("disk full"));

    await expect(provider.signIn({ grantedRoleId: ADMIN })).rejects.toThrow("disk full");

    expect(await roleOf(FRY)).toBe(USER);
    expect(await db.auditEntries()).toEqual([]);
  });

  test("sets the cookie only after the change committed", async () => {
    await knownAccount(FRY, USER);
    const realCommit = Transaction.prototype.commit;
    let committed = false;
    vi.spyOn(Transaction.prototype, "commit").mockImplementation(async function (
      this: Transaction,
    ) {
      await realCommit.call(this);
      committed = true;
    });
    let committedWhenCookieSet: boolean | undefined;
    vi.mocked(setCookie).mockImplementationOnce(() => {
      committedWhenCookieSet = committed;
    });

    await provider.signIn({ grantedRoleId: ADMIN });

    expect(committedWhenCookieSet).toBe(true);
  });

  test("keeps the last Admin's role, leaves a denied entry and a warning, and still signs in", async () => {
    const hermes = await knownAccount(HERMES, ADMIN);

    await provider.signIn({ grantedRoleId: USER });

    expect(await roleOf(HERMES)).toBe(ADMIN);
    expect(await db.auditEntries()).toMatchObject([
      { action: "auth.login", outcome: "success", actorUserId: hermes.id },
      {
        action: "user.role.change",
        outcome: "denied",
        actorUserId: null,
        targetUserId: hermes.id,
        detail: {
          from: { UserRoleId: ADMIN },
          to: { UserRoleId: USER },
          appliedBy: "ldap group mappings",
          reason: "lockout guard",
        },
      },
    ]);
    expect(generalLog.warning).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining(HERMES) }),
    );
    expect(await sessions()).toBe(1);
  });

  test("lowers an Admin when another Admin can still sign in", async () => {
    await withLocalPassword(
      await db.addUser({ email: "professor@planetexpress.com", UserRoleId: ADMIN }),
    );
    await knownAccount(HERMES, ADMIN);

    await provider.signIn({ grantedRoleId: USER });

    expect(await roleOf(HERMES)).toBe(USER);
    expect(await actions()).toEqual(["user.role.change success", "auth.login success"]);
  });

  test("takes the lockout guard lock only when the grant can lower a role", async () => {
    await knownAccount(FRY, LIBRARY_MANAGER);

    await provider.signIn({ grantedRoleId: ADMIN });
    expect(withLockoutGuardLock).not.toHaveBeenCalled();

    await provider.signIn({ grantedRoleId: USER });
    expect(withLockoutGuardLock).toHaveBeenCalledTimes(1);
  });
});

describe("a login whose key resolves and that applies no audited change", () => {
  test("writes only the login entry", async () => {
    await knownAccount(FRY, USER);

    await provider.signIn();

    expect(await actions()).toEqual(["auth.login success"]);
    expect(setCookie).toHaveBeenCalledTimes(1);
  });

  test("under available proceeds, and records the login time, when its entry cannot be written", async () => {
    settings.failurePolicy = "available";
    const fry = await knownAccount(FRY, USER);
    await lastSignedInAt(EARLIER);
    entryCannotBeWritten();

    await provider.signIn();

    expect(await db.Session.count({ where: { UserId: fry.id } })).toBe(1);
    expect(setCookie).toHaveBeenCalledTimes(1);
    expect(await lastLogin()).not.toBe(EARLIER);
  });

  test("under strict is refused, and keeps the previous login time, when its entry cannot be written", async () => {
    await knownAccount(FRY, USER);
    await lastSignedInAt(EARLIER);
    entryCannotBeWritten();

    await expect(provider.signIn()).rejects.toMatchObject({ statusCode: 503 });

    expect(await sessions()).toBe(0);
    expect(await lastLogin()).toBe(EARLIER);
  });

  test("keeps the previous login time when the session cannot be saved", async () => {
    await knownAccount(FRY, USER);
    await lastSignedInAt(EARLIER);
    vi.spyOn(db.Session, "create").mockRejectedValueOnce(new Error("disk full"));

    await expect(provider.signIn()).rejects.toThrow("disk full");

    expect(await lastLogin()).toBe(EARLIER);
    expect(await db.auditEntries()).toEqual([]);
  });

  test("signs in with no email in the profile", async () => {
    const fry = await knownAccount(FRY, USER);

    const { user } = await provider.signIn({ email: [] });

    expect(user.id).toBe(fry.id);
  });
});

describe("a refused external login", () => {
  test("whose address is an existing account's email asks to connect, on the stream only", async () => {
    const fry = await db.addUser({ email: FRY });
    const before = await db.Identity.count();

    await expect(provider.signIn()).rejects.toThrow(authProvider.CONNECT_REQUIRED_REFUSAL);

    expect(await db.Identity.count()).toBe(before);
    expect(await db.auditEntries()).toEqual([]);
    expect(await sessions()).toBe(0);
    streamed({
      action: "auth.login",
      outcome: "denied",
      targetUserId: fry.id,
      targetLabel: FRY,
      detail: { authMethod: "ldap", reason: "login must be connected" },
      stored: false,
    });
  });

  test("whose profile has no email address and whose key is unknown is rejected on the stream only", async () => {
    await expect(provider.signIn({ email: [] })).rejects.toMatchObject({
      refusal: "noEmail",
      message: expect.stringContaining("no email address"),
    });

    expect(await db.User.count()).toBe(0);
    expect(await db.auditEntries()).toEqual([]);
    streamed({
      action: "auth.login",
      outcome: "denied",
      detail: { authMethod: "ldap", reason: "profile has no email address" },
    });
  });

  test("whose address two accounts' placeholders hold is rejected", async () => {
    for (const email of ["a@planetexpress.com", "b@planetexpress.com"]) {
      const holder = await db.addUser({ email });
      await placeholderFor({ id: holder.id, email: FRY });
    }

    await expect(provider.signIn()).rejects.toMatchObject({
      refusal: "addressHeldByTwoUsers",
      message: expect.stringContaining("more than one account"),
    });

    expect(await db.User.count()).toBe(2);
    streamed({ detail: { authMethod: "ldap", reason: "address held by two accounts" } });
  });

  test("through a provider with no identifier is refused before any lookup", async () => {
    const findOne = vi.spyOn(db.Identity, "findOne");

    await expect(provider.signIn({ providerUid: "" })).rejects.toMatchObject({
      refusal: "noProviderUid",
      message: authProvider.NO_PROVIDER_UID_REFUSAL,
    });

    expect(findOne).not.toHaveBeenCalled();
    expect(await db.User.count()).toBe(0);
  });
});

describe("a login whose sign-in is removed while it runs", () => {
  const removeOnceRead = (
    remove: (identityId: number, transaction: Transaction) => Promise<unknown>,
  ) => {
    const findByPk = db.Identity.findByPk.bind(db.Identity);
    return vi
      .spyOn(db.Identity, "findByPk")
      .mockImplementationOnce(async (id: any, options: any) => {
        const read = await findByPk(id, options);
        await remove(id, options.transaction);
        return read;
      });
  };

  test("is refused and opens no session when the sign-in is gone by the time it records the login", async () => {
    await knownAccount(FRY, USER);
    removeOnceRead((id, transaction) => db.Identity.destroy({ where: { id }, transaction }));

    await expect(provider.signIn()).rejects.toMatchObject({
      refusal: "signInRemoved",
      message: "This sign-in was removed from its account while you signed in. Sign in again.",
    });

    expect(await sessions()).toBe(0);
    expect(setCookie).not.toHaveBeenCalled();
    streamed({
      action: "auth.login",
      outcome: "denied",
      detail: expect.objectContaining({ reason: "sign-in removed during login" }),
    });
  });

  test.runIf(ON_POSTGRES)(
    "is refused when a removal from another request commits between its read and its write",
    async () => {
      const { removeIdentity } = await import("../../../server/auth/identityRemoval");
      const fry = await knownAccount(FRY, USER);
      await withLocalPassword(fry);
      const by = { userId: fry.id, asAdmin: false };
      removeOnceRead((identityId) =>
        db.inTransaction((transaction) =>
          removeIdentity(by, { userId: fry.id, identityId }, stored.config, transaction),
        ),
      );

      await expect(provider.signIn()).rejects.toThrow("removed from its account");

      expect(await sessions()).toBe(0);
      expect(await db.Identity.count({ where: { UserId: fry.id, kind: "ldap" } })).toBe(0);
    },
  );
});

describe.each([
  {
    type: "github",
    key: "583231",
    user: { id: 583231, login: "fry", name: "Philip Fry" },
    emails: (primary: { email: string; verified: boolean }[]) =>
      primary.map(({ email, verified }) => ({ email, verified, primary: true })),
  },
  {
    type: "bitbucket",
    key: "{3e1a7c2b-5d0f-4b8e-9a61-2c7f0d4e8b19}",
    user: { uuid: "{3e1a7c2b-5d0f-4b8e-9a61-2c7f0d4e8b19}", display_name: "Philip Fry" },
    emails: (primary: { email: string; verified: boolean }[]) => ({
      values: primary.map(({ email, verified }) => ({
        email,
        is_confirmed: verified,
        is_primary: true,
      })),
    }),
  },
])("a $type login", ({ type, key, user, emails }) => {
  const uid = `uid-${type}`;
  let reported: { email: string; verified: boolean }[] = [];

  beforeEach(() => {
    stored.config = authConfig([LDAP, { kind: "oauth", uid }]) as Record<string, unknown>;
    reported = [{ email: FRY, verified: false }];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const body = url.includes("access_token")
          ? { access_token: "t" }
          : url.endsWith("/emails")
            ? emails(reported)
            : user;
        return Promise.resolve(new Response(JSON.stringify(body)));
      }),
    );
  });

  const signIn = async (requireVerifiedEmail: boolean) => {
    const { OAuthAuthProvider } = await import("../../../server/auth/oauthAuthProvider");
    const oauth = new OAuthAuthProvider({
      id: "1",
      uid,
      label: type,
      providerType: type,
      groupMappings: "",
      requireVerifiedEmail,
      createAccounts: true,
    } as any);
    await oauth.init();
    return oauth.handleCallback({
      ...request(),
      path: "/api/auth/callback?code=c&state=S",
      context: { auth: { state: "S" } },
    });
  };

  test("signs in with no verified primary address when its key is already known", async () => {
    const fry = await db.addUser({ email: FRY, UserRoleId: USER });
    await db.Identity.create({ UserId: fry.id, kind: "oauth", providerUid: uid, externalKey: key });

    const { user } = await signIn(true);

    expect(user.id).toBe(fry.id);
  });

  test.each([true, false])(
    "with no verified primary address and an unknown key is refused and creates nothing, with the setting %s",
    async (requireVerifiedEmail) => {
      await expect(signIn(requireVerifiedEmail)).rejects.toThrow("no email address");

      expect(await db.User.count()).toBe(0);
      expect(await db.Identity.count()).toBe(0);
      expect(await sessions()).toBe(0);
    },
  );

  test("with no verified primary address never connects to the account holding that address", async () => {
    await db.addUser({ email: FRY });

    await expect(signIn(false)).rejects.toThrow("no email address");

    expect(await db.Identity.count()).toBe(0);
  });

  test("with a verified primary address creates the account on a first login", async () => {
    reported = [{ email: FRY, verified: true }];

    const { user } = await signIn(true);

    expect(user.email).toBe(FRY);
    expect(await db.Identity.findAll({ where: { UserId: user.id } })).toMatchObject([
      { kind: "oauth", providerUid: uid, externalKey: key },
    ]);
  });
});
