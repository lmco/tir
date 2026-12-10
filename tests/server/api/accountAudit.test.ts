import { rmSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createError } from "h3";
import { Op, type Sequelize } from "sequelize";
import { up as createAuditLog } from "../../../db/migrations/2026.12.02T00.00.00.AuditLog.js";
import { setAuditActor } from "../../../server/audit/audit";
import { auditLogger } from "../../../server/audit/auditLogger";
import { AuditLog } from "../../../db/models/auditLog";
import { Session } from "../../../db/models/session";
import { Token } from "../../../db/models/token";
import { User } from "../../../db/models/user";

const db = await vi.hoisted(async () => {
  const { Sequelize, DataTypes } = await import("sequelize");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "tir-account-audit-"));
  const oneConnectionLikeTheAppSqlitePool = { max: 1, min: 0, acquire: 2000, idle: 0 };
  const sequelize = new Sequelize({
    dialect: "sqlite",
    storage: join(dir, "accounts.sqlite"),
    logging: false,
    pool: oneConnectionLikeTheAppSqlitePool,
  });
  const stampLikeTheAppHooks = (row: any) => {
    row.lastUpdate ??= "2026-12-08T00:00:00.000Z";
    row.creationDate ??= "2026-12-08T00:00:00.000Z";
  };
  sequelize.addHook("beforeValidate", stampLikeTheAppHooks);
  const Timezone = sequelize.define("Timezone", { name: DataTypes.TEXT }, { timestamps: false });
  const UserRole = sequelize.define("UserRole", { name: DataTypes.TEXT }, { timestamps: false });
  const logger = { info: vi.fn(), notice: vi.fn(), error: vi.fn() };
  Object.assign(globalThis, {
    sequelize,
    logger,
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    useRuntimeConfig: () => ({ secret_key: "test-secret" }),
    getPasswordViolations: () => Promise.resolve([]),
    generateSalt: () => "salt-value",
    hashPassword: (password: string) => `hash-of-${password}`,
  });
  return { dir, sequelize: sequelize as Sequelize, Timezone, UserRole, logger };
});

vi.mock("~/db/models", async () => ({
  AuditLog: (await import("../../../db/models/auditLog")).AuditLog,
  Session: (await import("../../../db/models/session")).Session,
  Token: (await import("../../../db/models/token")).Token,
  User: (await import("../../../db/models/user")).User,
  Timezone: db.Timezone,
  UserRole: db.UserRole,
}));
vi.mock("../../../server/audit/settings", () => ({
  auditSettings: () => ({ failurePolicy: "strict", trustedProxyDepth: 0, problems: [] }),
}));
vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: () => Promise.resolve({}),
  availableMethods: () => ({ local: true, ldap: true, oidc: false, oauth: false }),
}));
vi.mock("~/server/utils/hash", () => ({
  generateSalt: () => "salt-value",
  hashPassword: (password: string) => `hash-of-${password}`,
}));
vi.mock("~/server/utils/password", () => ({ getPasswordViolations: () => Promise.resolve([]) }));

const createUser = (await import("../../../server/api/users/create.post")).default as any;
const deleteUser = (await import("../../../server/api/users/delete.post")).default as any;
const editUser = (await import("../../../server/api/users/edit.put")).default as any;
const setPassword = (await import("../../../server/api/auth/setPW.post")).default as any;

const ADMIN = 1;
const USER = 2;
const NEW_PASSWORD = "Correct-Horse-Battery-9!";

let admin: User;
let leela: User;

function requestBy(actor: User, body: Record<string, unknown>) {
  const event = {
    node: { req: { headers: {}, method: "POST", socket: { remoteAddress: "10.0.0.9" } } },
    path: "/api/users",
    body,
  } as any;
  vi.stubGlobal("requireSessionUser", () => {
    setAuditActor(event, actor, { id: "a".repeat(64), authMethod: "local" });
    return Promise.resolve({ UserRoleId: actor.UserRoleId, user: actor, credential: "session" });
  });
  return event;
}

