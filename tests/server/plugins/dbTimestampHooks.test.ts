import { DataTypes, Sequelize } from "sequelize";
import { Settings } from "luxon";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("~/db/env.js", () => ({ loadDotEnv: () => {}, dbDebugEnabled: () => false }));
vi.mock("~/db/umzug.js", () => {
  const nothingPending = () => ({
    pending: () => Promise.resolve([]),
    up: () => Promise.resolve([]),
  });
  return {
    createMigrator: nothingPending,
    createSeeder: nothingPending,
    normalizeMetaTableNames: () => Promise.resolve(),
  };
});
vi.mock("~/server/audit/settings", () => ({ auditSettings: () => ({ problems: [] }) }));

const NOW = new Date("2026-07-04T18:30:00.000Z");
const EARLIER = "2026-07-01T09:00:00.000-06:00";

const sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
const Widget = sequelize.define(
  "Widget",
  {
    name: DataTypes.TEXT,
    creationDate: { type: DataTypes.TEXT, allowNull: false },
    lastUpdate: { type: DataTypes.TEXT, allowNull: false },
  },
  { timestamps: false },
);

const stored = async () =>
  (await sequelize.query(`SELECT "creationDate", "lastUpdate" FROM "Widgets" ORDER BY id`))[0];

const addEarlierWidget = () =>
  sequelize.query(
    `INSERT INTO "Widgets" (name, "creationDate", "lastUpdate") VALUES ('old', :t, :t)`,
    { replacements: { t: EARLIER } },
  );

const serverZone = Settings.defaultZone;

beforeAll(async () => {
  Settings.defaultZone = "America/Denver";
  vi.stubGlobal("defineNitroPlugin", (plugin: unknown) => plugin);
  vi.stubGlobal("sequelize", sequelize);
  vi.stubGlobal("logger", { info: vi.fn(), error: vi.fn(), emerg: vi.fn(), alert: vi.fn() });
  const startDb = (await import("~/server/plugins/01_db"))
    .default as unknown as () => Promise<void>;
  await startDb();
  await sequelize.sync();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await Widget.destroy({ where: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  Settings.defaultZone = serverZone;
  vi.unstubAllGlobals();
  await sequelize.close();
});

describe("global timestamp hooks on a server in America/Denver", () => {
  test("create stamps creationDate and lastUpdate with the current UTC instant", async () => {
    await Widget.create({ name: "new" });

    expect(await stored()).toEqual([
      { creationDate: NOW.toISOString(), lastUpdate: NOW.toISOString() },
    ]);
  });

  test("save stamps lastUpdate with the current UTC instant and keeps creationDate", async () => {
    await addEarlierWidget();
    const widget = await Widget.findOne({ rejectOnEmpty: true });

    await widget.update({ name: "renamed" });

    expect(await stored()).toEqual([{ creationDate: EARLIER, lastUpdate: NOW.toISOString() }]);
  });

  test("bulk update stamps lastUpdate with the current UTC instant", async () => {
    await addEarlierWidget();

    await Widget.update({ name: "renamed", lastUpdate: EARLIER }, { where: {} });

    expect(await stored()).toEqual([{ creationDate: EARLIER, lastUpdate: NOW.toISOString() }]);
  });
});
