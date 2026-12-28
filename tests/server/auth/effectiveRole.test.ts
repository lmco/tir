import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openSummaryDb, type SummaryDb } from "../helpers/summaryDb";

const USER = 2;
const OWNER = 1;
const CO_OWNER = 2;
const EDITOR = 3;
const REVIEWER = 4;
const stamps = {
  creationDate: "2026-12-01T00:00:00.000Z",
  lastUpdate: "2026-12-01T00:00:00.000Z",
};

let db: SummaryDb;
let roles: typeof import("~/server/auth/effectiveRole");
let created = 0;

beforeAll(async () => {
  db = await openSummaryDb();
  roles = await import("~/server/auth/effectiveRole");
  await db.UserRole.bulkCreate([{ id: USER, name: "User", ...stamps }] as never);
  const memberRoles = ["Owner", "Co-owner", "Editor", "Reviewer"].map((name, i) => ({
    id: i + 1,
    name,
    ...stamps,
  }));
  await db.BoundaryRole.bulkCreate(memberRoles as never);
  await db.TierRole.bulkCreate(memberRoles as never);
}, 60_000);

afterAll(() => db?.close());

async function addUser() {
  const n = ++created;
  const user = await db.User.create({
    firstName: `user${n}`,
    lastName: "Member",
    email: `user${n}@inherit.test`,
    UserRoleId: USER,
    ...stamps,
  } as never);
  return user.id as number;
}

const addCompany = async () =>
  (await db.Tier.create({ name: `Company ${++created}`, ...stamps } as never)).id as number;

const addBoundary = async (TierId: number, inheritRoles: boolean) =>
  (await db.addBoundary(`Boundary ${++created}`, { TierId, inheritRoles })).id as number;

const joinCompany = (TierId: number, UserId: number, TierRoleId: number) =>
  db.Tier_User.create({ TierId, UserId, TierRoleId } as never);

const joinBoundary = (BoundaryId: number, UserId: number, BoundaryRoleId: number) =>
  db.Boundary_User.create({ BoundaryId, UserId, BoundaryRoleId } as never);

async function countQueries(run: () => Promise<unknown>) {
  const options = db.sequelize.options as { logging: unknown };
  const before = options.logging;
  let queries = 0;
  options.logging = () => queries++;
  try {
    await run();
  } finally {
    options.logging = before;
  }
  return queries;
}