const account = (email: string, UserRoleId: number, extra: Record<string, unknown> = {}) =>
  User.create({ email, firstName: "A", lastName: "B", UserRoleId, ...extra } as any);
const entries = async () =>
  (await AuditLog.findAll({ order: [["id", "ASC"]] })).map((entry) => entry.get({ plain: true }));
const named = async () => (await entries()).map((entry) => `${entry.action} ${entry.outcome}`);
const entryCannotBeWritten = () =>
  vi.spyOn(AuditLog, "create").mockRejectedValue(new Error("disk full"));
const generalLogLines = () =>
  [...db.logger.info.mock.calls, ...db.logger.notice.mock.calls].map(
    ([line]) => line.message ?? line,
  );
const afterTheRouteReadsTheAccount = (change: () => Promise<unknown>) => {
  const findByPk = User.findByPk.bind(User) as (...args: unknown[]) => Promise<User | null>;
  vi.spyOn(User, "findByPk").mockImplementationOnce(async (...args: unknown[]) => {
    const readBeforeTheChange = await findByPk(...args);
    await change();
    return readBeforeTheChange;
  });
};

beforeAll(async () => {
  User.belongsTo(db.UserRole);
  User.belongsTo(db.Timezone);
  Session.belongsTo(User);
  Token.belongsTo(User);
  await createAuditLog({ context: db.sequelize });
  await db.sequelize.sync();
  await db.UserRole.bulkCreate([{ name: "Admin" }, { name: "User" }]);
  await db.Timezone.create({ name: "Etc/UTC" });
  vi.stubGlobal("createError", createError);
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  Object.values(db.logger).forEach((line) => line.mockClear());
  await db.sequelize.query(`DELETE FROM "AuditLogs"`);
  await Session.destroy({ where: {} });
  await User.destroy({ where: {} });
  admin = await account("admin@example.com", ADMIN, { password: "stored-hash", salt: "s" });
  leela = await account("leela@example.com", USER, { password: "stored-hash", salt: "s" });
});

afterAll(async () => {
  await db.sequelize.close();
  rmSync(db.dir, { recursive: true, force: true });
});

describe("creating an account", () => {
  const newAccount = {
    email: "fry@example.com",
    firstName: "P",
    lastName: "F",
    UserRoleId: USER,
    password: NEW_PASSWORD,
  };

  test("writes user.create with the Admin as the actor and no general log line", async () => {
    await createUser(requestBy(admin, newAccount));

    const fry = await User.findOne({ where: { email: "fry@example.com" } });
    expect(await entries()).toMatchObject([
      {
        action: "user.create",
        outcome: "success",
        actorUserId: admin.id,
        actorLabel: "admin@example.com",
        targetUserId: fry!.id,
        targetLabel: "fry@example.com",
        detail: { UserRoleId: USER, creationMethod: "local" },
      },
    ]);
    expect(generalLogLines()).toEqual([]);
  });

  test("is refused, and saves no account, when its entry cannot be written", async () => {
    entryCannotBeWritten();

    await expect(createUser(requestBy(admin, newAccount))).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(await User.count({ where: { email: "fry@example.com" } })).toBe(0);
  });
});

