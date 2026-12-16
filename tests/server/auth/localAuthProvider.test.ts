import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ADMIN,
  USER,
  UTC_ISO,
  authConfig,
  openIdentityDb,
  type IdentityDb,
} from "../helpers/identityDb";

const SECRET_KEY = "unit-test-pepper";
const PASSWORD = "Correct-Horse-1!";
const FRY = "fry@planetexpress.com";
const ON_POSTGRES = Boolean(process.env.IDENTITY_TEST_POSTGRES_URL);

await vi.hoisted(async () => {
  const { createError } = await import("h3");
  Object.assign(globalThis, {
    createError,
    useRuntimeConfig: () => ({ secret_key: "unit-test-pepper" }),
    logger: { info: () => undefined, warning: () => undefined, error: () => undefined },
  });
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
vi.mock("h3", async (original) => ({
  ...(await original<typeof import("h3")>()),
  setCookie: vi.fn(),
}));

const { setCookie } = await import("h3");

let db: IdentityDb;
let provider: { authenticate: (event: any, credentials: any) => Promise<any> };
let setLocalPassword: typeof import("../../../server/auth/localLogin").setLocalPassword;
let auditLogger: typeof import("../../../server/audit/auditLogger").auditLogger;
let LOCAL_LOGIN_REFUSAL: string;

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addAuditAndSessionTables();
  const { UserRole } = db;
  await UserRole.sync();
  for (const name of ["Admin", "User"]) await UserRole.create({ name } as any);
  ({ setLocalPassword } = await import("../../../server/auth/localLogin"));
  ({ auditLogger } = await import("../../../server/audit/auditLogger"));
  const local = await import("../../../server/auth/localAuthProvider");
  LOCAL_LOGIN_REFUSAL = local.LOCAL_LOGIN_REFUSAL;
  provider = new local.LocalAuthProvider({});
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(setCookie).mockClear();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  settings.failurePolicy = "strict";
  stored.config = authConfig([]) as Record<string, unknown>;
  await db.clearAuditAndSessions();
  await db.clear();
});

afterAll(() => db.close());

const request = () =>
  ({
    node: { req: { headers: {}, method: "POST", socket: { remoteAddress: "10.0.0.9" } } },
    path: "/api/auth/login/local",
  }) as any;

const signIn = (email = FRY, password = PASSWORD) =>
  provider.authenticate(request(), { email, password });

const setPassword = (userId: number, password = PASSWORD) =>
  db.inTransaction((transaction) => setLocalPassword(userId, password, SECRET_KEY, transaction));

const resetEndingSessions = (userId: number) =>
  db.inTransaction(async (transaction) => {
    await setLocalPassword(userId, "Reset-By-Admin-2!", SECRET_KEY, transaction);
    await db.Session.destroy({ where: { UserId: userId }, transaction });
  });

const accountWithPassword = async (UserRoleId = USER) => {
  const user = await db.addUser({ email: FRY, UserRoleId });
  await setPassword(user.id);
  return user;
};

const sessions = () => db.Session.count();
const localIdentityOf = (userId: number) =>
  db.Identity.findOne({ where: { UserId: userId, kind: "local" }, rejectOnEmpty: true });
const entryCannotBeWritten = () =>
  vi.spyOn(db.AuditLog, "create").mockRejectedValue(new Error("disk full"));
const refusedWith = (reason: string, userId?: number) =>
  expect(auditLogger.info).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "auth.login",
      outcome: "denied",
      ...(userId && { targetUserId: userId }),
      detail: { authMethod: "local", reason },
      stored: false,
    }),
  );