describe("effectiveBoundaryRole", () => {
  test("with the option off a company role gives nothing on the boundary", async () => {
    const company = await addCompany();
    const boundary = await addBoundary(company, false);
    const editor = await addUser();
    await joinCompany(company, editor, EDITOR);

    expect(await roles.effectiveBoundaryRole(editor, boundary)).toBeNull();
  });

  test("with the option off a member keeps exactly their own role", async () => {
    const company = await addCompany();
    const boundary = await addBoundary(company, false);
    const member = await addUser();
    await joinCompany(company, member, OWNER);
    await joinBoundary(boundary, member, REVIEWER);

    expect(await roles.effectiveBoundaryRole(member, boundary)).toEqual({
      BoundaryRoleId: REVIEWER,
      ownRoleId: REVIEWER,
      inheritedFrom: null,
    });
  });

  test("with the option on a company Editor is an Editor with no boundary membership", async () => {
    const company = await addCompany();
    const boundary = await addBoundary(company, true);
    const editor = await addUser();
    await joinCompany(company, editor, EDITOR);

    expect(await roles.effectiveBoundaryRole(editor, String(boundary))).toEqual({
      BoundaryRoleId: EDITOR,
      ownRoleId: null,
      inheritedFrom: { TierId: company, TierRoleId: EDITOR },
    });
  });

  test("removal from the company ends the inherited role on the next read", async () => {
    const company = await addCompany();
    const boundary = await addBoundary(company, true);
    const editor = await addUser();
    await joinCompany(company, editor, EDITOR);
    await roles.effectiveBoundaryRole(editor, boundary);

    await db.Tier_User.destroy({ where: { TierId: company, UserId: editor } });

    expect(await roles.effectiveBoundaryRole(editor, boundary)).toBeNull();
  });

  test("a company Owner arrives as Co-owner", async () => {
    const company = await addCompany();
    const boundary = await addBoundary(company, true);
    const owner = await addUser();
    await joinCompany(company, owner, OWNER);

    expect(await roles.effectiveBoundaryRole(owner, boundary)).toMatchObject({
      BoundaryRoleId: CO_OWNER,
      inheritedFrom: { TierId: company, TierRoleId: OWNER },
    });
  });

  test("a stronger inherited role wins and the weaker own row stays stored", async () => {
    const company = await addCompany();
    const boundary = await addBoundary(company, true);
    const member = await addUser();
    await joinCompany(company, member, EDITOR);
    await joinBoundary(boundary, member, REVIEWER);

    expect(await roles.effectiveBoundaryRole(member, boundary)).toEqual({
      BoundaryRoleId: EDITOR,
      ownRoleId: REVIEWER,
      inheritedFrom: { TierId: company, TierRoleId: EDITOR },
    });
    const row: any = await db.Boundary_User.findOne({
      where: { BoundaryId: boundary, UserId: member },
    });
    expect(row.BoundaryRoleId).toBe(REVIEWER);
  });

  test("a stronger own role wins over the inherited one", async () => {
    const company = await addCompany();
    const boundary = await addBoundary(company, true);
    const owner = await addUser();
    await joinCompany(company, owner, EDITOR);
    await joinBoundary(boundary, owner, OWNER);

    expect(await roles.effectiveBoundaryRole(owner, boundary)).toMatchObject({
      BoundaryRoleId: OWNER,
      ownRoleId: OWNER,
    });
  });

  test("a role on another company gives nothing", async () => {
    const company = await addCompany();
    const other = await addCompany();
    const boundary = await addBoundary(company, true);
    const outsider = await addUser();
    await joinCompany(other, outsider, OWNER);

    expect(await roles.effectiveBoundaryRole(outsider, boundary)).toBeNull();
  });

  test("a boundary that does not exist gives nothing", async () => {
    const user = await addUser();

    expect(await roles.effectiveBoundaryRole(user, 999999)).toBeNull();
    expect(await roles.effectiveBoundaryRole(user, "not-an-id")).toBeNull();
  });
});

describe("effectiveBoundaryRoles", () => {
  test("answers for many boundaries at once, own and inherited", async () => {
    const company = await addCompany();
    const inheriting = await addBoundary(company, true);
    const closed = await addBoundary(company, false);
    const ownOnly = await addBoundary(company, false);
    const user = await addUser();
    await joinCompany(company, user, OWNER);
    await joinBoundary(ownOnly, user, REVIEWER);

    const result = await roles.effectiveBoundaryRoles(user, [inheriting, closed, ownOnly]);

    expect(Object.fromEntries([...result].map(([id, role]) => [id, role.BoundaryRoleId]))).toEqual({
      [inheriting]: CO_OWNER,
      [ownOnly]: REVIEWER,
    });
  });

  test("uses the same number of queries for two boundaries as for ten", async () => {
    const company = await addCompany();
    const user = await addUser();
    await joinCompany(company, user, EDITOR);
    const boundaries: number[] = [];
    for (let i = 0; i < 10; i++) boundaries.push(await addBoundary(company, i % 2 === 0));
    await joinBoundary(boundaries[1], user, REVIEWER);

    const forTwo = await countQueries(() =>
      roles.effectiveBoundaryRoles(user, boundaries.slice(0, 2)),
    );
    const forTen = await countQueries(() => roles.effectiveBoundaryRoles(user, boundaries));

    expect(forTwo).toBeGreaterThan(0);
    expect(forTen).toBe(forTwo);
    expect(forTen).toBeLessThanOrEqual(3);
  });
});