describe("deleting an account", () => {
  test("writes user.delete, which still names the account, and ends its sessions", async () => {
    await Session.create({
      id: "s1",
      UserId: leela.id,
      expiresAt: "x",
      authMethod: "local",
    } as any);

    await deleteUser(requestBy(admin, { id: leela.id }));

    expect(await User.findByPk(leela.id)).toBeNull();
    expect(await Session.count()).toBe(0);
    expect(await entries()).toMatchObject([
      {
        action: "user.delete",
        outcome: "success",
        actorUserId: admin.id,
        targetUserId: leela.id,
        targetLabel: "leela@example.com",
        detail: { UserRoleId: USER, creationMethod: "local" },
      },
    ]);
    expect(generalLogLines()).toEqual([]);
  });

  test("is refused, and keeps the account and its sessions, when its entry cannot be written", async () => {
    await Session.create({
      id: "s1",
      UserId: leela.id,
      expiresAt: "x",
      authMethod: "local",
    } as any);
    entryCannotBeWritten();

    await expect(deleteUser(requestBy(admin, { id: leela.id }))).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(await User.findByPk(leela.id)).not.toBeNull();
    expect(await Session.count()).toBe(1);
  });

  test("of the last Admin is refused by the lockout guard and leaves a denied entry", async () => {
    await expect(deleteUser(requestBy(admin, { id: admin.id }))).rejects.toMatchObject({
      statusCode: 400,
    });

    expect(await User.findByPk(admin.id)).not.toBeNull();
    expect(await entries()).toMatchObject([
      {
        action: "user.delete",
        outcome: "denied",
        actorUserId: admin.id,
        targetUserId: admin.id,
        detail: { reason: "lockout guard" },
      },
    ]);
  });

  test("of an unknown account is a 404 with no entry", async () => {
    await expect(deleteUser(requestBy(admin, { id: 9999 }))).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(await entries()).toEqual([]);
  });

  test("records the role the account had when it was deleted", async () => {
    afterTheRouteReadsTheAccount(() =>
      User.update({ UserRoleId: ADMIN }, { where: { id: leela.id } }),
    );

    await deleteUser(requestBy(admin, { id: leela.id }));

    expect(await entries()).toMatchObject([
      { action: "user.delete", outcome: "success", detail: { UserRoleId: ADMIN } },
    ]);
  });

  test("of an account another request already deleted is a 404 with no second entry", async () => {
    afterTheRouteReadsTheAccount(() => User.destroy({ where: { id: leela.id } }));

    await expect(deleteUser(requestBy(admin, { id: leela.id }))).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(await entries()).toEqual([]);
  });
});

