import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createError, getCookie, getRequestHeader } from "h3";
import { DatabaseError, type Sequelize, type Transaction } from "sequelize";
import { createMigrator } from "../../../db/umzug.js";
import { UTC_ISO, openTestDatabase } from "../helpers/identityDb";

const OWNER = 1;
const CO_OWNER = 2;
const EDITOR = 3;
const REVIEWER = 4;
const ADMIN = 1;
const USER = 2;
const SUPPLEMENTAL_MIGRATION = "2026.12.31T12.00.00.BoundaryStigs.js";

vi.mock("../../../server/audit/settings", () => ({
  auditSettings: () => ({ failurePolicy: "strict", trustedProxyDepth: 0, problems: [] }),
}));

type Models = typeof import("../../../db/models");
type User = import("../../../db/models").User;
type Stig = import("../../../db/models").Stig;
type Boundary = import("../../../db/models").Boundary;

let sequelize: Sequelize;
let removeDatabase: () => Promise<void>;
let models: Models;
let auditLogger: typeof import("../../../server/audit/auditLogger").auditLogger;
let list: any;
let attach: any;
let detach: any;
let deleteLibrary: any;

let boundary: Boundary;
let otherBoundary: Boundary;
let companyId: number;
let baselineStig: Stig;
let deprecatedStig: Stig;
let secondDeprecatedStig: Stig;
let people: Record<"owner" | "coOwner" | "editor" | "reviewer" | "outsider" | "admin", User>;
let baselineLibraryId: number;
let oldLibraryId: number;
let aliasCount = 0;

const migrator = () => createMigrator(sequelize);

function stampLikeTheAppHooks(row: any) {
  const now = new Date().toISOString();
  row.dataValues.creationDate ||= now;
  row.dataValues.lastUpdate ||= now;
}

beforeAll(async () => {
  ({ sequelize, remove: removeDatabase } = await openTestDatabase());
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
    createError,
    getCookie,
    getRequestHeader,
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    useRuntimeConfig: () => ({ secret_key: "test-secret" }),
    logSequelizeError: vi.fn(),
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  await migrator().up();
  log.mockRestore();
  sequelize.addHook("beforeValidate", stampLikeTheAppHooks);

  models = await import("../../../db/models");
  ({ auditLogger } = await import("../../../server/audit/auditLogger"));
  const { userCheck } = await import("../../../server/utils/permissionCheck");
  Object.assign(globalThis, { userCheck });
  const routes = "../../../server/api/boundaries/[boundaryId]/supplementalStigs";
  list = (await import(`${routes}/index.get`)).default;
  attach = (await import(`${routes}/index.post`)).default;
  detach = (await import(`${routes}/[stigId].delete`)).default;
  deleteLibrary = (await import("../../../server/api/stigLibrary/[id]/index.delete")).default;

  for (const name of ["Admin", "User"]) await models.UserRole.create({ name } as any);
  for (const name of ["Owner", "Co-owner", "Editor", "Reviewer"]) {
    await models.BoundaryRole.create({ name } as any);
    await models.TierRole.create({ name } as any);
  }
}, 60_000);

afterAll(async () => {
  await sequelize.close();
  await removeDatabase();
});

const stig = (stigid: string, stigRelease = 12) =>
  models.Stig.create({
    dc: "",
    xsi: "",
    cpe: "",
    xhtml: "",
    dsig: "",
    schemaLocation: "",
    stigid,
    lang: "en",
    xmlns: "",
    status: "accepted",
    title: `${stigid} title`,
    version: "1",
    stigRelease,
    stigDate: "2026-01-01",
    filename: `${stigid}-${stigRelease}.xml`,
  } as any);

const alias = (from: string, identifier: string) =>
  models.StigAlias.create({ id: ++aliasCount, alias: from, identifier } as any);

const library = (filename: string, stigs: Stig[]) =>
  models.StigLibrary.create({ filename, hash: filename, labelSource: "manual" } as any).then(
    async (created) => {
      await models.StigLibrary_Stig.bulkCreate(
        stigs.map(({ id }) => ({ StigLibraryId: created.id, StigId: id })),
      );
      return created;
    },
  );

