import { rmSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createError, getCookie, getRequestHeader } from "h3";
import { DateTime } from "luxon";
import type { Sequelize } from "sequelize";
import { up as createAuditLog } from "../../../db/migrations/2026.12.02T00.00.00.AuditLog.js";
import { audit } from "../../../server/audit/audit";
import { auditLogger } from "../../../server/audit/auditLogger";
import { AuditLog } from "../../../db/models/auditLog";
import { Identity } from "../../../db/models/identity";
import { Session } from "../../../db/models/session";
import { Token } from "../../../db/models/token";
import { User } from "../../../db/models/user";
import { requireAdmin, requireSessionUser, userCheck } from "../../../server/utils/permissionCheck";
import { MAX_TOKENS_PER_USER, generateToken } from "../../../server/utils/token";

const db = await vi.hoisted(async () => {
  const { Sequelize, DataTypes } = await import("sequelize");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "tir-token-routes-"));
  const oneConnectionLikeTheAppSqlitePool = { max: 1, min: 0, acquire: 2000, idle: 0 };
  const sequelize = new Sequelize({
    dialect: "sqlite",
    storage: join(dir, "tokens.sqlite"),
    logging: false,
    pool: oneConnectionLikeTheAppSqlitePool,
  });
  const stampLikeTheAppHooks = (row: any) => {
    const now = new Date().toISOString();
    row.lastUpdate ??= now;
    row.creationDate ??= now;
  };
  sequelize.addHook("beforeValidate", stampLikeTheAppHooks);
  const Timezone = sequelize.define("Timezone", { name: DataTypes.TEXT }, { timestamps: false });
  const UserRole = sequelize.define("UserRole", { name: DataTypes.TEXT }, { timestamps: false });
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    notice: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  };
  Object.assign(globalThis, {
    sequelize,
    logger,
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    useRuntimeConfig: () => ({ secret_key: "test-secret" }),
    getPasswordViolations: () => Promise.resolve([]),
  });
  return { dir, sequelize: sequelize as Sequelize, Timezone, UserRole, logger };
});

vi.mock("~/db/models", async () => ({
  AuditLog: (await import("../../../db/models/auditLog")).AuditLog,
  Identity: (await import("../../../db/models/identity")).Identity,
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
}));
vi.mock("~/server/utils/password", () => ({ getPasswordViolations: () => Promise.resolve([]) }));

const listTokens = (await import("../../../server/api/users/tokens/index.get")).default as any;
const createToken = (await import("../../../server/api/users/tokens/index.post")).default as any;
const deleteToken = (await import("../../../server/api/users/tokens/[id].delete")).default as any;
const listUsers = (await import("../../../server/api/users/index.get")).default as any;
const createUser = (await import("../../../server/api/users/create.post")).default as any;
const deleteUser = (await import("../../../server/api/users/delete.post")).default as any;
const editUser = (await import("../../../server/api/users/edit.put")).default as any;
const setPassword = (await import("../../../server/api/auth/setPW.post")).default as any;
const attachSignIn = (await import("../../../server/api/users/[id]/identities.post"))
  .default as any;

const ADMIN = 1;
const USER = 2;
const NEW_PASSWORD = "Correct-Horse-Battery-9!";
const NEXT_MONTH = DateTime.now().plus({ days: 30 }).toISODate() as string;

let admin: User;
let leela: User;
let fry: User;

type RequestParts = { body?: unknown; params?: Record<string, string> };

const request = (headers: Record<string, string>, { body, params }: RequestParts = {}) =>
  ({
    node: {
      req: {
        headers: { "user-agent": "vitest", ...headers },
        method: "POST",
        socket: { remoteAddress: "10.0.0.9" },
      },
    },
    path: "/api/under-test",
    context: { params },
    body,
  }) as any;

async function signedIn(user: User, parts?: RequestParts) {
  const id = `session-of-${user.id}`.padEnd(64, "0");
  await Session.findOrCreate({
    where: { id },
    defaults: {
      id,
      UserId: user.id,
      authMethod: "local",
      loginTime: DateTime.now().toISO(),
      expiresAt: DateTime.now().plus({ hours: 2 }).toISO(),
    } as any,
  });
  return request({ cookie: `tirsession=${id}` }, parts);
}

