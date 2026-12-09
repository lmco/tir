import { rmSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createError } from "h3";
import { DataTypes, type Sequelize } from "sequelize";
import { up as createAuditLog } from "../../../db/migrations/2026.12.02T00.00.00.AuditLog.js";
import { setAuditActor } from "../../../server/audit/audit";
import { auditLogger } from "../../../server/audit/auditLogger";
import { loadAuthConfig } from "../../../server/utils/config/authConfig";
import { AuditLog } from "../../../db/models/auditLog";
import { TirConfig } from "../../../db/models/tirConfig";
import { User } from "../../../db/models/user";

const db = await vi.hoisted(async () => {
  const { Sequelize } = await import("sequelize");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "tir-provider-audit-"));
  const oneConnectionLikeTheAppSqlitePool = { max: 1, min: 0, acquire: 2000, idle: 0 };
  const sequelize = new Sequelize({
    dialect: "sqlite",
    storage: join(dir, "providers.sqlite"),
    logging: false,
    pool: oneConnectionLikeTheAppSqlitePool,
  });
  const stampLikeTheAppHooks = (row: any) => {
    row.lastUpdate ??= "2026-12-08T00:00:00.000Z";
    row.creationDate ??= "2026-12-08T00:00:00.000Z";
  };
  sequelize.addHook("beforeValidate", stampLikeTheAppHooks);
  Object.assign(globalThis, {
    sequelize,
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
  });
  return { dir, sequelize: sequelize as Sequelize };
});

vi.mock("~/db/models", async () => ({
  AuditLog: (await import("../../../db/models/auditLog")).AuditLog,
  User: (await import("../../../db/models/user")).User,
}));
vi.mock("../../../server/audit/settings", () => ({
  auditSettings: () => ({ failurePolicy: "strict", trustedProxyDepth: 0, problems: [] }),
}));
vi.mock("~/server/auth/authServiceManager", () => ({
  getAuthServiceManager: () => ({ reload: () => Promise.resolve() }),
}));

const saveAuthSettings = (await import("../../../server/api/config/authSave.post")).default as any;

const CLIENT_SECRET = "keycloak-client-secret-value";
const BIND_PASSWORD = "GoodNewsEveryone";
const ADMIN = { id: 1, email: "admin@example.com" };

function save(body: Record<string, unknown>) {
  const event = {
    node: { req: { headers: {}, method: "POST", socket: { remoteAddress: "10.0.0.9" } } },
    path: "/api/config/authSave",
    body,
  } as any;
  vi.stubGlobal("requireAdmin", () => {
    setAuditActor(event, ADMIN, { id: "a".repeat(64), authMethod: "local" });
    return Promise.resolve();
  });
  return saveAuthSettings(event);
}

const oidc = (overrides: Record<string, unknown> = {}) => ({
  id: "oidc-1",
  label: "Keycloak",
  enable: true,
  url: "https://idp.example.com",
  clientId: "tir",
  sslInsecure: false,
  ...overrides,
});
const entries = async () =>
  (await AuditLog.findAll({ order: [["id", "ASC"]] })).map((entry) => entry.get({ plain: true }));
const everythingWritten = async () =>
  JSON.stringify([await entries(), vi.mocked(auditLogger.info).mock.calls]);
const entryCannotBeWritten = () =>
  vi.spyOn(AuditLog, "create").mockRejectedValue(new Error("disk full"));

beforeAll(async () => {
  const UserRole = db.sequelize.define("UserRole", { name: DataTypes.TEXT }, { timestamps: false });
  User.belongsTo(UserRole);
  await createAuditLog({ context: db.sequelize });
  await db.sequelize.sync();
  await UserRole.bulkCreate([{ name: "Admin" }, { name: "User" }]);
  await User.create({
    ...ADMIN,
    firstName: "A",
    lastName: "B",
    UserRoleId: 1,
    password: "hash",
  } as any);
  vi.stubGlobal("createError", createError);
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  await db.sequelize.query(`DELETE FROM "AuditLogs"`);
  await TirConfig.destroy({ where: {} });
});

afterAll(async () => {
  await db.sequelize.close();
  rmSync(db.dir, { recursive: true, force: true });
});

describe("saving the sign-in settings", () => {
  test("writes provider.create under the uid the save assigned, and never the secret", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });

    const { uid } = (await loadAuthConfig()).oidc[0];
    expect(await entries()).toMatchObject([
      {
        action: "provider.create",
        outcome: "success",
        actorUserId: ADMIN.id,
        targetType: "AuthProvider",
        targetId: uid,
        targetLabel: "Keycloak",
        detail: {
          kind: "oidc",
          id: "oidc-1",
          to: { url: "https://idp.example.com", clientId: "tir", enable: true },
          secretEntered: true,
        },
      },
    ]);
    expect(await everythingWritten()).not.toContain(CLIENT_SECRET);
  });

  test("writes provider.update with the old and new values and notes a secret entered again", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });
    const { uid } = (await loadAuthConfig()).oidc[0];

    await save({
      oidc: [oidc({ url: "https://other.example.com", secret: `${CLIENT_SECRET}-2` })],
    });

    expect((await entries())[1]).toMatchObject({
      action: "provider.update",
      targetId: uid,
      detail: {
        from: { url: "https://idp.example.com" },
        to: { url: "https://other.example.com" },
        secretEntered: true,
        secretRemoved: false,
      },
    });
    expect(await everythingWritten()).not.toContain(CLIENT_SECRET);
  });

  test("writes no entry for a provider that is sent back unchanged", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });

    await save({ oidc: [oidc({ secretSet: true })] });

    expect((await entries()).map((entry) => entry.action)).toEqual(["provider.create"]);
  });

  test("writes provider.delete under the uid the provider had", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });
    const { uid } = (await loadAuthConfig()).oidc[0];

    await save({ oidc: [] });

    expect((await entries())[1]).toMatchObject({
      action: "provider.delete",
      targetId: uid,
      targetLabel: "Keycloak",
      detail: { kind: "oidc", id: "oidc-1" },
    });
  });

  test("writes an LDAP provider without its bind password", async () => {
    await save({
      ldap: [
        {
          id: "ldap-1",
          label: "Directory",
          enable: true,
          url: "ldaps://ldap.example.com",
          bindDn: "cn=admin",
          password: BIND_PASSWORD,
        },
      ],
    });

    expect((await entries())[0]).toMatchObject({
      action: "provider.create",
      detail: { secretEntered: true },
    });
    expect(await everythingWritten()).not.toContain(BIND_PASSWORD);
  });

  test("writes a change to the local settings as provider.update on local", async () => {
    await save({ local: { passwordLength: 20 } });

    expect(await entries()).toMatchObject([
      {
        action: "provider.update",
        targetId: "local",
        detail: { from: { passwordLength: 15 }, to: { passwordLength: 20 } },
      },
    ]);
  });

  test("is refused, and saves nothing, when an entry cannot be written", async () => {
    entryCannotBeWritten();

    await expect(save({ oidc: [oidc({ secret: CLIENT_SECRET })] })).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(await TirConfig.count()).toBe(0);
  });

  test("that would leave no Admin able to sign in is refused and leaves a denied entry", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });

    await expect(save({ local: { enable: false } })).rejects.toMatchObject({ statusCode: 400 });

    expect((await loadAuthConfig()).local.enable).toBe(true);
    expect((await entries())[1]).toMatchObject({
      action: "provider.update",
      outcome: "denied",
      actorUserId: ADMIN.id,
      detail: { reason: "lockout guard", from: { local: true }, to: { local: false } },
    });
  });
});