const person = (name: string, UserRoleId = USER) =>
  models.User.create({
    firstName: name,
    lastName: "Test",
    email: `${name}@test`,
    UserRoleId,
  } as any);

async function boundaryNamed(name: string, StigLibraryId: number, TierId: number) {
  const policy = await models.PolicyDocument.create({
    title: `${name} policy`,
    version: "5",
  } as any);
  return models.Boundary.create({
    name,
    StigLibraryId,
    TierId,
    PolicyDocumentId: policy.id,
  } as any);
}

const member = (user: User, BoundaryRoleId: number, of = boundary) =>
  models.Boundary_User.create({ UserId: user.id, BoundaryId: of.id, BoundaryRoleId } as any);

async function systemUsing(used: Stig, inBoundary = boundary) {
  const system = await models.System.create({
    name: `host-${used.id}-${inBoundary.id}`,
    BoundaryId: inBoundary.id,
  } as any);
  await models.Stig_System.create({ StigId: used.id, SystemId: system.id } as any);
  return system;
}

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  for (const table of [
    "AuditLogs",
    "Boundary_Stigs",
    "Stig_Systems",
    "Systems",
    "Boundary_Users",
    "Boundaries",
    "PolicyDocuments",
    "Tier_Users",
    "Tiers",
    "StigLibrary_Stigs",
    "StigLibraries",
    "Stigs",
    "StigAliases",
    "Sessions",
    "Users",
  ]) {
    await sequelize.query(`DELETE FROM "${table}"`);
  }

  baselineStig = await stig("RHEL_9_STIG");
  deprecatedStig = await stig("RHEL_7_STIG");
  secondDeprecatedStig = await stig("Windows_2012_STIG");
  baselineLibraryId = (await library("2026-Q4.zip", [baselineStig])).id;
  oldLibraryId = (await library("2025-Q4.zip", [deprecatedStig, secondDeprecatedStig])).id;
  companyId = (await models.Tier.create({ name: "Company" } as any)).id;
  boundary = await boundaryNamed("Enclave A", baselineLibraryId, companyId);
  otherBoundary = await boundaryNamed("Enclave B", baselineLibraryId, companyId);

  people = {
    owner: await person("owner"),
    coOwner: await person("coowner"),
    editor: await person("editor"),
    reviewer: await person("reviewer"),
    outsider: await person("outsider"),
    admin: await person("admin", ADMIN),
  };
  await member(people.owner, OWNER);
  await member(people.coOwner, CO_OWNER);
  await member(people.editor, EDITOR);
  await member(people.reviewer, REVIEWER);
  await member(people.outsider, OWNER, otherBoundary);
});

type RequestParts = { body?: unknown; params?: Record<string, unknown> };

async function requestBy(user: User | null, { body, params }: RequestParts = {}) {
  const headers: Record<string, string> = { "user-agent": "vitest" };
  if (user) {
    const id = `session-of-${user.id}`.padEnd(64, "0");
    await models.Session.findOrCreate({
      where: { id },
      defaults: {
        id,
        UserId: user.id,
        authMethod: "local",
        loginTime: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      } as any,
    });
    headers.cookie = `tirsession=${id}`;
  }
  return {
    node: { req: { headers, method: "POST", socket: { remoteAddress: "10.0.0.9" } } },
    path: "/api/boundaries/1/supplementalStigs",
    context: { params: { boundaryId: String(boundary.id), ...params }, requestId: "req-1" },
    body,
  } as any;
}

const attachBy = async (user: User | null, used: Stig, reason = "Exemption 42", to = boundary) =>
  attach(
    await requestBy(user, {
      params: { boundaryId: String(to.id) },
      body: { stigId: used.id, reason },
    }),
  );
const detachBy = async (user: User | null, used: Stig) =>
  detach(await requestBy(user, { params: { stigId: String(used.id) } }));
const listBy = async (user: User | null) => list(await requestBy(user));

const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (error) => error.statusCode as number,
  );
const attachments = async () =>
  (await models.Boundary_Stig.findAll({ order: [["StigId", "ASC"]] })).map((row) =>
    row.get({ plain: true }),
  );