const withToken = (plaintext: string, parts?: RequestParts) =>
  request({ authorization: `Bearer ${plaintext}` }, parts);

async function tokenFor(user: User, name = "ci", expiresAt = DateTime.now().plus({ days: 30 })) {
  const { token: plaintext, tokenHash, prefix } = generateToken();
  const row = await Token.create({
    name,
    prefix,
    tokenHash,
    expiresAt: expiresAt.toISO() as string,
    UserId: user.id,
  });
  return { plaintext, row };
}

const account = (email: string, UserRoleId: number) =>
  User.create({
    email,
    firstName: "A",
    lastName: "B",
    UserRoleId,
  } as any);
const entries = async () =>
  (await AuditLog.findAll({ order: [["id", "ASC"]] })).map((entry) => entry.get({ plain: true }));
const entryCannotBeWritten = () =>
  vi.spyOn(AuditLog, "create").mockRejectedValue(new Error("disk full"));
const warnings = () => db.logger.warning.mock.calls.map(([line]) => line);
const everythingLogged = async () =>
  JSON.stringify([
    Object.values(db.logger).flatMap((line) => line.mock.calls),
    vi.mocked(auditLogger.info).mock.calls,
    vi.mocked(auditLogger.error).mock.calls,
    await entries(),
  ]);

beforeAll(async () => {
  User.belongsTo(db.UserRole);
  User.belongsTo(db.Timezone);
  User.hasMany(Identity);
  Identity.belongsTo(User);
  Session.belongsTo(User);
  Token.belongsTo(User);
  await createAuditLog({ context: db.sequelize });
  await db.sequelize.sync();
  await db.UserRole.bulkCreate([{ name: "Admin" }, { name: "User" }]);
  await db.Timezone.create({ name: "Etc/UTC" });
  Object.assign(globalThis, {
    createError,
    getCookie,
    getRequestHeader,
    userCheck,
    requireAdmin,
    requireSessionUser,
  });
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  Object.values(db.logger).forEach((line) => line.mockClear());
  await db.sequelize.query(`DELETE FROM "AuditLogs"`);
  await Token.destroy({ where: {} });
  await Session.destroy({ where: {} });
  await Identity.destroy({ where: {} });
  await User.destroy({ where: {} });
  admin = await account("admin@example.com", ADMIN);
  leela = await account("leela@example.com", USER);
  fry = await account("fry@example.com", USER);
});

afterAll(async () => {
  await db.sequelize.close();
  rmSync(db.dir, { recursive: true, force: true });
});

