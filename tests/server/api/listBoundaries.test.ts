import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  ADMIN,
  CO_OWNER,
  EDITOR,
  OWNER,
  REVIEWER,
  openInheritanceDb,
  stamps,
  type InheritanceDb,
} from "../helpers/inheritanceDb";

const caller = vi.hoisted(() => ({ id: 0, cookie: "session-id" as string | undefined }));
vi.mock("../../../server/auth/sessionService", () => ({
  SessionService: class {
    validateSession() {
      return Promise.resolve({ UserId: caller.id, authMethod: "local" });
    }
  },
}));
vi.mock("../../../server/audit/audit", () => ({
  setAuditActor: vi.fn(),
  setTokenAuditActor: vi.fn(),
}));
vi.mock("../../../server/utils/token", () => ({
  readBearerToken: () => null,
  requestContext: () => ({}),
  resolveToken: () => Promise.resolve(null),
}));

let db: InheritanceDb;
let handler: (event: unknown) => Promise<any>;

beforeAll(async () => {
  db = await openInheritanceDb();
  const permissionCheck = await import("~/server/utils/permissionCheck");
  vi.stubGlobal("getCookie", () => caller.cookie);
  vi.stubGlobal("defineEventHandler", (fn: unknown) => fn);
  vi.stubGlobal("userCheck", permissionCheck.userCheck);
  db.sequelize.addHook("beforeValidate", (row: any) => {
    row.lastUpdate ??= stamps.lastUpdate;
    row.creationDate ??= stamps.creationDate;
  });
  handler = (await import("~/server/api/boundaries/index.get")).default as never;
}, 60_000);

afterAll(() => db?.close());

const myBoundaries = (as: number) => {
  caller.id = as;
  caller.cookie = "session-id";
  return handler({ context: {} });
};

describe("GET /api/boundaries", () => {
  test("leaves out a boundary the caller is not a member of and carries only the picker fields", async () => {
    const theirs = await db.companyWithBoundary(false);
    const mine = await db.companyWithBoundary(false);
    await db.Boundary.update(
      { caveats: "test caveat" },
      { where: { id: [theirs.boundary, mine.boundary] } },
    );

    const listed = await myBoundaries(mine.owner);

    expect(listed.map((row: any) => row.id)).toEqual([mine.boundary]);
    expect(Object.keys(listed[0]).sort()).toEqual(["companyName", "id", "myRoleId", "name"]);
  });

  test("answers 401 without a session", async () => {
    caller.cookie = undefined;

    await expect(handler({ context: {} })).rejects.toMatchObject({ statusCode: 401 });
  });

  test("lists stored and inherited roles with the company name, and no other boundary", async () => {
    const { company, boundary, owner } = await db.companyWithBoundary(true);
    const closed = await db.addBoundary("Closed", { TierId: company });
    const elsewhere = await db.companyWithBoundary(false);
    const editor = await db.companyMember(company, EDITOR);
    await db.joinBoundary(elsewhere.boundary, editor, REVIEWER);
    const companyName = (await db.Tier.findByPk(company))!.name;

    expect(await myBoundaries(editor)).toEqual(
      expect.arrayContaining([
        { id: boundary, name: expect.any(String), companyName, myRoleId: EDITOR },
        expect.objectContaining({ id: elsewhere.boundary, myRoleId: REVIEWER }),
      ]),
    );
    expect((await myBoundaries(editor)).map((row: any) => row.id)).not.toContain(closed.id);
    expect(await myBoundaries(owner)).toEqual([
      expect.objectContaining({ id: boundary, myRoleId: OWNER }),
    ]);
  });

  test("gives a company Owner the Co-owner role on an inheriting boundary", async () => {
    const { company, boundary } = await db.companyWithBoundary(true);
    const companyOwner = await db.companyMember(company, OWNER);

    expect(await myBoundaries(companyOwner)).toEqual([
      expect.objectContaining({ id: boundary, myRoleId: CO_OWNER }),
    ]);
  });

  test("lists nothing for an Admin without a role, since Admin is not a bypass here", async () => {
    await db.companyWithBoundary(false);

    expect(await myBoundaries(await db.addUser(ADMIN))).toEqual([]);
  });

  test("lists by name", async () => {
    const { company, owner } = await db.companyWithBoundary(false);
    for (const name of ["Zulu", "Alpha"]) {
      const added = await db.addBoundary(`${name} ${owner}`, { TierId: company });
      await db.joinBoundary(added.id, owner, EDITOR);
    }

    const names = (await myBoundaries(owner)).map((row: any) => row.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });
});