const auditEntries = async () =>
  (await models.AuditLog.findAll({ order: [["id", "ASC"]] })).map((row) =>
    row.get({ plain: true }),
  );

describe("the Boundary_Stigs migration", () => {
  test("creates the table, removes it on the way down and runs again", async () => {
    const tables = sequelize.getQueryInterface();
    const columns = await tables.describeTable("Boundary_Stigs");
    expect(Object.keys(columns).sort()).toEqual(
      ["BoundaryId", "StigId", "addedBy", "creationDate", "lastUpdate", "reason"].sort(),
    );
    expect(columns.reason).toMatchObject({ type: "TEXT", allowNull: false });
    expect(columns.addedBy.allowNull).toBe(true);

    await migrator().down({ to: SUPPLEMENTAL_MIGRATION });
    expect((await tables.showAllTables()).map(String)).not.toContain("Boundary_Stigs");

    await migrator().up();
    expect((await tables.showAllTables()).map(String)).toContain("Boundary_Stigs");
  });
});

describe("attaching a supplemental STIG", () => {
  test("an Owner attaches a STIG from outside the baseline with a reason", async () => {
    const attached = await attachBy(people.owner, deprecatedStig, "  Exemption 42  ");

    expect(attached).toMatchObject({
      stigId: deprecatedStig.id,
      stigid: "RHEL_7_STIG",
      version: "1",
      stigRelease: 12,
      reason: "Exemption 42",
      addedBy: { id: people.owner.id, email: "owner@test" },
    });
    expect(await attachments()).toMatchObject([
      {
        BoundaryId: boundary.id,
        StigId: deprecatedStig.id,
        reason: "Exemption 42",
        addedBy: people.owner.id,
        creationDate: expect.stringMatching(UTC_ISO),
        lastUpdate: expect.stringMatching(UTC_ISO),
      },
    ]);
  });

  test("a Co-owner can attach too", async () => {
    expect(await statusOf(attachBy(people.coOwner, deprecatedStig))).toBe(200);
  });

  test("writes boundary.stig.attach naming the boundary, the STIG and the reason", async () => {
    await attachBy(people.owner, deprecatedStig);

    expect(await auditEntries()).toMatchObject([
      {
        action: "boundary.stig.attach",
        outcome: "success",
        actorUserId: people.owner.id,
        targetType: "Boundary",
        targetId: String(boundary.id),
        targetLabel: "Enclave A",
        detail: {
          stigId: deprecatedStig.id,
          stigid: "RHEL_7_STIG",
          version: "1",
          stigRelease: 12,
          reason: "Exemption 42",
        },
      },
    ]);
  });

  test("refuses a STIG that is in the baseline library", async () => {
    expect(await statusOf(attachBy(people.owner, baselineStig))).toBe(409);
    expect(await attachments()).toEqual([]);
  });

  test("refuses another release of a product the baseline has and names that release", async () => {
    const olderRelease = await stig("RHEL_9_STIG", 3);

    const refused = await attachBy(people.owner, olderRelease).catch((error) => error);

    expect(refused.statusCode).toBe(409);
    expect(refused.data.message).toBe(
      "The boundary's baseline library already has RHEL_9_STIG version 1 release 12.",
    );
    expect(await attachments()).toEqual([]);
    expect(await auditEntries()).toEqual([]);
  });

  test("refuses a product the baseline has under the name its alias resolves to", async () => {
    const unified = await stig("MOZ_Firefox_STIG", 6);
    await models.StigLibrary_Stig.create({ StigLibraryId: baselineLibraryId, StigId: unified.id });
    await alias("MOZ_Firefox_Windows", "MOZ_Firefox_STIG");
    const windowsOnly = await stig("MOZ_Firefox_Windows", 4);

    const refused = await attachBy(people.owner, windowsOnly).catch((error) => error);

    expect(refused.statusCode).toBe(409);
    expect(refused.data.message).toContain("MOZ_Firefox_STIG version 1 release 6");
  });

  test("refuses the name an alias resolves to when the baseline has the alias", async () => {
    const windowsOnly = await stig("MOZ_Firefox_Windows", 4);
    await models.StigLibrary_Stig.create({
      StigLibraryId: baselineLibraryId,
      StigId: windowsOnly.id,
    });
    await alias("MOZ_Firefox_Windows", "MOZ_Firefox_STIG");
    const unified = await stig("MOZ_Firefox_STIG", 6);

    const refused = await attachBy(people.owner, unified).catch((error) => error);

    expect(refused.statusCode).toBe(409);
    expect(refused.data.message).toContain("MOZ_Firefox_Windows version 1 release 4");
  });

  test("a product the baseline has does not block the same product on another baseline", async () => {
    const other = await library("2024-Q4.zip", []);
    await otherBoundary.update({ StigLibraryId: other.id });

    expect(await statusOf(attachBy(people.outsider, baselineStig, "ours", otherBoundary))).toBe(
      200,
    );
  });

  test("refuses a second release of a product that is already attached", async () => {
    await attachBy(people.owner, deprecatedStig, "first");
    const newerRelease = await stig("RHEL_7_STIG", 13);

    const refused = await attachBy(people.coOwner, newerRelease).catch((error) => error);

    expect(refused.statusCode).toBe(409);
    expect(refused.data.message).toBe(
      "The boundary already carries RHEL_7_STIG version 1 release 12 as a supplemental STIG.",
    );
    expect(await attachments()).toMatchObject([{ StigId: deprecatedStig.id, reason: "first" }]);
  });

  test("an alias and the name it resolves to are one product, whichever came first", async () => {
    await alias("MOZ_Firefox_Windows", "MOZ_Firefox_STIG");
    const windowsOnly = await stig("MOZ_Firefox_Windows", 4);
    const unified = await stig("MOZ_Firefox_STIG", 6);

    await attachBy(people.owner, windowsOnly);
    expect(await statusOf(attachBy(people.owner, unified))).toBe(409);

    await detachBy(people.owner, windowsOnly);
    await attachBy(people.owner, unified);
    expect(await statusOf(attachBy(people.owner, windowsOnly))).toBe(409);
  });

  test("two products whose aliases resolve to one name can both be attached", async () => {
    await alias("MOZ_Firefox_Windows", "MOZ_Firefox_STIG");
    await alias("MOZ_Firefox_Linux", "MOZ_Firefox_STIG");

    await attachBy(people.owner, await stig("MOZ_Firefox_Windows", 4));
    expect(await statusOf(attachBy(people.owner, await stig("MOZ_Firefox_Linux", 4)))).toBe(200);
  });

  test("refuses the same STIG twice and keeps the first reason", async () => {
    await attachBy(people.owner, deprecatedStig, "first");

    expect(await statusOf(attachBy(people.coOwner, deprecatedStig, "second"))).toBe(409);
    expect(await attachments()).toMatchObject([{ reason: "first", addedBy: people.owner.id }]);
  });

  test("lets only one of two overlapping attaches of the same STIG through", async () => {
    const outcomes = await Promise.all([
      statusOf(attachBy(people.owner, deprecatedStig)),
      statusOf(attachBy(people.coOwner, deprecatedStig)),
    ]);

    expect(outcomes.sort()).toEqual([200, 409]);
    expect(await attachments()).toHaveLength(1);
  });

  test("the same STIG can be attached to two boundaries", async () => {
    await attachBy(people.owner, deprecatedStig);

    expect(await statusOf(attachBy(people.outsider, deprecatedStig, "ours", otherBoundary))).toBe(
      200,
    );
  });

  test.runIf(process.env.IDENTITY_TEST_POSTGRES_URL)(
    "an attach that overlaps a library deleting the STIG answers 404",
    async () => {
      const doomed = await stig("Doomed_STIG");
      const deletion = await sequelize.transaction();
      await models.Stig.findByPk(doomed.id, { transaction: deletion, lock: deletion.LOCK.UPDATE });
      const attaching = statusOf(attachBy(people.owner, doomed));
      await vi.waitFor(async () => {
        const [waiting] = await sequelize.query(
          `SELECT 1 FROM pg_stat_activity WHERE "wait_event_type" = 'Lock' AND "datname" = current_database()`,
        );
        expect(waiting).toHaveLength(1);
      });
      await models.Stig.destroy({ where: { id: doomed.id }, transaction: deletion });
      await deletion.commit();

      expect(await attaching).toBe(404);
      expect(await attachments()).toEqual([]);
    },
  );

  test("refuses a STIG that does not exist", async () => {
    const missing = { id: 999_999 } as Stig;
    expect(await statusOf(attachBy(people.owner, missing))).toBe(404);
  });

  test.each([
    ["a blank reason", { reason: "   " }],
    ["no reason", {}],
    ["a reason over 2000 characters", { reason: "x".repeat(2001) }],
    ["an unknown field", { reason: "ok", BoundaryId: 2 }],
  ])("refuses %s as invalid", async (_name, fields) => {
    const event = await requestBy(people.owner, { body: { stigId: deprecatedStig.id, ...fields } });

    expect(await statusOf(attach(event))).toBe(400);
    expect(await attachments()).toEqual([]);
  });

  test.each(["editor", "reviewer", "outsider", "admin"] as const)("refuses the %s", async (who) => {
    expect(await statusOf(attachBy(people[who], deprecatedStig))).toBe(403);
    expect(await attachments()).toEqual([]);
    expect(await auditEntries()).toEqual([]);
  });

  test("refuses a caller who is not signed in", async () => {
    expect(await statusOf(attachBy(null, deprecatedStig))).toBe(401);
  });

  test("refuses an Owner on a boundary that does not exist without saying so", async () => {
    const event = await requestBy(people.owner, {
      params: { boundaryId: "999999" },
      body: { stigId: deprecatedStig.id, reason: "x" },
    });
    expect(await statusOf(attach(event))).toBe(403);
  });

  test("stores nothing when the audit entry cannot be written", async () => {
    vi.spyOn(models.AuditLog, "create").mockRejectedValue(new Error("disk full"));

    expect(await statusOf(attachBy(people.owner, deprecatedStig))).toBe(503);
    expect(await attachments()).toEqual([]);
  });
});

