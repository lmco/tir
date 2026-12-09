import { rmSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { DataTypes, Transaction, type Sequelize } from "sequelize";
import { up as createAuditLog } from "../../../db/migrations/2026.12.02T00.00.00.AuditLog.js";
import { AuthProvider } from "../../../server/auth/authProvider";
import { auditLogger } from "../../../server/audit/auditLogger";
import { AuditLog } from "../../../db/models/auditLog";
import { Session } from "../../../db/models/session";
import { User } from "../../../db/models/user";

const db = await vi.hoisted(async () => {
  const { Sequelize } = await import("sequelize");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "tir-login-audit-"));
  const oneConnectionLikeTheAppSqlitePool = { max: 1, min: 0, acquire: 2000, idle: 0 };
  const sequelize = new Sequelize({
    dialect: "sqlite",
    storage: join(dir, "login.sqlite"),
    logging: false,
    pool: oneConnectionLikeTheAppSqlitePool,
  });
  const stampLikeTheAppHooks = (row: any) => {
    row.lastUpdate ??= "2026-12-08T00:00:00.000Z";
    row.creationDate ??= "2026-12-08T00:00:00.000Z";
  };
  sequelize.addHook("beforeValidate", stampLikeTheAppHooks);
  (globalThis as any).sequelize = sequelize;
  (globalThis as any).logger = { info: () => undefined, warning: () => undefined };
  return { dir, sequelize: sequelize as Sequelize };
});

const settings = vi.hoisted(() => ({
  failurePolicy: "strict",
  trustedProxyDepth: 0,
  problems: [],
}));

vi.mock("~/db/models", async () => ({
  AuditLog: (await import("../../../db/models/auditLog")).AuditLog,
  Session: (await import("../../../db/models/session")).Session,
  User: (await import("../../../db/models/user")).User,
  UserRole: {},
}));
vi.mock("../../../server/audit/settings", () => ({ auditSettings: () => settings }));
vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: () => Promise.resolve({}),
  availableMethods: () => ({ local: true, ldap: true, oidc: true, oauth: true }),
}));
vi.mock("h3", async (original) => ({
  ...(await original<typeof import("h3")>()),
  setCookie: vi.fn(),
}));

const { setCookie } = await import("h3");

const ADMIN = 1;
const USER = 2;
const LIBRARY_MANAGER = 3;

class TestProvider extends AuthProvider {
  init = () => Promise.resolve();
  authenticate = () => Promise.resolve(null);
  signIn(email: string, mappedRoleId: number | null) {
    return this.finalizeLogin(
      request(),
      { email, firstName: "Philip", lastName: "Fry" },
      "ldap",
      mappedRoleId,
    );
  }
}

function request() {
  return {
    node: { req: { headers: {}, method: "POST", socket: { remoteAddress: "10.0.0.9" } } },
    path: "/api/auth/login/ldap",
  } as any;
}

const provider = new TestProvider();
const account = (email: string, UserRoleId: number, extra: Record<string, unknown> = {}) =>
  User.create({
    email,
    firstName: "A",
    lastName: "B",
    UserRoleId,
    creationMethod: "ldap",
    ...extra,
  } as any);
const entries = async () =>
  (await AuditLog.findAll({ order: [["id", "ASC"]] })).map((entry) => entry.get({ plain: true }));
const roleOf = async (email: string) => (await User.findOne({ where: { email } }))?.UserRoleId;
const entryCannotBeWritten = () =>
  vi.spyOn(AuditLog, "create").mockRejectedValue(new Error("disk full"));

beforeAll(async () => {
  const UserRole = db.sequelize.define("UserRole", { name: DataTypes.TEXT }, { timestamps: false });
  User.belongsTo(UserRole);
  Session.belongsTo(User);
  await createAuditLog({ context: db.sequelize });
  await db.sequelize.sync();
  await UserRole.bulkCreate([{ name: "Admin" }, { name: "User" }, { name: "Library Manager" }]);
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(setCookie).mockClear();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  settings.failurePolicy = "strict";
  await db.sequelize.query(`DELETE FROM "AuditLogs"`);
  await Session.destroy({ where: {} });
  await User.destroy({ where: {} });
});

