import { rmSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { DataTypes, type Sequelize } from "sequelize";
import { up as createAuditLog } from "../../../db/migrations/2026.12.02T00.00.00.AuditLog.js";
import {
  audit,
  auditSessionStart,
  auditSessionStartOn,
  setAuditActor,
  SYSTEM,
} from "../../../server/audit/audit";
import { auditLogger } from "../../../server/audit/auditLogger";
import { AuditLog } from "../../../db/models/auditLog";

const db = await vi.hoisted(async () => {
  const { Sequelize } = await import("sequelize");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "tir-audit-"));
  const oneConnectionLikeTheAppSqlitePool = { max: 1, min: 0, acquire: 2000, idle: 0 };
  const sequelize = new Sequelize({
    dialect: "sqlite",
    storage: join(dir, "audit.sqlite"),
    logging: false,
    pool: oneConnectionLikeTheAppSqlitePool,
  });
  (globalThis as any).sequelize = sequelize;
  const User = sequelize.define("User", {}, { timestamps: false });
  return { dir, sequelize: sequelize as Sequelize, User };
});

const settings = vi.hoisted(() => ({
  failurePolicy: "strict",
  trustedProxyDepth: 0,
  problems: [],
}));

vi.mock("~/db/models", async () => ({
  AuditLog: (await import("../../../db/models/auditLog")).AuditLog,
  User: db.User,
}));
vi.mock("../../../server/audit/settings", () => ({ auditSettings: () => settings }));

const Account = db.sequelize.define("Account", { role: DataTypes.INTEGER }, {
  timestamps: false,
  noIsoTimestamps: true,
} as any);

const SESSION_ID = "a".repeat(64);

function request(headers: Record<string, string> = {}) {
  return {
    node: { req: { headers, method: "PUT", socket: { remoteAddress: "10.0.0.9" } } },
    path: "/api/users/edit?code=secret",
  } as any;
}

function signedIn(headers?: Record<string, string>) {
  const event = request(headers);
  setAuditActor(
    event,
    { id: 7, email: "admin@example.com" },
    { id: SESSION_ID, authMethod: "local" },
  );
  return event;
}

const roleChange = {
  action: "user.role.change",
  outcome: "success",
  target: { type: "User", id: 12, label: "user@example.com", affectedUserId: 12 },
  detail: { from: { UserRoleId: 2 }, to: { UserRoleId: 1 } },
} as const;

const entries = async () =>
  (await AuditLog.findAll({ order: [["id", "ASC"]] })).map((entry) => entry.get({ plain: true }));
const insertFails = () =>
  vi.spyOn(AuditLog, "create").mockRejectedValueOnce(new Error("disk full"));

let info: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  await createAuditLog({ context: db.sequelize });
  await Account.sync();
  await db.User.sync();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  info = vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  error = vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  settings.failurePolicy = "strict";
  settings.trustedProxyDepth = 0;
  await db.sequelize.query(`DELETE FROM "AuditLogs"`);
  await Account.destroy({ where: {} });
  await db.User.destroy({ where: {} });
});

afterAll(async () => {
  await db.sequelize.close();
  rmSync(db.dir, { recursive: true, force: true });
});

function loseTheConnectionAtCommit() {
  const queryInterface = db.sequelize.getQueryInterface();
  vi.spyOn(queryInterface, "commitTransaction").mockImplementationOnce(
    async (transaction, options) => {
      await queryInterface.rollbackTransaction(transaction, options);
      throw new Error("connection lost");
    },
  );
}