describe("detaching a supplemental STIG", () => {
  beforeEach(async () => {
    await attachBy(people.owner, deprecatedStig);
    await sequelize.query(`DELETE FROM "AuditLogs"`);
  });

  test("an Owner detaches a STIG no system uses", async () => {
    expect(await detachBy(people.owner, deprecatedStig)).toEqual({ success: true });
    expect(await attachments()).toEqual([]);
  });

  test("a Co-owner can detach too", async () => {
    expect(await statusOf(detachBy(people.coOwner, deprecatedStig))).toBe(200);
  });

  test("writes boundary.stig.detach with the reason the attachment carried", async () => {
    await detachBy(people.coOwner, deprecatedStig);

    expect(await auditEntries()).toMatchObject([
      {
        action: "boundary.stig.detach",
        outcome: "success",
        actorUserId: people.coOwner.id,
        targetType: "Boundary",
        targetId: String(boundary.id),
        detail: { stigId: deprecatedStig.id, stigid: "RHEL_7_STIG", reason: "Exemption 42" },
      },
    ]);
  });

  test("refuses while a system in the boundary uses the STIG", async () => {
    await systemUsing(deprecatedStig);

    const refused = await detachBy(people.owner, deprecatedStig).catch((error) => error);

    expect(refused.statusCode).toBe(409);
    expect(refused.data.message).toContain("1 system in this boundary still uses this STIG");
    expect(await attachments()).toHaveLength(1);
    expect(await auditEntries()).toEqual([]);
  });

  test("a system in another boundary that uses the STIG does not block it", async () => {
    await systemUsing(deprecatedStig, otherBoundary);

    expect(await statusOf(detachBy(people.owner, deprecatedStig))).toBe(200);
  });

  test("refuses a STIG that is not attached", async () => {
    expect(await statusOf(detachBy(people.owner, secondDeprecatedStig))).toBe(404);
  });

  test.each(["editor", "reviewer", "outsider", "admin"] as const)("refuses the %s", async (who) => {
    expect(await statusOf(detachBy(people[who], deprecatedStig))).toBe(403);
    expect(await attachments()).toHaveLength(1);
  });

  test("keeps the attachment when the audit entry cannot be written", async () => {
    vi.spyOn(models.AuditLog, "create").mockRejectedValue(new Error("disk full"));

    expect(await statusOf(detachBy(people.owner, deprecatedStig))).toBe(503);
    expect(await attachments()).toHaveLength(1);
  });

  function failTheSystemLockWith(code: string) {
    const findAll = models.System.findAll.bind(models.System);
    const failure = new DatabaseError(Object.assign(new Error(`database error ${code}`), { code }));
    vi.spyOn(models.System, "findAll").mockImplementation(((options: any) =>
      options?.lock ? Promise.reject(failure) : findAll(options)) as any);
    return failure;
  }

  test.each([
    ["a deadlock", "40P01"],
    ["a lock timeout", "55P03"],
  ])(
    "%s while locking the systems answers 409 with try again and writes nothing",
    async (_name, code) => {
      failTheSystemLockWith(code);

      const refusal = await detachBy(people.owner, deprecatedStig).catch((error) => error);

      expect(refusal).toMatchObject({ statusCode: 409 });
      expect(refusal.statusMessage).toMatch(/Try again\.$/);
      expect(await attachments()).toHaveLength(1);
      expect(await auditEntries()).toEqual([]);
    },
  );

  test("another database error while locking the systems is not turned into a 409", async () => {
    const failure = failTheSystemLockWith("22P02");

    await expect(detachBy(people.owner, deprecatedStig)).rejects.toBe(failure);
    expect(await attachments()).toHaveLength(1);
  });
});

