import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataTypes, Sequelize, type Transaction } from "sequelize";
import { vi } from "vitest";
import { createSequelize } from "../../../db/createSequelize.js";
import { up as createAuditLog } from "../../../db/migrations/2026.12.02T00.00.00.AuditLog.js";
import { up as createIdentities } from "../../../db/migrations/2026.12.10T12.00.00.Identities.js";
import { up as createPendingConnects } from "../../../db/migrations/2026.12.11T00.00.00.PendingConnects.js";
import { up as createConnectIntents } from "../../../db/migrations/2026.12.11T12.00.00.ConnectIntents.js";
import type { AuthConfig } from "../../../types/auth";

export const ADMIN = 1;
export const USER = 2;
export const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const POSTGRES_URL = process.env.IDENTITY_TEST_POSTGRES_URL;
const oneConnectionLikeTheAppSqlitePool = { max: 1, min: 0, acquire: 2000, idle: 0 };

const text = { type: DataTypes.TEXT };
const stamps = {
  lastUpdate: { type: DataTypes.TEXT, allowNull: false },
  creationDate: { type: DataTypes.TEXT, allowNull: false },
};
const serial = { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true };

const TABLES_BEFORE_THE_MIGRATION: Record<string, Record<string, any>> = {
  Users: {
    id: serial,
    firstName: { type: DataTypes.TEXT, allowNull: false },
    lastName: { type: DataTypes.TEXT, allowNull: false },
    email: { type: DataTypes.TEXT, allowNull: false, unique: true },
    password: text,
    organization: text,
    passwordChangedAt: text,
    forcePasswordChange: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    loginCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    lastLogin: text,
    creationMethod: { type: DataTypes.TEXT, allowNull: false, defaultValue: "local" },
    salt: text,
    ...stamps,
    UserRoleId: { type: DataTypes.INTEGER },
    TimezoneId: { type: DataTypes.INTEGER },
    ThemeId: { type: DataTypes.INTEGER },
  },
  TirConfigs: {
    id: serial,
    key: { type: DataTypes.TEXT, allowNull: false, unique: true },
    value: { type: DataTypes.TEXT, allowNull: false },
    ...stamps,
  },
  NotificationCategories: {
    id: serial,
    category: { type: DataTypes.TEXT, allowNull: false },
    ...stamps,
  },
  TirNotifications: {
    id: serial,
    NotificationCategoryId: { type: DataTypes.INTEGER, allowNull: false },
    message: { type: DataTypes.TEXT, allowNull: false },
    ...stamps,
  },
  TirNotifications_Users: {
    TirNotificationId: { type: DataTypes.INTEGER, primaryKey: true },
    UserId: { type: DataTypes.INTEGER, primaryKey: true },
    read: { type: DataTypes.BOOLEAN },
  },
};

function openSqlite() {
  const dir = mkdtempSync(join(tmpdir(), "tir-identities-"));
  const sequelize: Sequelize = createSequelize(
    { dialect: "sqlite", storage: join(dir, "identities.sqlite") },
    { logging: false, pool: oneConnectionLikeTheAppSqlitePool },
  );
  return { sequelize, remove: () => Promise.resolve(rmSync(dir, { recursive: true })) };
}

async function openPostgres(url: string) {
  const name = `identities_${randomBytes(6).toString("hex")}`;
  const server = new Sequelize(url, { logging: false });
  await server.query(`CREATE DATABASE "${name}"`);
  const target = new URL(url);
  target.pathname = `/${name}`;
  const sequelize = new Sequelize(target.toString(), { logging: false });
  const remove = async () => {
    await server.query(`DROP DATABASE "${name}"`);
    await server.close();
  };
  return { sequelize, remove };
}

export const openTestDatabase = () => (POSTGRES_URL ? openPostgres(POSTGRES_URL) : openSqlite());

async function migrate(sequelize: Sequelize) {
  const tables = sequelize.getQueryInterface();
  for (const [name, columns] of Object.entries(TABLES_BEFORE_THE_MIGRATION)) {
    await tables.createTable(name, columns);
  }
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  await createIdentities({ context: sequelize });
  log.mockRestore();
}

function blankMissingTimestampsLikeTheGlobalHook(sequelize: Sequelize) {
  sequelize.addHook("beforeValidate", (model) => {
    if (!model.dataValues.creationDate) model.dataValues.creationDate = "";
    if (!model.dataValues.lastUpdate) model.dataValues.lastUpdate = "";
  });
}