describe("reachableBoundaryRoles", () => {
  test("lists own boundaries and the inheriting boundaries of the user's companies", async () => {
    const company = await addCompany();
    const other = await addCompany();
    const inheriting = await addBoundary(company, true);
    const closed = await addBoundary(company, false);
    const elsewhere = await addBoundary(other, true);
    const ownElsewhere = await addBoundary(other, false);
    const user = await addUser();
    await joinCompany(company, user, EDITOR);
    await joinBoundary(ownElsewhere, user, REVIEWER);

    const result = await roles.reachableBoundaryRoles(user);

    expect(result.get(inheriting)?.BoundaryRoleId).toBe(EDITOR);
    expect(result.get(ownElsewhere)?.BoundaryRoleId).toBe(REVIEWER);
    expect(result.has(closed)).toBe(false);
    expect(result.has(elsewhere)).toBe(false);
  });

  test("lists only own boundaries for a user with no company role", async () => {
    const company = await addCompany();
    const inheriting = await addBoundary(company, true);
    const user = await addUser();
    await joinBoundary(inheriting, user, EDITOR);

    const result = await roles.reachableBoundaryRoles(user);

    expect([...result.keys()]).toEqual([inheriting]);
  });

  test("uses at most three queries", async () => {
    const company = await addCompany();
    const user = await addUser();
    await joinCompany(company, user, EDITOR);
    for (let i = 0; i < 5; i++) await addBoundary(company, true);

    const queries = await countQueries(() => roles.reachableBoundaryRoles(user));

    expect(queries).toBeGreaterThan(0);
    expect(queries).toBeLessThanOrEqual(3);
  });
});

describe("effectiveBoundaryMembers", () => {
  test("with the option off lists the stored members only", async () => {
    const company = await addCompany();
    const boundary = await addBoundary(company, false);
    const owner = await addUser();
    const companyEditor = await addUser();
    await joinBoundary(boundary, owner, OWNER);
    await joinCompany(company, companyEditor, EDITOR);

    expect(await roles.effectiveBoundaryMembers(boundary)).toEqual([
      { UserId: owner, BoundaryRoleId: OWNER, ownRoleId: OWNER, inheritedFrom: null },
    ]);
  });

  test("with the option on adds company members with the company they come from", async () => {
    const company = await addCompany();
    const boundary = await addBoundary(company, true);
    const owner = await addUser();
    const companyOwner = await addUser();
    const raised = await addUser();
    const companyReviewer = await addUser();
    await joinBoundary(boundary, owner, OWNER);
    await joinBoundary(boundary, raised, REVIEWER);
    await joinCompany(company, companyOwner, OWNER);
    await joinCompany(company, raised, CO_OWNER);
    await joinCompany(company, companyReviewer, REVIEWER);
    await joinCompany(company, owner, EDITOR);

    expect(await roles.effectiveBoundaryMembers(boundary)).toEqual([
      {
        UserId: owner,
        BoundaryRoleId: OWNER,
        ownRoleId: OWNER,
        inheritedFrom: { TierId: company, TierRoleId: EDITOR },
      },
      {
        UserId: companyOwner,
        BoundaryRoleId: CO_OWNER,
        ownRoleId: null,
        inheritedFrom: { TierId: company, TierRoleId: OWNER },
      },
      {
        UserId: raised,
        BoundaryRoleId: CO_OWNER,
        ownRoleId: REVIEWER,
        inheritedFrom: { TierId: company, TierRoleId: CO_OWNER },
      },
      {
        UserId: companyReviewer,
        BoundaryRoleId: REVIEWER,
        ownRoleId: null,
        inheritedFrom: { TierId: company, TierRoleId: REVIEWER },
      },
    ]);
  });

  test("lists nobody for a boundary that does not exist", async () => {
    expect(await roles.effectiveBoundaryMembers(999999)).toEqual([]);
  });
});

describe("effectiveMembersByBoundary", () => {
  test("answers for many boundaries in at most three queries", async () => {
    const company = await addCompany();
    const inheriting = await addBoundary(company, true);
    const closed = await addBoundary(company, false);
    const owner = await addUser();
    const companyEditor = await addUser();
    await joinBoundary(inheriting, owner, OWNER);
    await joinBoundary(closed, owner, OWNER);
    await joinCompany(company, companyEditor, EDITOR);

    let members = new Map<number, { UserId: number }[]>();
    const queries = await countQueries(async () => {
      members = await roles.effectiveMembersByBoundary([inheriting, closed, 999999]);
    });

    expect(queries).toBeLessThanOrEqual(3);
    expect([...members.keys()].sort()).toEqual([inheriting, closed].sort());
    expect(members.get(inheriting)!.map((member) => member.UserId)).toEqual([owner, companyEditor]);
    expect(members.get(closed)!.map((member) => member.UserId)).toEqual([owner]);
  });
});