describe.runIf(process.env.IDENTITY_TEST_POSTGRES_URL)(
  "a detach that overlaps a change to the boundary's systems",
  () => {
    let system: any;
    const open: Transaction[] = [];
    const gates: (() => void)[] = [];

    const begin = async () => {
      const transaction = await sequelize.transaction();
      open.push(transaction);
      return transaction;
    };

    afterEach(async () => {
      for (const release of gates.splice(0)) release();
      for (const transaction of open.splice(0)) await transaction.rollback().catch(() => undefined);
    });

    beforeEach(async () => {
      await attachBy(people.owner, deprecatedStig);
      system = await models.System.create({ name: "overlap-host", BoundaryId: boundary.id } as any);
    });

    const untilOneWaitsOnALock = () =>
      vi.waitFor(async () => {
        const [waiting] = await sequelize.query(
          `SELECT 1 FROM pg_stat_activity WHERE "wait_event_type" = 'Lock' AND "datname" = current_database()`,
        );
        expect(waiting).toHaveLength(1);
      });

    function holdTheDetachBeforeItCommits() {
      let release!: () => void;
      let signal!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      gates.push(release);
      const reached = new Promise<void>((resolve) => (signal = resolve));
      const create = models.AuditLog.create.bind(models.AuditLog);
      vi.spyOn(models.AuditLog, "create").mockImplementation(async (...args: any[]) => {
        signal();
        await gate;
        return create(...(args as Parameters<typeof create>));
      });
      return { reached, release };
    }

    const detachRefusal = (user: User, used: Stig) =>
      detachBy(user, used).then(
        () => "detached",
        (error) => `${error.statusCode} ${error.statusMessage}`,
      );

    test("an assignment still open when the detach counts makes it answer 409", async () => {
      const assigning = await begin();
      await models.Stig_System.create({ StigId: deprecatedStig.id, SystemId: system.id } as any, {
        transaction: assigning,
      });
      const detached = statusOf(detachBy(people.owner, deprecatedStig));
      await untilOneWaitsOnALock();
      await assigning.commit();

      expect(await detached).toBe(409);
      expect(await attachments()).toHaveLength(1);
    });

    test("an assignment that reaches the system while the detach holds it waits, then lands on the detached STIG (lmco/tir#238)", async () => {
      const { reached, release } = holdTheDetachBeforeItCommits();
      const detached = statusOf(detachBy(people.owner, deprecatedStig));
      await reached;
      const assigning = models.Stig_System.create({
        StigId: deprecatedStig.id,
        SystemId: system.id,
      } as any);
      await untilOneWaitsOnALock();
      release();

      expect(await detached).toBe(200);
      await assigning;
      expect(await attachments()).toEqual([]);
      expect(await models.Stig_System.count({ where: { SystemId: system.id } })).toBe(1);
    });

    test("a new system created with the STIG just before the detach makes it answer 409", async () => {
      const creating = await begin();
      const fresh = await models.System.create(
        { name: "new-host", BoundaryId: boundary.id } as any,
        {
          transaction: creating,
        },
      );
      await models.Stig_System.create({ StigId: deprecatedStig.id, SystemId: fresh.id } as any, {
        transaction: creating,
      });
      const detached = statusOf(detachBy(people.owner, deprecatedStig));
      await untilOneWaitsOnALock();
      await creating.commit();

      expect(await detached).toBe(409);
      expect(await attachments()).toHaveLength(1);
    });

    test("a new system created while the detach holds the boundary waits for it", async () => {
      const { reached, release } = holdTheDetachBeforeItCommits();
      const detached = statusOf(detachBy(people.owner, deprecatedStig));
      await reached;
      const creating = models.System.create({ name: "new-host", BoundaryId: boundary.id } as any);
      await untilOneWaitsOnALock();
      release();

      expect(await detached).toBe(200);
      expect((await creating).BoundaryId).toBe(boundary.id);
    });

    test("a deadlock with the detach leaves no partial write, whichever side Postgres aborts", async () => {
      const other = await begin();
      await models.Stig_System.create(
        { StigId: secondDeprecatedStig.id, SystemId: system.id } as any,
        { transaction: other },
      );
      const detached = detachRefusal(people.owner, deprecatedStig);
      await untilOneWaitsOnALock();
      const creating = models.System.create(
        { name: "deadlock-host", BoundaryId: boundary.id } as any,
        { transaction: other },
      ).then(
        () => "created",
        (error) => error.parent?.code ?? String(error),
      );

      const otherOutcome = await creating;
      await other.rollback();
      const detachOutcome = await detached;
      const actions = (await auditEntries()).map((entry) => entry.action);

      if (otherOutcome === "created") {
        expect(detachOutcome).toMatch(/^409 .*Try again\.$/);
        expect(await attachments()).toHaveLength(1);
        expect(actions).toEqual(["boundary.stig.attach"]);
        return;
      }
      expect(otherOutcome).toBe("40P01");
      expect(detachOutcome).toBe("detached");
      expect(await attachments()).toEqual([]);
      expect(actions).toEqual(["boundary.stig.attach", "boundary.stig.detach"]);
    });
  },
);