describe("editing an account", () => {
  test("writes user.email.change with the old and new address", async () => {
    await editUser(requestBy(leela, { id: leela.id, email: "turanga@example.com" }));

    expect(await entries()).toMatchObject([
      {
        action: "user.email.change",
        outcome: "success",
        actorUserId: leela.id,
        targetUserId: leela.id,
        targetLabel: "leela@example.com",
        detail: { from: { email: "leela@example.com" }, to: { email: "turanga@example.com" } },
      },
    ]);
    expect(generalLogLines()).toEqual([]);
  });

  test("is refused, and keeps the old address, when the entry cannot be written", async () => {
    entryCannotBeWritten();

    await expect(
      editUser(requestBy(leela, { id: leela.id, email: "turanga@example.com" })),
    ).rejects.toMatchObject({ statusCode: 503 });

    expect((await User.findByPk(leela.id))!.email).toBe("leela@example.com");
  });

  test("writes one entry for each of an email and a role changed in one save", async () => {
    await editUser(
      requestBy(admin, { id: leela.id, email: "turanga@example.com", UserRoleId: ADMIN }),
    );

    expect(await named()).toEqual(["user.email.change success", "user.role.change success"]);
  });

  test("keeps the general log line for what has no audit entry", async () => {
    await editUser(
      requestBy(leela, { id: leela.id, firstName: "Turanga", email: "turanga@example.com" }),
    );

    expect(generalLogLines()).toEqual(["Edited User leela@example.com: firstName"]);
  });

  test("that lowers the last Admin is refused by the lockout guard and leaves a denied entry", async () => {
    await expect(
      editUser(requestBy(admin, { id: admin.id, UserRoleId: USER })),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect((await User.findByPk(admin.id))!.UserRoleId).toBe(ADMIN);
    expect(await entries()).toMatchObject([
      {
        action: "user.role.change",
        outcome: "denied",
        actorUserId: admin.id,
        targetUserId: admin.id,
        detail: {
          reason: "lockout guard",
          from: { UserRoleId: ADMIN, signInMethod: "local" },
          to: { UserRoleId: USER, signInMethod: "local" },
        },
      },
    ]);
  });

  test("that moves the last Admin to a method with no provider leaves a denied entry", async () => {
    await admin.update({ password: null, creationMethod: "ldap" } as any);

    await expect(
      editUser(requestBy(admin, { id: admin.id, signInMethod: "oidc" })),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await named()).toEqual(["user.signInMethod.change denied"]);
  });

  test("writes no email entry for a name-only edit when the address changed after it was read", async () => {
    afterTheRouteReadsTheAccount(() =>
      User.update({ email: "turanga@example.com" }, { where: { id: leela.id } }),
    );

    await editUser(requestBy(leela, { id: leela.id, firstName: "Turanga" }));

    expect(await entries()).toEqual([]);
    expect(await User.findByPk(leela.id)).toMatchObject({
      email: "turanga@example.com",
      firstName: "Turanga",
    });
  });

  test("names the method the guard read in a denied entry", async () => {
    await admin.update({ password: null, salt: null, creationMethod: "ldap" } as any);
    afterTheRouteReadsTheAccount(() =>
      User.update({ creationMethod: "local", password: "stored-hash", salt: "s" } as any, {
        where: { id: admin.id },
      }),
    );

    await expect(
      editUser(requestBy(admin, { id: admin.id, UserRoleId: USER })),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await entries()).toMatchObject([
      {
        action: "user.role.change",
        outcome: "denied",
        detail: {
          from: { UserRoleId: ADMIN, signInMethod: "local" },
          to: { UserRoleId: USER, signInMethod: "local" },
        },
      },
    ]);
  });
});

describe("setting a password", () => {
  test("by the owner writes user.password.set with the owner as actor and target", async () => {
    await setPassword(requestBy(leela, { email: "leela@example.com", password: NEW_PASSWORD }));

    expect(await entries()).toMatchObject([
      {
        action: "user.password.set",
        outcome: "success",
        actorUserId: leela.id,
        targetUserId: leela.id,
      },
    ]);
    expect(generalLogLines()).toEqual([]);
  });

  test("by an Admin names the Admin as actor and the account as target", async () => {
    await setPassword(requestBy(admin, { email: "leela@example.com", password: NEW_PASSWORD }));

    expect(await entries()).toMatchObject([
      { action: "user.password.set", actorUserId: admin.id, targetUserId: leela.id },
    ]);
  });

  test("never puts the password, its hash or the salt in the entry or its log line", async () => {
    await setPassword(requestBy(admin, { email: "leela@example.com", password: NEW_PASSWORD }));

    const written = JSON.stringify([await entries(), vi.mocked(auditLogger.info).mock.calls]);
    expect((await User.findByPk(leela.id))!.password).toBe(`hash-of-${NEW_PASSWORD}`);
    expect(written).not.toContain(NEW_PASSWORD);
    expect(written).not.toContain("salt");
  });

  test("is refused, and keeps the old password, when its entry cannot be written", async () => {
    entryCannotBeWritten();

    await expect(
      setPassword(requestBy(leela, { email: "leela@example.com", password: NEW_PASSWORD })),
    ).rejects.toMatchObject({ statusCode: 503 });

    expect((await User.findByPk(leela.id))!.password).toBe("stored-hash");
  });
});

test("a query by target account and time returns its role, email and password events in order", async () => {
  await editUser(requestBy(admin, { id: leela.id, UserRoleId: ADMIN }));
  const since = (await entries())[0].time;
  await editUser(requestBy(admin, { id: leela.id, email: "turanga@example.com" }));
  await setPassword(requestBy(admin, { email: "turanga@example.com", password: NEW_PASSWORD }));
  await setPassword(requestBy(admin, { email: "admin@example.com", password: NEW_PASSWORD }));

  const aboutLeela = await AuditLog.findAll({
    where: { targetUserId: leela.id, time: { [Op.gte]: since } },
    order: [
      ["time", "ASC"],
      ["id", "ASC"],
    ],
  });

  expect(aboutLeela.map((entry) => entry.action)).toEqual([
    "user.role.change",
    "user.email.change",
    "user.password.set",
  ]);
});