export async function openIdentityDb() {
  const { sequelize, remove } = await openTestDatabase();
  vi.stubGlobal("sequelize", sequelize);
  await migrate(sequelize);
  blankMissingTimestampsLikeTheGlobalHook(sequelize);
  const { AuditLog, ConnectIntent, Identity, PendingConnect, Session, Token, User, UserRole } =
    await import("../../../db/models");

  let nextUser = 0;
  const addUser = (fields: { email?: string; UserRoleId?: number } = {}) => {
    nextUser++;
    return User.create({
      firstName: "Test",
      lastName: `User ${nextUser}`,
      email: fields.email ?? `user${nextUser}@test`,
      UserRoleId: fields.UserRoleId ?? USER,
      TimezoneId: 1,
      creationDate: "2026-12-01T00:00:00.000-05:00",
      lastUpdate: "2026-12-01T00:00:00.000-05:00",
    });
  };

  return {
    sequelize,
    AuditLog,
    ConnectIntent,
    Identity,
    PendingConnect,
    Session,
    Token,
    User,
    UserRole,
    dialect: sequelize.getDialect(),
    addUser,
    inTransaction: <T>(work: (transaction: Transaction) => Promise<T>) =>
      sequelize.transaction(work),
    async addAuditAndSessionTables() {
      await createAuditLog({ context: sequelize });
      await Session.sync();
    },
    async addTokenTable() {
      await Token.sync();
    },
    async addConnectTables() {
      await createPendingConnects({ context: sequelize });
      await createConnectIntents({ context: sequelize });
    },
    async auditEntries() {
      const entries = await AuditLog.findAll({ order: [["id", "ASC"]] });
      return entries.map((entry) => entry.get({ plain: true }));
    },
    async clearAuditAndSessions() {
      await sequelize.query(`DELETE FROM "AuditLogs"`);
      await Session.destroy({ where: {} });
    },
    async clear() {
      await Identity.destroy({ where: {} });
      await User.destroy({ where: {} });
    },
    async close() {
      vi.unstubAllGlobals();
      await sequelize.close();
      await remove();
    },
  };
}

export type IdentityDb = Awaited<ReturnType<typeof openIdentityDb>>;

export async function previewedBind(db: IdentityDb, identityId: number, transaction?: Transaction) {
  const identity = await db.Identity.findByPk(identityId, { transaction });
  const boundAt = Date.parse(identity?.boundAt ?? "");
  const owned = await db.Identity.findAll({
    where: { UserId: identity?.UserId ?? -1 },
    attributes: ["id", "providerUid", "externalKey", "creationDate"],
    transaction,
  });
  return {
    providerUid: identity?.providerUid as string,
    externalKey: identity?.externalKey as string,
    boundAt: identity?.boundAt as string,
    addedSinceBind: owned
      .filter((other) => other.id !== identityId && Date.parse(other.creationDate) >= boundAt)
      .map(({ id, providerUid, externalKey }) => ({ id, providerUid, externalKey })),
  };
}

export async function untilALockIsAwaited(
  db: IdentityDb,
  { query = "%", stopWhen = () => false }: { query?: string; stopWhen?: () => boolean } = {},
) {
  const deadline = performance.now() + 3_000;
  while (!stopWhen()) {
    const [rows] = await db.sequelize.query(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE :query`,
      { replacements: { query } },
    );
    if ((rows as { waiting: number }[])[0].waiting > 0) return;
    if (performance.now() > deadline) throw new Error(`No query like ${query} waited on a lock`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function meetAtProviderCheck(db: IdentityDb) {
  const findAll = db.Identity.findAll.bind(db.Identity);
  let arrived = 0;
  let bothArrived!: () => void;
  const met = new Promise<void>((resolve) => (bothArrived = resolve));
  return vi.spyOn(db.Identity, "findAll").mockImplementation(async (options: any) => {
    const checksProviders = options?.attributes?.includes?.("pinnedProviderUids");
    if (checksProviders && options?.where?.UserId !== undefined) {
      arrived++;
      if (arrived === 2) bothArrived();
      if (arrived === 1 && db.dialect === "postgres") {
        await Promise.race([met, untilALockIsAwaited(db, { stopWhen: () => arrived > 1 })]);
      }
    }
    return findAll(options);
  });
}

export function authConfig(
  providers: { kind: "ldap" | "oidc" | "oauth"; uid: string; enable?: boolean }[],
  local = true,
): Partial<AuthConfig> {
  const of = (kind: string) =>
    providers
      .filter((p) => p.kind === kind)
      .map((p, i) => ({ id: String(i + 1), uid: p.uid, enable: p.enable ?? true }));
  return {
    local: { enable: local },
    ldap: of("ldap"),
    oidc: of("oidc"),
    oauth: of("oauth"),
  } as unknown as Partial<AuthConfig>;
}