describe("a role inherited from the company", () => {
  async function companyMember(name: string, TierRoleId: number, inheritRoles = true) {
    const user = await person(name);
    await models.Tier_User.create({ UserId: user.id, TierId: companyId, TierRoleId } as any);
    await boundary.update({ inheritRoles });
    return user;
  }

  test.each([
    ["Owner, which arrives as Co-owner", OWNER],
    ["Co-owner", CO_OWNER],
  ])("an inherited %s can attach and detach", async (_name, role) => {
    const user = await companyMember("companymanager", role);

    expect(await statusOf(attachBy(user, deprecatedStig))).toBe(200);
    expect(await attachments()).toMatchObject([{ StigId: deprecatedStig.id, addedBy: user.id }]);
    expect(await statusOf(detachBy(user, deprecatedStig))).toBe(200);
    expect(await attachments()).toEqual([]);
  });

  test.each([
    ["Editor", EDITOR],
    ["Reviewer", REVIEWER],
  ])("an inherited %s is refused on both", async (_name, role) => {
    const user = await companyMember("companyreader", role);
    await attachBy(people.owner, secondDeprecatedStig);

    expect(await statusOf(attachBy(user, deprecatedStig))).toBe(403);
    expect(await statusOf(detachBy(user, secondDeprecatedStig))).toBe(403);
    expect(await attachments()).toHaveLength(1);
  });

  test("a Co-owner of the parent company counts through a company that inherits", async () => {
    const parent = await models.Tier.create({ name: "Parent company" } as any);
    await models.Tier.update({ parentId: parent.id, inheritRoles: true } as any, {
      where: { id: companyId },
    });
    const user = await person("parentcoowner");
    await models.Tier_User.create({
      UserId: user.id,
      TierId: parent.id,
      TierRoleId: CO_OWNER,
    } as any);
    await boundary.update({ inheritRoles: true });

    expect(await statusOf(attachBy(user, deprecatedStig))).toBe(200);
    expect(await statusOf(detachBy(user, deprecatedStig))).toBe(200);
  });

  test("a parent company role stops at a company that does not inherit", async () => {
    const parent = await models.Tier.create({ name: "Parent company" } as any);
    await models.Tier.update({ parentId: parent.id } as any, { where: { id: companyId } });
    const user = await person("parentowner");
    await models.Tier_User.create({ UserId: user.id, TierId: parent.id, TierRoleId: OWNER } as any);
    await boundary.update({ inheritRoles: true });

    expect(await statusOf(attachBy(user, deprecatedStig))).toBe(403);
  });

  test("a company Owner is refused on a boundary that does not inherit", async () => {
    const user = await companyMember("companyowner", OWNER, false);

    expect(await statusOf(attachBy(user, deprecatedStig))).toBe(403);
    expect(await statusOf(listBy(user))).toBe(403);
  });

  test("an inherited Editor can list", async () => {
    const user = await companyMember("companyeditor", EDITOR);

    expect(await listBy(user)).toEqual([]);
  });
});