describe("a change", () => {
  test("commits with its entry, which names the actor from the session", async () => {
    await db.sequelize.transaction(async (transaction) => {
      await Account.create({ role: 1 }, { transaction });
      await audit(signedIn(), roleChange, transaction);
      expect(info).not.toHaveBeenCalled();
    });

    expect(await Account.count()).toBe(1);
    const [entry] = await entries();
    expect(entry).toMatchObject({
      action: "user.role.change",
      outcome: "success",
      actorUserId: 7,
      actorLabel: "admin@example.com",
      actorAuthMethod: "local",
      targetType: "User",
      targetId: "12",
      targetUserId: 12,
      sourceIp: "10.0.0.9",
      method: "PUT",
      route: "/api/users/edit",
      detail: { from: { UserRoleId: 2 }, to: { UserRoleId: 1 } },
    });
    expect(entry.time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(entry.sessionRef).toHaveLength(64);
    expect(entry.sessionRef).not.toBe(SESSION_ID);
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ action: "user.role.change", stored: true }),
    );
  });

  test("rolls back with its entry when the change fails", async () => {
    const change = db.sequelize.transaction(async (transaction) => {
      await audit(signedIn(), roleChange, transaction);
      await Account.create({ role: 1 }, { transaction });
      throw new Error("save failed");
    });

    await expect(change).rejects.toThrow("save failed");
    expect(await Account.count()).toBe(0);
    expect(await entries()).toHaveLength(0);
    expect(info).not.toHaveBeenCalled();
  });

  test("is not reported as stored when the commit itself fails", async () => {
    loseTheConnectionAtCommit();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const change = db.sequelize.transaction(async (transaction) => {
      await Account.create({ role: 1 }, { transaction });
      await audit(signedIn(), roleChange, transaction);
    });

    await expect(change).rejects.toThrow("connection lost");
    expect(info).not.toHaveBeenCalled();
    expect(await entries()).toHaveLength(0);
  });

  test("inside a savepoint is reported only when the outer transaction commits", async () => {
    const outer = db.sequelize.transaction(async (transaction) => {
      await db.sequelize.transaction({ transaction }, (savepoint) =>
        audit(signedIn(), roleChange, savepoint),
      );
      expect(info).not.toHaveBeenCalled();
      throw new Error("outer failed");
    });

    await expect(outer).rejects.toThrow("outer failed");
    expect(info).not.toHaveBeenCalled();
    expect(await entries()).toHaveLength(0);
  });

  test("in a savepoint that rolls back is not reported when the outer transaction commits", async () => {
    await db.sequelize.transaction(async (transaction) => {
      await Account.create({ role: 1 }, { transaction });
      const inner = db.sequelize.transaction({ transaction }, async (savepoint) => {
        await audit(signedIn(), roleChange, savepoint);
        throw new Error("inner failed");
      });
      await expect(inner).rejects.toThrow("inner failed");
    });

    expect(await Account.count()).toBe(1);
    expect(await entries()).toHaveLength(0);
    expect(info).not.toHaveBeenCalled();
  });

  test("in a savepoint that commits is reported once the outer transaction commits", async () => {
    await db.sequelize.transaction(async (transaction) => {
      await db.sequelize.transaction({ transaction }, (savepoint) =>
        audit(signedIn(), roleChange, savepoint),
      );
      expect(info).not.toHaveBeenCalled();
    });

    expect(await entries()).toHaveLength(1);
    expect(info).toHaveBeenCalledTimes(1);
  });

  test("is refused when its entry cannot be written, under either policy", async () => {
    for (const policy of ["strict", "available"]) {
      settings.failurePolicy = policy;
      insertFails();
      const change = db.sequelize.transaction(async (transaction) => {
        await Account.create({ role: 1 }, { transaction });
        await audit(signedIn(), roleChange, transaction);
      });

      await expect(change).rejects.toMatchObject({ statusCode: 503 });
      expect(await Account.count()).toBe(0);
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ stored: false, storeError: "disk full" }),
      );
    }
  });

  test("needs its transaction", async () => {
    await expect((audit as any)(signedIn(), roleChange)).rejects.toThrow("needs its transaction");
  });

  test("with no session user is an error and not an anonymous entry", async () => {
    const change = db.sequelize.transaction((transaction) =>
      audit(request(), roleChange, transaction),
    );
    await expect(change).rejects.toThrow("needs an actor");
    expect(await entries()).toHaveLength(0);
  });
});

describe("the source address", () => {
  test("ignores a forged header at depth 0 and keeps it in detail", async () => {
    const event = signedIn({ "x-forwarded-for": "203.0.113.7" });
    await db.sequelize.transaction((transaction) => audit(event, roleChange, transaction));

    const [entry] = await entries();
    expect(entry.sourceIp).toBe("10.0.0.9");
    expect(entry.detail).toMatchObject({ forwardedFor: "203.0.113.7", to: { UserRoleId: 1 } });
  });

  test("is taken from the header at the trusted depth", async () => {
    settings.trustedProxyDepth = 1;
    const event = signedIn({ "x-forwarded-for": "198.51.100.1, 203.0.113.7" });
    await db.sequelize.transaction((transaction) => audit(event, roleChange, transaction));

    expect((await entries())[0].sourceIp).toBe("203.0.113.7");
  });
});