afterAll(async () => {
  await db.sequelize.close();
  rmSync(db.dir, { recursive: true, force: true });
});

describe("a first external login", () => {
  test("creates the account as a system event, with the login entry and the session", async () => {
    const { user } = await provider.signIn("fry@planetexpress.com", USER);

    expect(await entries()).toMatchObject([
      {
        action: "user.create",
        outcome: "success",
        actorUserId: null,
        sourceIp: null,
        targetUserId: user.id,
        targetLabel: "fry@planetexpress.com",
        detail: { UserRoleId: USER, creationMethod: "ldap", appliedBy: "first external login" },
      },
      { action: "auth.login", outcome: "success", actorUserId: user.id, actorAuthMethod: "ldap" },
    ]);
    expect(await Session.count({ where: { UserId: user.id } })).toBe(1);
    expect(setCookie).toHaveBeenCalledTimes(1);
  });

  test.each(["strict", "available"])(
    "under %s is refused, and leaves no account and no session, when an entry cannot be written",
    async (policy) => {
      settings.failurePolicy = policy;
      entryCannotBeWritten();

      await expect(provider.signIn("fry@planetexpress.com", USER)).rejects.toMatchObject({
        statusCode: 503,
      });

      expect(await User.count()).toBe(0);
      expect(await Session.count()).toBe(0);
      expect(setCookie).not.toHaveBeenCalled();
    },
  );
});