describe("listing supplemental STIGs", () => {
  test("every boundary role sees the boundary's own list, oldest first", async () => {
    await attachBy(people.owner, deprecatedStig, "first");
    await attachBy(people.coOwner, secondDeprecatedStig, "second");
    await attachBy(people.outsider, deprecatedStig, "theirs", otherBoundary);

    for (const who of ["owner", "coOwner", "editor", "reviewer"] as const) {
      expect(await listBy(people[who]), who).toMatchObject([
        { stigid: "RHEL_7_STIG", reason: "first", addedBy: { email: "owner@test" } },
        { stigid: "Windows_2012_STIG", reason: "second", addedBy: { email: "coowner@test" } },
      ]);
    }
  });

  test("is empty for a boundary with none", async () => {
    expect(await listBy(people.reviewer)).toEqual([]);
  });

  test.each(["outsider", "admin"] as const)("refuses the %s", async (who) => {
    expect(await statusOf(listBy(people[who]))).toBe(403);
  });
});

describe("what the database does with an attachment", () => {
  beforeEach(() => attachBy(people.owner, deprecatedStig));

  test("deleting the boundary removes its attachments", async () => {
    await boundary.destroy();
    expect(await attachments()).toEqual([]);
  });

  test("deleting the account that attached it keeps the attachment", async () => {
    await models.Boundary_User.destroy({ where: { UserId: people.owner.id } });
    await models.Session.destroy({ where: { UserId: people.owner.id } });
    await people.owner.destroy();

    expect(await attachments()).toMatchObject([{ StigId: deprecatedStig.id, addedBy: null }]);
    expect(await listBy(people.editor)).toMatchObject([{ addedBy: null }]);
  });

  test("an attached STIG cannot be deleted", async () => {
    await models.StigLibrary_Stig.destroy({ where: { StigId: deprecatedStig.id } });

    await expect(deprecatedStig.destroy()).rejects.toThrow();
    expect(await attachments()).toHaveLength(1);
  });
});

describe("deleting a library whose STIG is attached as supplemental", () => {
  const deleteOldLibrary = async () =>
    deleteLibrary(await requestBy(people.admin, { params: { id: String(oldLibraryId) } }));

  test("is refused and keeps the library, the STIG and the attachment", async () => {
    await attachBy(people.owner, deprecatedStig);

    const refused = await deleteOldLibrary().catch((error) => error);

    expect(refused.statusCode).toBe(409);
    expect(refused.statusMessage).toContain("1 supplemental attachment(s)");
    expect(await models.StigLibrary.count()).toBe(2);
    expect(await models.Stig.count()).toBe(3);
    expect(await attachments()).toHaveLength(1);
  });

  test("goes through once the STIG is detached", async () => {
    await attachBy(people.owner, deprecatedStig);
    await detachBy(people.owner, deprecatedStig);

    expect(await deleteOldLibrary()).toMatchObject({ deleted: oldLibraryId, removedStigs: 2 });
  });
});