describe("a best-effort event", () => {
  test("from the system is stored with no actor", async () => {
    await audit(SYSTEM, {
      action: "app.start",
      outcome: "success",
      detail: { failurePolicy: "strict" },
    });

    const [entry] = await entries();
    expect(entry).toMatchObject({
      action: "app.start",
      actorUserId: null,
      actorLabel: null,
      sourceIp: null,
    });
    expect(entry.detail).toEqual({ failurePolicy: "strict" });
  });

  test("does not reject when its entry cannot be written", async () => {
    insertFails();
    await audit(SYSTEM, { action: "app.start", outcome: "success" });

    expect(await entries()).toHaveLength(0);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ action: "app.start", stored: false }),
    );
  });

  test("a refused login goes to the log stream only and needs no actor", async () => {
    await audit(request(), {
      action: "auth.login",
      outcome: "denied",
      target: { type: "User", label: "nobody@example.com" },
      detail: { authMethod: "local", reason: "unknown account" },
    });

    expect(await entries()).toHaveLength(0);
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.login",
        outcome: "denied",
        targetLabel: "nobody@example.com",
        stored: false,
      }),
    );
  });
});

describe("a session starting", () => {
  const login = {
    action: "auth.login",
    outcome: "success",
    actor: { id: 12, email: "user@example.com" },
    authMethod: "oidc",
  } as const;
  const openSession = async (transaction?: any) => {
    await Account.create({ role: 2 }, { transaction });
    return SESSION_ID;
  };
  const accountExists = () => db.User.create({ id: login.actor.id });

  test("is stored with the resolved user as the actor under both policies", async () => {
    await accountExists();
    for (const policy of ["strict", "available"]) {
      settings.failurePolicy = policy;
      await expect(auditSessionStart(request(), login, openSession)).resolves.toBe(SESSION_ID);
    }

    const stored = await entries();
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({
      action: "auth.login",
      actorUserId: 12,
      actorAuthMethod: "oidc",
    });
    expect(stored[0].sessionRef).not.toBe(SESSION_ID);
    expect(info).toHaveBeenCalledTimes(2);
  });

  test("under strict is refused, and leaves no session, when its entry cannot be written", async () => {
    await accountExists();
    insertFails();
    await expect(auditSessionStart(request(), login, openSession)).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(await Account.count()).toBe(0);
    expect(error).toHaveBeenCalledTimes(1);
  });

  test("under strict locks the account before it replaces the session", async () => {
    await accountExists();
    const lockAccount = vi.spyOn(db.User, "findByPk");
    const replaceSession = vi.fn(openSession);

    await auditSessionStart(request(), login, replaceSession);

    const transaction = replaceSession.mock.calls[0][0];
    expect(lockAccount).toHaveBeenCalledWith(
      login.actor.id,
      expect.objectContaining({ transaction, lock: transaction.LOCK.UPDATE }),
    );
    expect(lockAccount.mock.invocationCallOrder[0]).toBeLessThan(
      replaceSession.mock.invocationCallOrder[0],
    );
  });

  test("under strict is refused for an account that no longer exists", async () => {
    await expect(auditSessionStart(request(), login, openSession)).rejects.toThrow(
      "This account no longer exists.",
    );

    expect(await Account.count()).toBe(0);
    expect(await entries()).toHaveLength(0);
  });

  test("under available proceeds, and the lost entry is logged at error level", async () => {
    settings.failurePolicy = "available";
    insertFails();
    await expect(auditSessionStart(request(), login, openSession)).resolves.toBe(SESSION_ID);

    expect(await Account.count()).toBe(1);
    expect(await entries()).toHaveLength(0);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.login",
        outcome: "success",
        actorUserId: 12,
        stored: false,
      }),
    );
  });

  test("on a change's transaction is refused with that change under available too", async () => {
    settings.failurePolicy = "available";
    insertFails();

    const refusedLogin = db.sequelize.transaction((transaction) =>
      auditSessionStart(request(), login, openSession, transaction),
    );

    await expect(refusedLogin).rejects.toMatchObject({ statusCode: 503 });
    expect(await Account.count()).toBe(0);
  });

  test("on a change's transaction is reported only when that transaction commits", async () => {
    await db.sequelize.transaction(async (transaction) => {
      await auditSessionStart(request(), login, openSession, transaction);
      expect(info).not.toHaveBeenCalled();
    });

    expect(await entries()).toHaveLength(1);
    expect(info).toHaveBeenCalledTimes(1);
  });

  test("on the caller's transaction under available is stored once that transaction commits", async () => {
    settings.failurePolicy = "available";
    const create = vi.spyOn(AuditLog, "create");

    await db.sequelize.transaction(async (transaction) => {
      await auditSessionStartOn(request(), login, openSession, transaction);
      expect(create).not.toHaveBeenCalled();
    });

    expect(await Account.count()).toBe(1);
    expect(await entries()).toMatchObject([{ action: "auth.login", actorUserId: 12 }]);
  });

  test("on the caller's transaction under available writes nothing when it rolls back", async () => {
    settings.failurePolicy = "available";

    const rolledBack = db.sequelize.transaction(async (transaction) => {
      await auditSessionStartOn(request(), login, openSession, transaction);
      throw new Error("refused after the session");
    });

    await expect(rolledBack).rejects.toThrow("refused after the session");
    expect(await Account.count()).toBe(0);
    expect(await entries()).toHaveLength(0);
    expect(info).not.toHaveBeenCalled();
  });

  test("on the caller's transaction under available keeps the session when its entry is lost", async () => {
    settings.failurePolicy = "available";
    insertFails();

    await db.sequelize.transaction((transaction) =>
      auditSessionStartOn(request(), login, openSession, transaction),
    );

    expect(await Account.count()).toBe(1);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.login", stored: false }),
    );
  });

  test("on the caller's transaction under strict is refused with it when its entry cannot be written", async () => {
    insertFails();

    const refusedLogin = db.sequelize.transaction((transaction) =>
      auditSessionStartOn(request(), login, openSession, transaction),
    );

    await expect(refusedLogin).rejects.toMatchObject({ statusCode: 503 });
    expect(await Account.count()).toBe(0);
  });
});