describe("a login whose group mappings grant another role", () => {
  test("changes the role as a system event, with the old and new role", async () => {
    const fry = await account("fry@planetexpress.com", USER);

    const { user } = await provider.signIn("fry@planetexpress.com", ADMIN);

    expect(user.UserRoleId).toBe(ADMIN);
    expect(await roleOf("fry@planetexpress.com")).toBe(ADMIN);
    expect(await entries()).toMatchObject([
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
      await account("fry@planetexpress.com", USER);
      entryCannotBeWritten();

      await expect(provider.signIn("fry@planetexpress.com", ADMIN)).rejects.toMatchObject({
        statusCode: 503,
      });

      expect(await roleOf("fry@planetexpress.com")).toBe(USER);
      expect(await Session.count()).toBe(0);
      expect(setCookie).not.toHaveBeenCalled();
    },
  );

  test("rolls the role and its entry back when the session cannot be saved", async () => {
    await account("fry@planetexpress.com", USER);
    vi.spyOn(Session, "create").mockRejectedValueOnce(new Error("disk full"));

    await expect(provider.signIn("fry@planetexpress.com", ADMIN)).rejects.toThrow("disk full");

    expect(await roleOf("fry@planetexpress.com")).toBe(USER);
    expect(await entries()).toEqual([]);
  });

  test("keeps the last Admin's role, leaves a denied entry and still signs in", async () => {
    const hermes = await account("hermes@planetexpress.com", ADMIN);

    await provider.signIn("hermes@planetexpress.com", USER);

    expect(await roleOf("hermes@planetexpress.com")).toBe(ADMIN);
    expect(await entries()).toMatchObject([
      {
        action: "user.role.change",
        outcome: "denied",
        actorUserId: null,
        targetUserId: hermes.id,
        detail: { from: { UserRoleId: ADMIN }, to: { UserRoleId: USER }, reason: "lockout guard" },
      },
      { action: "auth.login", outcome: "success", actorUserId: hermes.id },
    ]);
  });

  test("keeps the role of an account that became the last Admin after the login read it", async () => {
    const readBeforeThePromotion = await account("hermes@planetexpress.com", LIBRARY_MANAGER);
    await User.update({ UserRoleId: ADMIN }, { where: { id: readBeforeThePromotion.id } });
    vi.spyOn(User, "findOne").mockResolvedValueOnce(readBeforeThePromotion);

    await provider.signIn("hermes@planetexpress.com", USER);

    expect(await roleOf("hermes@planetexpress.com")).toBe(ADMIN);
    expect((await entries()).map((entry) => `${entry.action} ${entry.outcome}`)).toEqual([
      "user.role.change denied",
      "auth.login success",
    ]);
  });

  test("follows the failure policy when the account got the mapped role after the login read it", async () => {
    settings.failurePolicy = "available";
    const readBeforeTheChange = await account("fry@planetexpress.com", USER);
    await User.update({ UserRoleId: ADMIN }, { where: { id: readBeforeTheChange.id } });
    vi.spyOn(User, "findOne").mockResolvedValueOnce(readBeforeTheChange);
    entryCannotBeWritten();

    await provider.signIn("fry@planetexpress.com", ADMIN);

    expect(await Session.count({ where: { UserId: readBeforeTheChange.id } })).toBe(1);
  });

  test("lowers an Admin when another Admin can still sign in", async () => {
    await account("professor@planetexpress.com", ADMIN);
    await account("hermes@planetexpress.com", ADMIN);

    await provider.signIn("hermes@planetexpress.com", USER);

    expect(await roleOf("hermes@planetexpress.com")).toBe(USER);
    expect((await entries()).map((entry) => `${entry.action} ${entry.outcome}`)).toEqual([
      "user.role.change success",
      "auth.login success",
    ]);
  });
});

describe("a login that applies no audited change", () => {
  test("under available proceeds when its entry cannot be written", async () => {
    settings.failurePolicy = "available";
    const fry = await account("fry@planetexpress.com", USER);
    entryCannotBeWritten();

    await provider.signIn("fry@planetexpress.com", USER);

    expect(await Session.count({ where: { UserId: fry.id } })).toBe(1);
    expect(setCookie).toHaveBeenCalledTimes(1);
  });

  test("under strict is refused when its entry cannot be written", async () => {
    await account("fry@planetexpress.com", USER);
    entryCannotBeWritten();

    await expect(provider.signIn("fry@planetexpress.com", USER)).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(await Session.count()).toBe(0);
  });

  test("writes only the login entry", async () => {
    await account("fry@planetexpress.com", USER);

    await provider.signIn("fry@planetexpress.com", null);

    expect((await entries()).map((entry) => entry.action)).toEqual(["auth.login"]);
  });
});

describe("a login that only removes the local password", () => {
  const LOCAL_PASSWORD = { password: "hash", salt: "salt" };
  const passwordOf = async (email: string) => (await User.findOne({ where: { email } }))?.password;

  test("removes it with the login entry and the session, and sets the cookie after the commit", async () => {
    const fry = await account("fry@planetexpress.com", USER, LOCAL_PASSWORD);
    const realCommit = Transaction.prototype.commit;
    let committed = false;
    const commit = vi.spyOn(Transaction.prototype, "commit").mockImplementationOnce(async function (
      this: Transaction,
    ) {
      await realCommit.call(this);
      committed = true;
    });
    let committedWhenCookieSet: boolean | undefined;
    vi.mocked(setCookie).mockImplementationOnce(() => {
      committedWhenCookieSet = committed;
    });

    const { user } = await provider.signIn("fry@planetexpress.com", USER);

    expect(user.password).toBeNull();
    expect(await passwordOf("fry@planetexpress.com")).toBeNull();
    expect((await entries()).map((entry) => entry.action)).toEqual(["auth.login"]);
    expect(await Session.count({ where: { UserId: fry.id } })).toBe(1);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(setCookie).toHaveBeenCalledTimes(1);
    expect(committedWhenCookieSet).toBe(true);
  });

  test.each(["strict", "available"])(
    "under %s is refused, and keeps the password and saves no session, when its entry cannot be written",
    async (policy) => {
      settings.failurePolicy = policy;
      await account("fry@planetexpress.com", USER, LOCAL_PASSWORD);
      const rollback = vi.spyOn(Transaction.prototype, "rollback");
      entryCannotBeWritten();

      await expect(provider.signIn("fry@planetexpress.com", USER)).rejects.toMatchObject({
        statusCode: 503,
      });

      expect(await passwordOf("fry@planetexpress.com")).toBe("hash");
      expect(rollback).toHaveBeenCalledTimes(1);
      expect(await Session.count()).toBe(0);
      expect(setCookie).not.toHaveBeenCalled();
    },
  );

  test("keeps the last Admin's role and still removes the password with the session", async () => {
    await account("hermes@planetexpress.com", ADMIN, LOCAL_PASSWORD);

    await provider.signIn("hermes@planetexpress.com", USER);

    expect(await roleOf("hermes@planetexpress.com")).toBe(ADMIN);
    expect(await passwordOf("hermes@planetexpress.com")).toBeNull();
    expect((await entries()).map((entry) => `${entry.action} ${entry.outcome}`)).toEqual([
      "user.role.change denied",
      "auth.login success",
    ]);
  });

  test("refuses a login to an account moved to another method after the login read it, and keeps its password", async () => {
    const readBeforeTheMove = await account("fry@planetexpress.com", USER, LOCAL_PASSWORD);
    await User.update({ creationMethod: "local", password: "new-hash", salt: "new-salt" } as any, {
      where: { id: readBeforeTheMove.id },
    });
    vi.spyOn(User, "findOne").mockResolvedValueOnce(readBeforeTheMove);

    await expect(provider.signIn("fry@planetexpress.com", USER)).rejects.toThrow("signs in with");

    expect(await passwordOf("fry@planetexpress.com")).toBe("new-hash");
    expect(await Session.count()).toBe(0);
    expect(setCookie).not.toHaveBeenCalled();
    expect(await entries()).toEqual([]);
    expect(auditLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.login",
        outcome: "denied",
        detail: { authMethod: "ldap", reason: "sign-in method mismatch" },
      }),
    );
  });

  const readBeforeAnotherLoginRemovedThePassword = async () => {
    const readWithThePassword = await account("fry@planetexpress.com", USER, LOCAL_PASSWORD);
    await User.update({ password: null, salt: null } as any, {
      where: { id: readWithThePassword.id },
    });
    vi.spyOn(User, "findOne").mockResolvedValueOnce(readWithThePassword);
    return readWithThePassword;
  };

  test("follows the failure policy when another login removed the password after this one read it", async () => {
    settings.failurePolicy = "available";
    const fry = await readBeforeAnotherLoginRemovedThePassword();
    entryCannotBeWritten();

    const { user } = await provider.signIn("fry@planetexpress.com", USER);

    expect(user.password).toBeNull();
    expect(await Session.count({ where: { UserId: fry.id } })).toBe(1);
    expect(setCookie).toHaveBeenCalledTimes(1);
  });

  test("under strict is refused when another login removed the password after this one read it", async () => {
    await readBeforeAnotherLoginRemovedThePassword();
    entryCannotBeWritten();

    await expect(provider.signIn("fry@planetexpress.com", USER)).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(await Session.count()).toBe(0);
    expect(setCookie).not.toHaveBeenCalled();
  });

  test("says the account no longer exists when it was deleted after another login removed its password", async () => {
    const fry = await readBeforeAnotherLoginRemovedThePassword();
    const commit = Transaction.prototype.commit;
    vi.spyOn(Transaction.prototype, "commit").mockImplementationOnce(async function (
      this: Transaction,
    ) {
      await commit.call(this);
      await User.destroy({ where: { id: fry.id } });
    });

    await expect(provider.signIn("fry@planetexpress.com", USER)).rejects.toThrow(
      "This account no longer exists.",
    );

    expect(await Session.count()).toBe(0);
    expect(setCookie).not.toHaveBeenCalled();
  });
});

test("a login whose profile has no email address is refused on the stream only", async () => {
  await expect(provider.signIn("", USER)).rejects.toThrow("no email address");

  expect(await entries()).toEqual([]);
  expect(auditLogger.info).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "auth.login",
      outcome: "denied",
      detail: { authMethod: "ldap", reason: "profile has no email address" },
    }),
  );
});

test("a login through another method than the account's is refused on the stream only", async () => {
  await account("fry@planetexpress.com", USER, { creationMethod: "oidc" });

  await expect(provider.signIn("fry@planetexpress.com", USER)).rejects.toThrow("signs in with");

  expect(await entries()).toEqual([]);
  expect(auditLogger.info).toHaveBeenCalledWith(
    expect.objectContaining({ action: "auth.login", outcome: "denied", stored: false }),
  );
});
