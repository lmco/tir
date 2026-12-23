import { Sequelize } from "sequelize";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  down,
  legacyFromPhc,
  phcFromLegacy,
  up,
  utcFromIsoWithZone,
} from "../../../db/migrations/2026.12.10T12.00.00.Identities.js";
import { parseLocalSecret, verifyLocalSecret } from "../../../server/auth/localSecret";
import { generateSalt, hashPassword } from "../../../server/utils/hash";

const SECRET_KEY = "unit-test-pepper";
const NOW = "2026-12-01T00:00:00.000Z";

const sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
const rows = async (sql: string) => (await sequelize.query(sql))[0] as Record<string, any>[];

const LEGACY_SCHEMA = [
  `CREATE TABLE "Users" (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE,
    password TEXT, salt TEXT, "creationMethod" TEXT NOT NULL DEFAULT 'local', "passwordChangedAt" TEXT,
    "UserRoleId" INTEGER)`,
  `CREATE TABLE "TirConfigs" (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE,
    value TEXT NOT NULL, "lastUpdate" TEXT NOT NULL, "creationDate" TEXT NOT NULL)`,
  `CREATE TABLE "NotificationCategories" (id INTEGER PRIMARY KEY, category TEXT NOT NULL,
    "lastUpdate" TEXT NOT NULL, "creationDate" TEXT NOT NULL)`,
  `CREATE TABLE "TirNotifications" (id INTEGER PRIMARY KEY AUTOINCREMENT,
    "NotificationCategoryId" INTEGER NOT NULL REFERENCES "NotificationCategories" (id) ON DELETE CASCADE,
    message TEXT NOT NULL, "lastUpdate" TEXT NOT NULL, "creationDate" TEXT NOT NULL)`,
  `CREATE TABLE "TirNotifications_Users" (
    "TirNotificationId" INTEGER REFERENCES "TirNotifications" (id) ON DELETE CASCADE,
    "UserId" INTEGER REFERENCES "Users" (id) ON DELETE CASCADE, read TINYINT(1),
    PRIMARY KEY ("TirNotificationId", "UserId"))`,
];

const CONFIG: Record<string, string> = {
  "auth:ldap:index": '["1"]',
  "auth:ldap:1:enable": "true",
  "auth:ldap:1:label": "Corp LDAP",
  "auth:ldap:1:uid": "uid-ldap",
  "auth:oidc:index": '["1","2","3"]',
  "auth:oidc:1:enable": "true",
  "auth:oidc:1:label": "Keycloak",
  "auth:oidc:1:uid": "uid-oidc-1",
  "auth:oidc:1:requireVerifiedEmail": "false",
  "auth:oidc:2:enable": "true",
  "auth:oidc:2:label": "Verified OIDC",
  "auth:oidc:3:enable": "false",
  "auth:oidc:3:uid": "uid-oidc-disabled",
  "auth:oauth:index": '["1"]',
  "auth:oauth:1:enable": "false",
  "auth:oauth:1:uid": "uid-oauth-disabled",
};

const stored = (password: string) => {
  const salt = generateSalt();
  return { password: hashPassword(password, salt, SECRET_KEY), salt };
};

const USERS = [
  { email: "admin@test", creationMethod: "local", ...stored("Admin-Pass-1!"), role: 1 },
  {
    email: "local@test",
    creationMethod: "local",
    ...stored("Local-Pass-2!"),
    passwordChangedAt: "2026-10-01T10:00:00.000-04:00",
  },
  { email: "ldap@test", creationMethod: "ldap" },
  { email: "oidc@test", creationMethod: "oidc" },
  {
    email: "switched@test",
    creationMethod: "oidc",
    ...stored("Fallback-Pass-3!"),
    passwordChangedAt: "last Tuesday",
  },
  { email: "oauth@test", creationMethod: "oauth" },
  { email: "nopassword@test", creationMethod: "local" },
  {
    email: "unreadable@test",
    creationMethod: "ldap",
    ...stored("x"),
    password: "$2b$10$notpbkdf2",
  },
  { email: "nosalt@test", creationMethod: "local", ...stored("Unsalted-Pass-4!"), salt: null },
];

const NO_PASSWORD = { password: null, salt: null };

const authColumns = () =>
  rows(
    `SELECT email, password, salt, "creationMethod", "passwordChangedAt" FROM "Users" ORDER BY id`,
  );

const identitiesOf = (email: string) =>
  rows(
    `SELECT i.* FROM "Identities" i JOIN "Users" u ON u.id = i."UserId"
     WHERE u.email = '${email}' ORDER BY i.id`,
  );

let before: Record<string, any>[];
let logged: string[];
let loggedByDown: string[];