describe("the audit record", () => {
  test("reads an entry a migration inserted with raw SQL", async () => {
    await db.sequelize.query(
      `INSERT INTO "AuditLogs" ("time", "action", "outcome", "targetUserId", "detail")
       VALUES (:time, 'user.identity.placeholder', 'success', 12, :detail)`,
      {
        replacements: {
          time: new Date().toISOString(),
          detail: JSON.stringify({ reason: "cutover" }),
        },
      },
    );

    const entry = await AuditLog.findOne({ where: { targetUserId: 12 } });
    expect(entry?.actorUserId).toBeNull();
    expect(entry?.detail).toEqual({ reason: "cutover" });
  });

  test("is append-only", async () => {
    await audit(SYSTEM, { action: "app.start", outcome: "success" });
    const entry = (await AuditLog.findOne())!;
    const where = { id: entry.id };
    const changed = { ...entry.get({ plain: true }), outcome: "denied" };

    await expect(entry.update({ outcome: "denied" })).rejects.toThrow("append-only");
    await expect(entry.destroy()).rejects.toThrow("append-only");
    await expect(entry.increment("actorUserId")).rejects.toThrow("append-only");
    await expect(entry.decrement("actorUserId")).rejects.toThrow("append-only");
    await expect(AuditLog.update({ outcome: "denied" }, { where })).rejects.toThrow("append-only");
    await expect(AuditLog.update({ outcome: "denied" }, { where, hooks: false })).rejects.toThrow(
      "append-only",
    );
    await expect(AuditLog.destroy({ where, hooks: false })).rejects.toThrow("append-only");
    await expect(AuditLog.truncate()).rejects.toThrow("append-only");
    await expect(AuditLog.upsert(changed)).rejects.toThrow("append-only");
    await expect(AuditLog.increment("actorUserId", { where })).rejects.toThrow("append-only");
    await expect(AuditLog.decrement("actorUserId", { where })).rejects.toThrow("append-only");
    await expect(
      AuditLog.bulkCreate([changed], { updateOnDuplicate: ["outcome"] }),
    ).rejects.toThrow("append-only");

    const stored = await entries();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ outcome: "success", actorUserId: null });
  });

  test("still takes a plain bulk insert", async () => {
    const time = new Date().toISOString();
    await AuditLog.bulkCreate([{ time, action: "app.start", outcome: "success" } as any]);
    expect(await entries()).toHaveLength(1);
  });
});
