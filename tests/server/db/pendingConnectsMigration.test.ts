import { afterAll, beforeAll, expect, test } from "vitest";
import { down } from "../../../db/migrations/2026.12.11T00.00.00.PendingConnects.js";
import { openIdentityDb, type IdentityDb } from "../helpers/identityDb";

let db: IdentityDb;

beforeAll(async () => {
  db = await openIdentityDb();
});

afterAll(() => db.close());

const tableExists = async () => {
  const tables = await db.sequelize.getQueryInterface().showAllTables();
  return tables.map(String).includes("PendingConnects");
};

test("up creates PendingConnects with TEXT columns, down drops it, up runs again", async () => {
  await db.addPendingConnectTable();
  expect(await tableExists()).toBe(true);
  const columns = await db.sequelize.getQueryInterface().describeTable("PendingConnects");
  const textColumns = Object.entries(columns)
    .filter(([name]) => !["UserId", "grantedRoleId"].includes(name))
    .map(([, column]) => column.type.toUpperCase());
  expect(new Set(textColumns)).toEqual(new Set(["TEXT"]));

  await down({ context: db.sequelize });
  expect(await tableExists()).toBe(false);

  await db.addPendingConnectTable();
  expect(await tableExists()).toBe(true);
});
