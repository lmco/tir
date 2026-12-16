import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { down } from "../../../db/migrations/2026.12.11T00.00.00.PendingConnects.js";
import { down as downIntents } from "../../../db/migrations/2026.12.11T12.00.00.ConnectIntents.js";
import { openIdentityDb, type IdentityDb } from "../helpers/identityDb";

let db: IdentityDb;

beforeAll(async () => {
  db = await openIdentityDb();
});

beforeEach(async () => {
  const tables = db.sequelize.getQueryInterface();
  await tables.dropTable("ConnectIntents");
  await tables.dropTable("PendingConnects");
});

afterAll(() => db.close());

const tableExists = async (name: string) => {
  const tables = await db.sequelize.getQueryInterface().showAllTables();
  return tables.map(String).includes(name);
};

const columnsOf = (table: string) => db.sequelize.getQueryInterface().describeTable(table);

const typesOutside = (columns: Record<string, { type: string }>, notText: string[]) =>
  new Set(
    Object.entries(columns)
      .filter(([name]) => !notText.includes(name))
      .map(([, column]) => column.type.toUpperCase()),
  );

test("up creates both tables with TEXT columns, down removes them, up runs again", async () => {
  await db.addConnectTables();
  expect(await tableExists("PendingConnects")).toBe(true);
  expect(await tableExists("ConnectIntents")).toBe(true);
  const pending = await columnsOf("PendingConnects");
  expect(Object.keys(pending)).toEqual(
    expect.arrayContaining(["purpose", "sessionHash", "emailVerified"]),
  );
  expect(typesOutside(pending, ["UserId", "grantedRoleId", "emailVerified"])).toEqual(
    new Set(["TEXT"]),
  );
  expect(typesOutside(await columnsOf("ConnectIntents"), ["UserId"])).toEqual(new Set(["TEXT"]));

  await downIntents({ context: db.sequelize });
  expect(await tableExists("ConnectIntents")).toBe(false);
  expect(Object.keys(await columnsOf("PendingConnects"))).not.toContain("purpose");

  await down({ context: db.sequelize });
  expect(await tableExists("PendingConnects")).toBe(false);

  await db.addConnectTables();
  expect(await tableExists("PendingConnects")).toBe(true);
  expect(await tableExists("ConnectIntents")).toBe(true);
});

test("a hold written before the profile connect existed is a sign-in hold", async () => {
  await db.addConnectTables();
  const ann = await db.addUser({ email: "ann@test" });
  await db.sequelize.query(
    `INSERT INTO "PendingConnects" ("id", "UserId", "kind", "providerUid", "externalKey", "email",
      "expiresAt", "lastUpdate", "creationDate")
     VALUES ('held', ${ann.id}, 'oidc', 'uid', 'sub', 'ann@test', 'x', 'x', 'x')`,
  );
  const held = await db.PendingConnect.findByPk("held");
  expect(held?.purpose).toBe("signIn");
});
