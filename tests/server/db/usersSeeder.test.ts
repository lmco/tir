import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { ADMIN, USER, UTC_ISO, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

type Seeder = typeof import("../../../db/seeders/2023.11.22T05.09.28.Users.js");
type LocalLoginModule = typeof import("../../../server/auth/localLogin");

const INIT_PASSWORD = "Seeded-Pass-1!";
const SECRET_KEY = "unit-test-pepper";
const SETTINGS = { secretKey: SECRET_KEY, available: { local: true } };

let db: IdentityDb;
let seeder: Seeder;
let localLogin: LocalLoginModule;

beforeAll(async () => {
  vi.stubEnv("INIT_PASSWORD", INIT_PASSWORD);
  vi.stubEnv("SECRET_KEY", SECRET_KEY);
  db = await openIdentityDb();
  seeder = await import("../../../db/seeders/2023.11.22T05.09.28.Users.js");
  localLogin = await import("../../../server/auth/localLogin");
  await seeder.up({ context: db.sequelize });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await db.close();
});

const signIn = (email: string, password = INIT_PASSWORD) =>
  db.inTransaction((transaction) =>
    localLogin.signInLocal({ email, password }, SETTINGS, transaction),
  );

describe("the Users seeder on a database that has the Identities table", () => {
  test("creates the two accounts, each with one local Identity", async () => {
    const users = await db.User.findAll({ order: [["id", "ASC"]] });
    expect(users.map((u) => [u.id, u.email, u.UserRoleId])).toEqual([
      [1, "admin@tir.local", ADMIN],
      [2, "user@tir.local", USER],
    ]);
    const identities = await db.Identity.findAll({ order: [["UserId", "ASC"]] });
    expect(identities.map((i) => [i.UserId, i.kind, i.placeholder])).toEqual([
      [1, "local", false],
      [2, "local", false],
    ]);
    expect(identities[0].secret).not.toBe(identities[1].secret);
    for (const identity of identities) {
      expect(identity.creationDate).toMatch(UTC_ISO);
      expect(identity.lastUpdate).toMatch(UTC_ISO);
    }
  });

  test("both accounts sign in with the initial password", async () => {
    expect(await signIn("admin@tir.local")).toMatchObject({ outcome: "signedIn" });
    expect(await signIn("user@tir.local")).toMatchObject({ outcome: "signedIn" });
    expect(await signIn("admin@tir.local", "Wrong-Pass-9!")).toMatchObject({
      reason: "wrongPassword",
    });
  });

  test("the next account gets an id after the seeded ones", async () => {
    const next = await db.addUser();
    expect(next.id).toBeGreaterThan(2);
  });

  test("down removes the accounts and their Identities", async () => {
    await seeder.down({ context: db.sequelize });
    expect(await db.User.count({ where: { id: [1, 2] } })).toBe(0);
    expect(await db.Identity.count()).toBe(0);
  });

  test("leaves no account when the Identities cannot be inserted, so the seed can run again", async () => {
    const queryInterface = db.sequelize.getQueryInterface();
    const bulkInsert = queryInterface.bulkInsert.bind(queryInterface);
    vi.spyOn(queryInterface, "bulkInsert").mockImplementation((table, ...rest) =>
      table === "Identities" ? Promise.reject(new Error("disk full")) : bulkInsert(table, ...rest),
    );

    await expect(seeder.up({ context: db.sequelize })).rejects.toThrow("disk full");
    expect(await db.User.count({ where: { id: [1, 2] } })).toBe(0);

    vi.restoreAllMocks();
    await seeder.up({ context: db.sequelize });
    expect(await db.Identity.count({ where: { UserId: [1, 2] } })).toBe(2);
  });
});