describe("a password login", () => {
  test("signs in through the local Identity, records the login time and writes the login entry", async () => {
    const fry = await accountWithPassword();

    const result = await signIn();

    expect(result.userId).toBe(fry.id);
    expect((await localIdentityOf(fry.id)).lastLogin).toMatch(UTC_ISO);
    expect((await db.auditEntries()).map((entry) => entry.action)).toEqual(["auth.login"]);
    expect(await sessions()).toBe(1);
    expect(setCookie).toHaveBeenCalledTimes(1);
  });

  test("under strict is refused, and saves neither the session nor the login time, when its entry cannot be written", async () => {
    const fry = await accountWithPassword();
    entryCannotBeWritten();

    await expect(signIn()).rejects.toMatchObject({ statusCode: 503 });

    expect(await sessions()).toBe(0);
    expect((await localIdentityOf(fry.id)).lastLogin).toBeNull();
    expect(setCookie).not.toHaveBeenCalled();
  });

  test("under available proceeds when its entry cannot be written", async () => {
    settings.failurePolicy = "available";
    await accountWithPassword();
    entryCannotBeWritten();

    await signIn();

    expect(await sessions()).toBe(1);
  });

  test("under available writes its entry once the session is saved", async () => {
    settings.failurePolicy = "available";
    await accountWithPassword();

    await signIn();

    expect(await sessions()).toBe(1);
    expect(await db.auditEntries()).toMatchObject([{ action: "auth.login", outcome: "success" }]);
  });

  test.runIf(ON_POSTGRES).each(["strict", "available"])(
    "under %s leaves no session when a reset that ends sessions runs between the check and the session",
    async (policy) => {
      settings.failurePolicy = policy;
      const fry = await accountWithPassword();
      const { Session } = db;
      const create = Session.create.bind(Session);
      let reset: Promise<unknown> = Promise.resolve();
      vi.spyOn(Session, "create").mockImplementationOnce(async (...args: any[]) => {
        reset = resetEndingSessions(fry.id);
        await new Promise((resolve) => setTimeout(resolve, 200));
        return create(...args);
      });

      await expect(signIn()).resolves.toMatchObject({ userId: fry.id });
      await reset;

      expect(await sessions()).toBe(0);
    },
  );

  test.runIf(ON_POSTGRES)(
    "under strict holds a concurrent password reset until its session is saved",
    async () => {
      const fry = await accountWithPassword();
      const order: string[] = [];
      const { UserRole } = db;
      const findRole = UserRole.findByPk.bind(UserRole);
      let reset: Promise<unknown> = Promise.resolve();
      vi.spyOn(UserRole, "findByPk").mockImplementationOnce(async (...args: any[]) => {
        reset = setPassword(fry.id, "Reset-By-Admin-2!").then(() => order.push("reset"));
        await new Promise((resolve) => setTimeout(resolve, 200));
        return findRole(...args);
      });

      await signIn().then(() => order.push("login"));
      await reset;

      expect(order).toEqual(["login", "reset"]);
    },
  );
});

describe("a refused password login", () => {
  test.each([
    ["an unknown email", "unknown account", () => Promise.resolve(FRY), false],
    ["a wrong password", "wrong password", async () => (await accountWithPassword()).email, true],
    [
      "an account with no local Identity",
      "no password",
      async () => (await db.addUser({ email: FRY })).email,
      true,
    ],
  ])("with %s answers with the one 401 text", async (_case, reason, arrange, known) => {
    const email = await arrange();
    const password = reason === "wrong password" ? "Wrong-Horse-1!" : PASSWORD;

    await expect(signIn(email, password)).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: LOCAL_LOGIN_REFUSAL,
    });

    expect(await sessions()).toBe(0);
    expect(await db.auditEntries()).toEqual([]);
    const user = await db.User.findOne({ where: { email: FRY } });
    refusedWith(reason, known ? user?.id : undefined);
  });

  test("while Local sign-in is off and a provider is enabled answers with the one 401 text", async () => {
    stored.config = authConfig([{ kind: "oidc", uid: "uid-oidc" }], false) as Record<
      string,
      unknown
    >;
    const fry = await accountWithPassword();

    await expect(signIn()).rejects.toMatchObject({ statusMessage: LOCAL_LOGIN_REFUSAL });

    refusedWith("local sign-in off", fry.id);
  });

  test("while Local sign-in is off and no provider is enabled signs in, as the fallback", async () => {
    stored.config = authConfig([], false) as Record<string, unknown>;
    await accountWithPassword(ADMIN);

    await signIn();

    expect(await sessions()).toBe(1);
  });

  test("of an account with no role answers with the one 401 text and keeps no login time", async () => {
    const fry = await accountWithPassword(99);

    await expect(signIn()).rejects.toMatchObject({ statusMessage: LOCAL_LOGIN_REFUSAL });

    expect((await localIdentityOf(fry.id)).lastLogin).toBeNull();
    refusedWith("account has no role", fry.id);
  });
});
