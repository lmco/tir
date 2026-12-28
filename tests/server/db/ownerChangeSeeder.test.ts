import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QueryTypes, Sequelize } from "sequelize";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createMigrator, createSeeder } from "../../../db/umzug.js";

const NOW = "2026-12-01T00:00:00.000Z";
const dir = mkdtempSync(join(tmpdir(), "tir-owner-change-"));
const sequelize = new Sequelize({
  dialect: "sqlite",
  storage: join(dir, "seeded.sqlite"),
  logging: false,
});
const select = (sql: string) =>
  sequelize.query<Record<string, any>>(sql, { type: QueryTypes.SELECT });

beforeAll(async () => {
  vi.stubEnv("INIT_PASSWORD", "unit-test-password");
  vi.stubEnv("SECRET_KEY", "unit-test-pepper");
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await createMigrator(sequelize).up();
    for (const table of ["Boundaries", "Tiers"]) {
      await sequelize.query(
        `ALTER TABLE "${table}" ADD COLUMN "addedLater" TEXT NOT NULL DEFAULT 'by default'`,
      );
    }
    await sequelize.query(
      `INSERT INTO "Tiers" ("name", "lastUpdate", "creationDate", "addedLater")
       VALUES ('Company', '${NOW}', '${NOW}', 'company value')`,
    );
    await sequelize.query(
      `INSERT INTO "PolicyDocuments" ("title", "version", "lastUpdate", "creationDate")
       VALUES ('Document', '5', '${NOW}', '${NOW}')`,
    );
    await sequelize.query(
      `INSERT INTO "Boundaries" ("name", "lastUpdate", "creationDate", "TierId", "PolicyDocumentId", "addedLater")
       VALUES ('Boundary', '${NOW}', '${NOW}', 1, 1, 'boundary value')`,
    );
    await createSeeder(sequelize).up({ to: "2024.04.23T20.37.14.OwnerChange.js" });
  } finally {
    log.mockRestore();
  }
}, 60_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await sequelize.close();
  rmSync(dir, { recursive: true });
});

test.each([
  ["Boundaries", "boundary value"],
  ["Tiers", "company value"],
])("the SQLite rebuild of %s keeps a column added by a later migration", async (table, value) => {
  const columns = await sequelize.getQueryInterface().describeTable(table);

  expect(columns).not.toHaveProperty("ownerId");
  expect(columns.addedLater).toMatchObject({ allowNull: false, defaultValue: "by default" });
  expect(await select(`SELECT "addedLater" FROM "${table}"`)).toEqual([{ addedLater: value }]);
});