describe("creating a token", () => {
  test("returns the plaintext once and stores only its hash", async () => {
    const created = await createToken(
      await signedIn(leela, { body: { name: " ci ", expiresAt: NEXT_MONTH } }),
    );

    expect(created.token).toMatch(/^tir_/);
    expect(created).toMatchObject({ name: "ci", prefix: created.token.slice(0, 12) });
    const stored = (await Token.findByPk(created.id))!.get({ plain: true });
    expect(stored.UserId).toBe(leela.id);
    expect(JSON.stringify(stored)).not.toContain(created.token);
    const listed = await listTokens(await signedIn(leela));
    expect(JSON.stringify(listed)).not.toContain(created.token);
  });

  test("writes token.create naming the token by name and prefix", async () => {
    const created = await createToken(
      await signedIn(leela, { body: { name: "ci", expiresAt: NEXT_MONTH } }),
    );

    expect(await entries()).toMatchObject([
      {
        action: "token.create",
        outcome: "success",
        actorUserId: leela.id,
        actorAuthMethod: "local",
        targetType: "Token",
        targetId: String(created.id),
        targetLabel: `ci (${created.prefix})`,
        targetUserId: leela.id,
        sourceIp: "10.0.0.9",
        userAgent: "vitest",
      },
    ]);
  });

  test("is refused, and stores no token, when its entry cannot be written", async () => {
    entryCannotBeWritten();

    await expect(
      createToken(await signedIn(leela, { body: { name: "ci", expiresAt: NEXT_MONTH } })),
    ).rejects.toMatchObject({ statusCode: 503 });

    expect(await Token.count()).toBe(0);
  });

  test.each([
    ["no name", { expiresAt: NEXT_MONTH }, "body.name"],
    ["a blank name", { name: "  ", expiresAt: NEXT_MONTH }, "body.name"],
    ["no expiration", { name: "ci" }, "body.expiresAt"],
    ["an expiration in the past", { name: "ci", expiresAt: "2020-01-01" }, "body.expiresAt"],
    [
      "an expiration past the 365 day cap",
      { name: "ci", expiresAt: DateTime.now().plus({ days: 400 }).toISODate() },
      "body.expiresAt",
    ],
    ["a UserId in the body", { name: "ci", expiresAt: NEXT_MONTH, UserId: 1 }, "body"],
  ])("with %s answers 400 and names the field", async (_, body, path) => {
    await expect(createToken(await signedIn(leela, { body }))).rejects.toMatchObject({
      statusCode: 400,
      data: { code: "VALIDATION_ERROR", issues: [{ path }] },
    });
    expect(await Token.count()).toBe(0);
  });

  test(`answers 409 once the account holds ${MAX_TOKENS_PER_USER} tokens`, async () => {
    for (let held = 0; held < MAX_TOKENS_PER_USER; held++) await tokenFor(leela, `t${held}`);

    await expect(
      createToken(await signedIn(leela, { body: { name: "one more", expiresAt: NEXT_MONTH } })),
    ).rejects.toMatchObject({ statusCode: 409, data: { code: "CONFLICT" } });
    expect(await Token.count({ where: { UserId: leela.id } })).toBe(MAX_TOKENS_PER_USER);
  });

  test("counts expired tokens toward the cap", async () => {
    const lastWeek = DateTime.now().minus({ days: 7 });
    for (let held = 0; held < MAX_TOKENS_PER_USER; held++) {
      await tokenFor(leela, `t${held}`, lastWeek);
    }

    await expect(
      createToken(await signedIn(leela, { body: { name: "one more", expiresAt: NEXT_MONTH } })),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  test("does not count another account's tokens toward the cap", async () => {
    for (let held = 0; held < MAX_TOKENS_PER_USER; held++) await tokenFor(fry, `t${held}`);

    await expect(
      createToken(await signedIn(leela, { body: { name: "mine", expiresAt: NEXT_MONTH } })),
    ).resolves.toMatchObject({ name: "mine" });
  });

  test("has room again after one is deleted", async () => {
    const { row } = await tokenFor(leela, "t0");
    for (let held = 1; held < MAX_TOKENS_PER_USER; held++) await tokenFor(leela, `t${held}`);
    await deleteToken(await signedIn(leela, { params: { id: String(row.id) } }));

    await expect(
      createToken(await signedIn(leela, { body: { name: "replacement", expiresAt: NEXT_MONTH } })),
    ).resolves.toMatchObject({ name: "replacement" });
  });
});

describe("listing tokens", () => {
  test("returns only the caller's tokens and never a hash", async () => {
    await tokenFor(leela, "leela-ci");
    await tokenFor(fry, "fry-ci");

    const listed = (await listTokens(await signedIn(leela))).map((token: Token) =>
      token.get({ plain: true }),
    );

    expect(listed).toMatchObject([{ name: "leela-ci", UserId: leela.id, lastUsedAt: null }]);
    expect(listed[0]).not.toHaveProperty("tokenHash");
    expect(listed[0].creationDate).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test("puts a newer UTC-stamped token before an older one stamped east of UTC", async () => {
    const { row: older } = await tokenFor(leela, "older");
    await older.update({ creationDate: "2026-12-11T05:00:00.000+02:00" });
    const { row: newer } = await tokenFor(leela, "newer");
    await newer.update({ creationDate: "2026-12-11T04:00:00.000Z" });

    const listed = await listTokens(await signedIn(leela));

    expect(listed.map((token: Token) => token.name)).toEqual(["newer", "older"]);
  });

  test("gives an Admin their own tokens, not everyone's", async () => {
    await tokenFor(leela, "leela-ci");

    expect(await listTokens(await signedIn(admin))).toEqual([]);
  });
});

describe("deleting a token", () => {
  test("removes it and writes token.delete", async () => {
    const { row } = await tokenFor(leela, "ci");

    await expect(
      deleteToken(await signedIn(leela, { params: { id: String(row.id) } })),
    ).resolves.toEqual({ success: true });

    expect(await Token.count()).toBe(0);
    expect(await entries()).toMatchObject([
      {
        action: "token.delete",
        outcome: "success",
        actorUserId: leela.id,
        targetId: String(row.id),
        targetLabel: `ci (${row.prefix})`,
        targetUserId: leela.id,
      },
    ]);
  });

  test.each([
    ["another User", () => leela],
    ["an Admin", () => admin],
  ])("of someone else's token by %s answers 404 and keeps it", async (_, caller) => {
    const { row } = await tokenFor(fry, "fry-ci");

    await expect(
      deleteToken(await signedIn(caller(), { params: { id: String(row.id) } })),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(await Token.findByPk(row.id)).not.toBeNull();
    expect(await entries()).toEqual([]);
  });

  test.each([["abc"], ["0"], ["1.5"], ["99999999999"]])(
    "with the id %s answers 400",
    async (id) => {
      await expect(deleteToken(await signedIn(leela, { params: { id } }))).rejects.toMatchObject({
        statusCode: 400,
        data: { issues: [{ path: "params.id" }] },
      });
    },
  );

  test("is refused, and keeps the token, when its entry cannot be written", async () => {
    const { row } = await tokenFor(leela, "ci");
    entryCannotBeWritten();

    await expect(
      deleteToken(await signedIn(leela, { params: { id: String(row.id) } })),
    ).rejects.toMatchObject({ statusCode: 503 });

    expect(await Token.findByPk(row.id)).not.toBeNull();
  });
});

describe("a request with a bearer token", () => {
  test("acts as the owner on an endpoint the owner could call", async () => {
    const { plaintext } = await tokenFor(leela);

    const users = await listUsers(withToken(plaintext));

    expect(users.map((user: User) => user.email).sort()).toEqual([
      "admin@example.com",
      "fry@example.com",
      "leela@example.com",
    ]);
  });

  test("gets the owner's role, so only an Admin's token sees the Admin fields", async () => {
    const asUser = await listUsers(withToken((await tokenFor(leela)).plaintext));
    const asAdmin = await listUsers(withToken((await tokenFor(admin)).plaintext));

    expect(asUser[0].get({ plain: true })).not.toHaveProperty("Identities");
    expect(asUser[0]).not.toHaveProperty("identities");
    expect(asAdmin[0]).toHaveProperty("identities");
  });

  test("records when the token was last used", async () => {
    const { plaintext, row } = await tokenFor(leela);

    await listUsers(withToken(plaintext));

    const lastUsedAt = (await Token.findByPk(row.id))!.lastUsedAt as string;
    expect(DateTime.fromISO(lastUsedAt).diffNow("seconds").seconds).toBeGreaterThan(-5);
  });

  test("still accepts the token when the last use cannot be recorded", async () => {
    const { plaintext } = await tokenFor(leela);
    const update = vi
      .spyOn(Token.prototype, "update")
      .mockRejectedValueOnce(new Error("read only"));

    await expect(listUsers(withToken(plaintext))).resolves.toHaveLength(3);

    expect(update).toHaveBeenCalledOnce();
    update.mockRestore();
  });

  test("writes the last use again only after a minute", async () => {
    const { plaintext, row } = await tokenFor(leela);
    const usedAt = async (iso: string) => {
      await row.update({ lastUsedAt: iso });
      await listUsers(withToken(plaintext));
      return (await Token.findByPk(row.id))!.lastUsedAt;
    };
    const halfAMinuteAgo = DateTime.now().minus({ seconds: 30 }).toISO();
    const twoMinutesAgo = DateTime.now().minus({ minutes: 2 }).toISO();

    expect(await usedAt(halfAMinuteAgo)).toBe(halfAMinuteAgo);
    expect(await usedAt(twoMinutesAgo)).not.toBe(twoMinutesAgo);
  });

  test("names the token, and not a session, as the actor of an audit entry", async () => {
    const { plaintext, row } = await tokenFor(leela);
    const event = withToken(plaintext);
    await userCheck(event);

    await db.sequelize.transaction((transaction) =>
      audit(event, { action: "user.password.set", outcome: "success" }, transaction),
    );

    expect(await entries()).toMatchObject([
      {
        actorUserId: leela.id,
        actorLabel: "leela@example.com",
        actorAuthMethod: "token",
        sessionRef: `token:${row.id}`,
      },
    ]);
  });

  test("that is unknown answers 401 with a warning", async () => {
    const unknown = generateToken().token;

    await expect(listUsers(withToken(unknown))).rejects.toMatchObject({ statusCode: 401 });

    expect(warnings()).toMatchObject([
      {
        service: "Token",
        message: `Rejected unknown token ${unknown.slice(0, 12)}`,
        ipAddress: "10.0.0.9",
        userAgent: "vitest",
      },
    ]);
  });

  test("that has expired answers 401 with a warning", async () => {
    const { plaintext, row } = await tokenFor(leela, "old", DateTime.now().minus({ minutes: 1 }));

    await expect(listUsers(withToken(plaintext))).rejects.toMatchObject({ statusCode: 401 });

    expect(warnings()).toMatchObject([
      { service: "Token", message: expect.stringContaining(`Rejected expired token old`) },
    ]);
    expect((await Token.findByPk(row.id))!.lastUsedAt).toBeNull();
  });

  test("that was deleted answers 401 with a warning", async () => {
    const { plaintext, row } = await tokenFor(leela);
    await listUsers(withToken(plaintext));
    await deleteToken(await signedIn(leela, { params: { id: String(row.id) } }));

    await expect(listUsers(withToken(plaintext))).rejects.toMatchObject({ statusCode: 401 });

    expect(warnings()).toMatchObject([{ message: expect.stringContaining("Rejected unknown") }]);
  });

  test("whose owner was deleted answers 401", async () => {
    const { plaintext } = await tokenFor(fry);
    await Token.destroy({ where: { UserId: fry.id } });
    await fry.destroy();

    await expect(listUsers(withToken(plaintext))).rejects.toMatchObject({ statusCode: 401 });
  });

  test("without the tir_ prefix is treated as no credential", async () => {
    await expect(listUsers(request({ authorization: "Bearer eyJhbGciOi" }))).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: "Unauthorized Access - No Session Found",
    });
  });
});

describe("a session-only endpoint", () => {
  const sessionOnly: [string, (event: unknown) => Promise<unknown>, RequestParts][] = [
    ["token list", (event) => listTokens(event), {}],
    ["token create", (event) => createToken(event), { body: { name: "x", expiresAt: NEXT_MONTH } }],
    ["token delete", (event) => deleteToken(event), { params: { id: "1" } }],
    ["password set", (event) => setPassword(event), { body: { email: "admin@example.com" } }],
    ["user create", (event) => createUser(event), { body: { email: "new@example.com" } }],
    ["user edit", (event) => editUser(event), { body: { id: 1, firstName: "Z" } }],
    ["user delete", (event) => deleteUser(event), { body: { id: 1 } }],
    ["sign-in attach", (event) => attachSignIn(event), { params: { id: "1" }, body: {} }],
    ["requireAdmin route", (event) => requireAdmin(event), {}],
  ];

  test.each(sessionOnly)("%s refuses an Admin's token with 403", async (_, call, parts) => {
    const { plaintext } = await tokenFor(admin);
    const usersBefore = await User.count();

    await expect(call(withToken(plaintext, parts))).rejects.toMatchObject({
      statusCode: 403,
      statusMessage: "This action requires an interactive login. API tokens are not accepted.",
    });

    expect(await User.count()).toBe(usersBefore);
    expect(await Token.count()).toBe(1);
    expect(warnings()).toMatchObject([
      { service: "Token", message: expect.stringContaining("session-only endpoint") },
    ]);
  });

  test.each(sessionOnly)("%s answers 401 with no credential", async (_, call, parts) => {
    await expect(call(request({}, parts))).rejects.toMatchObject({ statusCode: 401 });
  });

  test("requireAdmin still accepts an Admin session and refuses a User session", async () => {
    await expect(requireAdmin(await signedIn(admin))).resolves.toMatchObject({
      credential: "session",
    });
    await expect(requireAdmin(await signedIn(leela))).rejects.toMatchObject({ statusCode: 403 });
  });

  test("sign-in attach refuses a User session with 403 and attaches nothing", async () => {
    const parts = { params: { id: String(fry.id) }, body: { providerUid: "uid-oidc" } };

    await expect(attachSignIn(await signedIn(leela, parts))).rejects.toMatchObject({
      statusCode: 403,
    });

    expect(await Identity.count()).toBe(0);
  });
});

describe("setting a password", () => {
  const passwordSet = (actor: User, email: string, revokeAccess?: boolean) =>
    signedIn(actor, { body: { email, password: NEW_PASSWORD, revokeAccess } }).then(setPassword);

  beforeEach(() => Identity.create({ UserId: leela.id, kind: "local", secret: "old" }));

  test.each([
    ["the owner", () => leela],
    ["an Admin", () => admin],
  ])("by %s keeps the account's tokens unless asked to delete them", async (_actor, actor) => {
    const mine = await tokenFor(leela, "mine");

    await passwordSet(actor(), "leela@example.com");
    await passwordSet(actor(), "leela@example.com", false);

    await expect(listUsers(withToken(mine.plaintext))).resolves.toHaveLength(3);
    expect(await entries()).toMatchObject([
      { action: "user.password.set" },
      { action: "user.password.set" },
    ]);
  });

  test("keeps the tokens when revokeAccess is not the boolean true", async () => {
    const mine = await tokenFor(leela, "mine");

    await passwordSet(leela, "leela@example.com", "true" as never);

    expect(await Token.findByPk(mine.row.id)).not.toBeNull();
  });

  test.each([
    ["the owner", () => leela],
    ["an Admin", () => admin],
  ])("by %s deletes the account's tokens when asked and leaves the others", async (_a, actor) => {
    const leelas = await tokenFor(leela, "mine");
    await tokenFor(leela, "also mine");
    const frys = await tokenFor(fry, "fry-ci");
    const admins = await tokenFor(admin);

    await passwordSet(actor(), "leela@example.com", true);

    expect(await Token.count({ where: { UserId: leela.id } })).toBe(0);
    await expect(listUsers(withToken(leelas.plaintext))).rejects.toMatchObject({
      statusCode: 401,
    });
    await expect(listUsers(withToken(frys.plaintext))).resolves.toHaveLength(3);
    expect(await Token.findByPk(admins.row.id)).not.toBeNull();
  });

  test("by an Admin with the option ends the account's sessions and keeps the Admin's", async () => {
    await signedIn(leela);

    await passwordSet(admin, "leela@example.com", true);

    expect(await Session.count({ where: { UserId: leela.id } })).toBe(0);
    expect(await Session.count({ where: { UserId: admin.id } })).toBe(1);
  });

  test("by an Admin without the option keeps the account signed in", async () => {
    await signedIn(leela);

    await passwordSet(admin, "leela@example.com");

    expect(await Session.count({ where: { UserId: leela.id } })).toBe(1);
  });

  test("by the owner with the option ends their other sessions and keeps the one in use", async () => {
    await Session.create({
      id: "another-browser".padEnd(64, "0"),
      UserId: leela.id,
      authMethod: "local",
      loginTime: DateTime.now().toISO(),
      expiresAt: DateTime.now().plus({ hours: 2 }).toISO(),
    } as any);

    await passwordSet(leela, "leela@example.com", true);

    const left = await Session.findAll({ where: { UserId: leela.id } });
    expect(left.map((session) => session.id)).toEqual([`session-of-${leela.id}`.padEnd(64, "0")]);
  });

  test("a session ended by the password set cannot create a token", async () => {
    const stillHoldingTheCookie = await signedIn(leela, {
      body: { name: "after-reset", expiresAt: NEXT_MONTH },
    });

    await passwordSet(admin, "leela@example.com", true);

    await expect(createToken(stillHoldingTheCookie)).rejects.toMatchObject({ statusCode: 401 });
    expect(await Token.count({ where: { UserId: leela.id } })).toBe(0);
  });

  test("writes one token.delete for each token, after the password entry", async () => {
    const first = await tokenFor(leela, "first");
    const second = await tokenFor(leela, "second");

    await passwordSet(admin, "leela@example.com", true);

    expect(await entries()).toMatchObject([
      { action: "user.password.set", actorUserId: admin.id, targetUserId: leela.id },
      {
        action: "token.delete",
        actorUserId: admin.id,
        targetUserId: leela.id,
        targetId: String(first.row.id),
        detail: { reason: "password set" },
      },
      { action: "token.delete", targetId: String(second.row.id) },
    ]);
  });

  test("keeps the tokens when the password change is refused", async () => {
    const { plaintext } = await tokenFor(leela);
    entryCannotBeWritten();

    await expect(passwordSet(admin, "leela@example.com", true)).rejects.toMatchObject({
      statusCode: 503,
    });

    await expect(listUsers(withToken(plaintext))).resolves.toHaveLength(3);
  });
});

describe("deleting an account", () => {
  test("writes one token.delete for each of its tokens, after the account entry", async () => {
    const first = await tokenFor(leela, "first");
    const second = await tokenFor(leela, "second");
    const frys = await tokenFor(fry, "fry-ci");

    await deleteUser(await signedIn(admin, { body: { id: leela.id } }));

    expect(await Token.count({ where: { UserId: leela.id } })).toBe(0);
    expect(await Token.findByPk(frys.row.id)).not.toBeNull();
    expect(await entries()).toMatchObject([
      { action: "user.delete", actorUserId: admin.id, targetUserId: leela.id },
      {
        action: "token.delete",
        actorUserId: admin.id,
        targetUserId: leela.id,
        targetId: String(first.row.id),
        detail: { reason: "account deleted" },
      },
      { action: "token.delete", targetId: String(second.row.id) },
    ]);
  });

  test("writes only the account entry when the account has no tokens", async () => {
    await deleteUser(await signedIn(admin, { body: { id: leela.id } }));

    expect(await entries()).toMatchObject([{ action: "user.delete" }]);
  });

  test("keeps the account and its tokens when an entry cannot be written", async () => {
    const { plaintext } = await tokenFor(leela);
    entryCannotBeWritten();

    await expect(
      deleteUser(await signedIn(admin, { body: { id: leela.id } })),
    ).rejects.toMatchObject({ statusCode: 503 });

    await expect(listUsers(withToken(plaintext))).resolves.toHaveLength(3);
  });
});

test("the token and its hash appear in no log line and no audit entry", async () => {
  const created = await createToken(
    await signedIn(leela, { body: { name: "ci", expiresAt: NEXT_MONTH } }),
  );
  const stored = (await Token.findByPk(created.id))!;
  const expired = await tokenFor(fry, "old", DateTime.now().minus({ days: 1 }));

  await listUsers(withToken(created.token));
  await listTokens(withToken(created.token)).catch(() => undefined);
  await listUsers(withToken(expired.plaintext)).catch(() => undefined);
  await setPassword(
    await signedIn(admin, {
      body: { email: "leela@example.com", password: NEW_PASSWORD, revokeAccess: true },
    }),
  );
  await listUsers(withToken(created.token)).catch(() => undefined);

  const logged = await everythingLogged();
  expect(db.logger.debug).toHaveBeenCalled();
  expect(db.logger.warning).toHaveBeenCalledTimes(3);
  expect(logged).toContain(created.prefix);
  expect(logged).not.toContain(created.token);
  expect(logged).not.toContain(created.token.slice(created.prefix.length));
  expect(logged).not.toContain(stored.tokenHash);
  expect(logged).not.toContain(expired.plaintext);
  expect(logged).not.toContain(expired.row.tokenHash);
});