beforeAll(async () => {
  for (const statement of LEGACY_SCHEMA) await sequelize.query(statement);
  for (const [key, value] of Object.entries(CONFIG)) {
    await sequelize.query(
      `INSERT INTO "TirConfigs" (key, value, "lastUpdate", "creationDate") VALUES (:key, :value, :now, :now)`,
      { replacements: { key, value, now: NOW } },
    );
  }
  for (const user of USERS) {
    await sequelize.query(
      `INSERT INTO "Users" (email, password, salt, "creationMethod", "passwordChangedAt", "UserRoleId")
       VALUES (:email, :password, :salt, :creationMethod, :passwordChangedAt, :role)`,
      { replacements: { password: null, salt: null, passwordChangedAt: null, role: 2, ...user } },
    );
  }
  before = await authColumns();

  logged = [];
  const capture = (line: unknown) => {
    logged.push(String(line));
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  await up({ context: sequelize });
});

afterAll(async () => {
  vi.restoreAllMocks();
  await sequelize.close();
});

describe("the migration's PHC re-encoding", () => {
  const { password, salt } = stored("Some-Pass-9!");

  test("verifies through verifyLocalSecret with the original password", () => {
    const secret = phcFromLegacy(password, salt)!;
    expect(parseLocalSecret(secret)).not.toBeNull();
    expect(verifyLocalSecret("Some-Pass-9!", secret, SECRET_KEY)).toBe(true);
    expect(verifyLocalSecret("Some-Pass-9", secret, SECRET_KEY)).toBe(false);
  });

  test("decodes back to the exact stored hash and salt", () => {
    expect(legacyFromPhc(phcFromLegacy(password, salt))).toEqual({ password, salt });
  });

  test("carries nothing over without a salt or from a hash in another format", () => {
    expect(phcFromLegacy(password, null)).toBeNull();
    expect(phcFromLegacy(null, salt)).toBeNull();
    expect(phcFromLegacy("$2b$10$notpbkdf2", salt)).toBeNull();
  });
});

describe("the migration's UTC conversion", () => {
  test("turns a time with an offset into the same instant ending in Z", () => {
    expect(utcFromIsoWithZone("2026-10-01T10:00:00.000-04:00")).toBe("2026-10-01T14:00:00.000Z");
    expect(utcFromIsoWithZone("2026-01-01T00:30:00.000+05:30")).toBe("2025-12-31T19:00:00.000Z");
    expect(utcFromIsoWithZone("2026-10-01T23:59:59-04:00")).toBe("2026-10-02T03:59:59.000Z");
  });

  test("keeps a UTC time as it is", () => {
    expect(utcFromIsoWithZone("2026-10-01T14:00:00.000Z")).toBe("2026-10-01T14:00:00.000Z");
  });

  test("carries nothing over from a time with no zone, since the server zone would decide the instant", () => {
    expect(utcFromIsoWithZone("2026-10-01T10:00:00.000")).toBeNull();
    expect(utcFromIsoWithZone("2026-10-01 10:00:00")).toBeNull();
    expect(utcFromIsoWithZone("2026-10-01")).toBeNull();
  });

  test("carries nothing over from a value that is not a time", () => {
    const notTimes = [
      "last Tuesday",
      "",
      "2026-13-45T99:00:00.000Z",
      null,
      undefined,
      1764547200000,
    ];
    for (const value of notTimes) {
      expect(utcFromIsoWithZone(value)).toBeNull();
    }
  });
});

describe("up", () => {
  test("gives every User with a stored password a local Identity that verifies", async () => {
    for (const [email, password] of [
      ["admin@test", "Admin-Pass-1!"],
      ["local@test", "Local-Pass-2!"],
      ["switched@test", "Fallback-Pass-3!"],
    ]) {
      const local = (await identitiesOf(email)).filter((identity) => identity.kind === "local");
      expect(local).toHaveLength(1);
      expect(verifyLocalSecret(password, local[0].secret, SECRET_KEY)).toBe(true);
    }
  });

  test("moves passwordChangedAt onto the local Identity as the same instant in UTC", async () => {
    const [local] = await identitiesOf("local@test");
    expect(local.passwordChangedAt).toBe("2026-10-01T14:00:00.000Z");
  });

  test("leaves passwordChangedAt empty when the account had none", async () => {
    const [local] = await identitiesOf("admin@test");
    expect(local.passwordChangedAt).toBeNull();
  });

  test("keeps the password and drops a passwordChangedAt it cannot read, and logs the account", async () => {
    const local = (await identitiesOf("switched@test")).find(({ kind }) => kind === "local")!;
    expect(local.passwordChangedAt).toBeNull();
    expect(verifyLocalSecret("Fallback-Pass-3!", local.secret, SECRET_KEY)).toBe(true);
    const flagged = logged.filter((line) => line.includes("password change date that is not"));
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toContain("switched@test");
    expect(flagged[0]).not.toContain("last Tuesday");
  });

  test("writes every timestamp of every Identity in UTC ending in Z", async () => {
    const identities = await rows(`SELECT * FROM "Identities"`);
    for (const identity of identities) {
      for (const column of ["creationDate", "lastUpdate"]) {
        expect(identity[column]).toBe(new Date(identity[column]).toISOString());
      }
      for (const column of ["passwordChangedAt", "boundAt", "lastLogin"]) {
        if (identity[column] !== null) expect(identity[column]).toMatch(/Z$/);
      }
    }
  });

  test("gives an external account an unbound placeholder holding its email", async () => {
    const [placeholder] = await identitiesOf("ldap@test");
    expect(placeholder).toMatchObject({
      kind: "ldap",
      placeholder: 1,
      placeholderEmail: "ldap@test",
      providerUid: null,
      externalKey: null,
      secret: null,
    });
    expect(JSON.parse(placeholder.pinnedProviderUids)).toEqual(["uid-ldap"]);
  });

  test("pins to every enabled provider of the method and to no disabled one", async () => {
    const [placeholder] = await identitiesOf("oidc@test");
    const pinned = JSON.parse(placeholder.pinnedProviderUids);
    expect(pinned).toHaveLength(2);
    expect(pinned).toContain("uid-oidc-1");
    expect(pinned).not.toContain("uid-oidc-disabled");
  });

  test("gives a provider without an identifier one before pinning to it", async () => {
    const [uid] = await rows(`SELECT value FROM "TirConfigs" WHERE key = 'auth:oidc:2:uid'`);
    const [placeholder] = await identitiesOf("oidc@test");
    expect(JSON.parse(placeholder.pinnedProviderUids)).toContain(uid.value);
  });

  test("keeps a switched account's fallback password as a local Identity beside its placeholder", async () => {
    const kinds = (await identitiesOf("switched@test")).map((identity) => identity.kind);
    expect(kinds.sort()).toEqual(["local", "oidc"]);
  });

  test("creates no Identity when the method has no enabled provider or a Local account has no password", async () => {
    expect(await identitiesOf("oauth@test")).toEqual([]);
    expect(await identitiesOf("nopassword@test")).toEqual([]);
  });

  test("carries no unreadable password over, with or without a placeholder", async () => {
    expect((await identitiesOf("unreadable@test")).map((identity) => identity.kind)).toEqual([
      "ldap",
    ]);
    expect(await identitiesOf("nosalt@test")).toEqual([]);
  });

  test("logs every account whose password it dropped, and no other", () => {
    const dropped = logged.filter((line) => line.includes("was not carried over and the account"));
    expect(dropped).toHaveLength(2);
    expect(dropped.some((line) => line.includes("unreadable@test"))).toBe(true);
    expect(dropped.some((line) => line.includes("nosalt@test"))).toBe(true);
  });

  test("logs every account it leaves with no Identity", () => {
    expect(logged.some((line) => /oauth@test.*oauth has no enabled provider/.test(line))).toBe(
      true,
    );
    expect(logged.some((line) => /nopassword@test.*no stored password/.test(line))).toBe(true);
    expect(logged.some((line) => /nosalt@test has no Identity/.test(line))).toBe(true);
    expect(logged.some((line) => /unreadable@test has no Identity/.test(line))).toBe(false);
  });

  test("logs every pinned provider that is LDAP or has verified email off, and no other", () => {
    const flagged = logged.filter((line) => line.includes("has not verified"));
    expect(flagged).toHaveLength(2);
    expect(flagged.some((line) => line.includes('"Corp LDAP"'))).toBe(true);
    expect(flagged.some((line) => line.includes('"Keycloak"'))).toBe(true);
  });

  test("puts no secret, hash or salt in the log", () => {
    const text = logged.join("\n");
    expect(text).not.toContain("pbkdf2");
    for (const user of before) {
      if (user.password) expect(text).not.toContain(user.password);
      if (user.salt) expect(text).not.toContain(user.salt);
    }
  });

  test("sends the Admins one notification naming the accounts and providers", async () => {
    const notifications = await rows(`SELECT id, message FROM "TirNotifications"`);
    expect(notifications).toHaveLength(1);
    const { message } = notifications[0];
    for (const name of ["oauth@test", "nopassword@test", "Corp LDAP", "Keycloak"]) {
      expect(message).toContain(name);
    }
    const [, droppedList] = message.split("no password to fall back on until one is set: ");
    expect(droppedList.startsWith("unreadable@test, nosalt@test.")).toBe(true);
    const recipients = await rows(
      `SELECT u.email FROM "TirNotifications_Users" n JOIN "Users" u ON u.id = n."UserId"`,
    );
    expect(recipients).toEqual([{ email: "admin@test" }]);
  });

  test("drops the credential columns from Users", async () => {
    const columns = await sequelize.getQueryInterface().describeTable("Users");
    expect(Object.keys(columns).sort()).toEqual(["UserRoleId", "email", "id"]);
  });

  test("the Identity model reads the rows it wrote", async () => {
    vi.stubGlobal("sequelize", sequelize);
    const { Identity } = await import("../../../db/models/identity");
    const placeholders = await Identity.findAll({ where: { placeholder: true, kind: "oidc" } });
    expect(placeholders).toHaveLength(2);
    expect(placeholders[0].pinnedProviderUids).toContain("uid-oidc-1");
    expect(placeholders[0].rejectedKeys).toEqual([]);

    const rejected = { providerUid: "uid-oidc-1", externalKey: "sub-wrong" };
    placeholders[0].rejectedKeys = [rejected];
    await placeholders[0].save();
    const reloaded = await Identity.findByPk(placeholders[0].id);
    expect(reloaded!.rejectedKeys).toEqual([rejected]);
  });
});

describe("down", () => {
  test("restores the credential columns of every account that held an Identity", async () => {
    const loggedByUp = logged.length;
    await down({ context: sequelize });
    loggedByDown = logged.slice(loggedByUp);
    const after = await authColumns();
    const methodLost = ["oauth@test"];
    const passwordLost = ["unreadable@test", "nosalt@test"];
    const changeDateRestored: Record<string, string | null> = {
      "local@test": "2026-10-01T14:00:00.000Z",
      "switched@test": null,
    };
    for (const original of before) {
      const restored = after.find((user) => user.email === original.email)!;
      const expected = { ...original };
      if (methodLost.includes(original.email)) expected.creationMethod = "local";
      if (passwordLost.includes(original.email)) Object.assign(expected, NO_PASSWORD);
      if (original.email in changeDateRestored) {
        expected.passwordChangedAt = changeDateRestored[original.email];
      }
      expect(restored).toEqual(expected);
    }
  });

  test("logs every account with no Identity as restored as Local with no password", () => {
    const flagged = loggedByDown.filter((line) => line.includes("has no Identity. It is restored"));
    expect(flagged).toHaveLength(3);
    for (const email of ["oauth@test", "nopassword@test", "nosalt@test"]) {
      expect(flagged.some((line) => line.includes(`Account ${email} `))).toBe(true);
    }
  });

  test("logs one count of the accounts with no local Identity and names none of them", () => {
    const summary = loggedByDown.filter((line) => line.includes("but no local one"));
    expect(summary).toHaveLength(1);
    expect(summary[0]).toContain("] 3 account(s) have an Identity but no local one.");
    expect(summary[0]).toContain("any of them held before the upgrade is not recoverable");
    for (const email of ["unreadable@test", "ldap@test", "oidc@test"]) {
      expect(loggedByDown.some((line) => line.includes(email))).toBe(false);
    }
  });

  test("logs nothing about an account it restores from a local Identity", () => {
    for (const email of ["admin@test", "local@test", "switched@test"]) {
      expect(loggedByDown.some((line) => line.includes(email))).toBe(false);
    }
  });

  test("logs an account whose secret the previous version cannot read", async () => {
    await up({ context: sequelize });
    await sequelize.query(
      `UPDATE "Identities" SET secret = '$argon2id$v=19$m=65536$c2FsdA$aGFzaA' WHERE "UserId" =
        (SELECT id FROM "Users" WHERE email = 'local@test') AND kind = 'local'`,
    );
    const loggedBefore = logged.length;
    await down({ context: sequelize });
    const lines = logged.slice(loggedBefore).filter((line) => line.includes("local@test"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("has a password the previous version cannot read");
    expect(lines[0]).not.toContain("argon2id");
  });

  test("removes the table, the notification and its category", async () => {
    const tables = await sequelize.getQueryInterface().showAllTables();
    expect(tables).not.toContain("Identities");
    expect(await rows(`SELECT id FROM "TirNotifications"`)).toEqual([]);
    expect(await rows(`SELECT id FROM "NotificationCategories"`)).toEqual([]);
  });

  test("can be followed by up again", async () => {
    await up({ context: sequelize });
    expect(await rows(`SELECT id FROM "Identities"`)).toHaveLength(6);
    expect(await identitiesOf("local@test")).toEqual([]);
  });

  test("logs no count when every account with an Identity has a local one", async () => {
    await sequelize.query(`DELETE FROM "Identities" WHERE kind <> 'local'`);
    const loggedBefore = logged.length;
    await down({ context: sequelize });
    const lines = logged.slice(loggedBefore);
    expect(lines.some((line) => line.includes("but no local one"))).toBe(false);
    expect(lines.some((line) => line.includes("has no Identity. It is restored"))).toBe(true);
  });
});
