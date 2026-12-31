import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  CO_OWNER,
  EDITOR,
  OWNER,
  REVIEWER,
  openInheritanceDb,
  type InheritanceDb,
} from "../helpers/inheritanceDb";

let db: InheritanceDb;
let roles: typeof import("~/server/auth/effectiveRole");

beforeAll(async () => {
  db = await openInheritanceDb();
  roles = await import("~/server/auth/effectiveRole");
}, 60_000);

afterAll(() => db?.close());

async function chainOfThree(childInherits = true, grandchildInherits = true) {
  const top = await db.addCompany();
  const middle = await db.addCompany(top, childInherits);
  const bottom = await db.addCompany(middle, grandchildInherits);
  return { top, middle, bottom };
}

const setParent = (id: number, parentId: number) =>
  db.Tier.update({ parentId } as never, { where: { id } });

describe("effectiveCompanyRole", () => {
  test("with the option off a parent company role gives nothing on the child", async () => {
    const parent = await db.addCompany();
    const child = await db.addCompany(parent, false);
    const editor = await db.companyMember(parent, EDITOR);

    expect(await roles.effectiveCompanyRole(editor, child)).toBeNull();
  });

  test("with the option off a member keeps exactly their own role", async () => {
    const parent = await db.addCompany();
    const child = await db.addCompany(parent, false);
    const member = await db.companyMember(parent, OWNER);
    await db.joinCompany(child, member, REVIEWER);

    expect(await roles.effectiveCompanyRole(member, child)).toEqual({
      TierRoleId: REVIEWER,
      ownRoleId: REVIEWER,
      inheritedFrom: null,
    });
  });

  test("with the option on a parent company Editor is an Editor on the child", async () => {
    const parent = await db.addCompany();
    const child = await db.addCompany(parent, true);
    const editor = await db.companyMember(parent, EDITOR);

    expect(await roles.effectiveCompanyRole(editor, String(child))).toEqual({
      TierRoleId: EDITOR,
      ownRoleId: null,
      inheritedFrom: { TierId: parent, TierRoleId: EDITOR },
    });
  });

  test("a parent company Owner arrives as Co-owner", async () => {
    const parent = await db.addCompany();
    const child = await db.addCompany(parent, true);
    const owner = await db.companyMember(parent, OWNER);

    expect(await roles.effectiveCompanyRole(owner, child)).toMatchObject({
      TierRoleId: CO_OWNER,
      inheritedFrom: { TierId: parent, TierRoleId: OWNER },
    });
  });

  test("a stronger own role wins over the inherited one", async () => {
    const parent = await db.addCompany();
    const child = await db.addCompany(parent, true);
    const member = await db.companyMember(parent, EDITOR);
    await db.joinCompany(child, member, OWNER);

    expect(await roles.effectiveCompanyRole(member, child)).toMatchObject({
      TierRoleId: OWNER,
      ownRoleId: OWNER,
    });
  });

  test("a role two companies up reaches the bottom when both links are on", async () => {
    const { top, bottom } = await chainOfThree();
    const editor = await db.companyMember(top, EDITOR);

    expect(await roles.effectiveCompanyRole(editor, bottom)).toEqual({
      TierRoleId: EDITOR,
      ownRoleId: null,
      inheritedFrom: { TierId: top, TierRoleId: EDITOR },
    });
  });

  test("a link with the option off stops the roles above it", async () => {
    const { top, middle, bottom } = await chainOfThree(false, true);
    const topEditor = await db.companyMember(top, EDITOR);
    const middleReviewer = await db.companyMember(middle, REVIEWER);

    expect(await roles.effectiveCompanyRole(topEditor, bottom)).toBeNull();
    expect(await roles.effectiveCompanyRole(topEditor, middle)).toBeNull();
    expect(await roles.effectiveCompanyRole(middleReviewer, bottom)).toMatchObject({
      TierRoleId: REVIEWER,
      inheritedFrom: { TierId: middle, TierRoleId: REVIEWER },
    });
  });

  test("the strongest role along the chain wins and the nearer company names a tie", async () => {
    const { top, middle, bottom } = await chainOfThree();
    const member = await db.addUser();
    await db.joinCompany(top, member, CO_OWNER);
    await db.joinCompany(middle, member, EDITOR);
    const tied = await db.addUser();
    await db.joinCompany(top, tied, EDITOR);
    await db.joinCompany(middle, tied, EDITOR);

    expect((await roles.effectiveCompanyRole(member, bottom))?.inheritedFrom).toEqual({
      TierId: top,
      TierRoleId: CO_OWNER,
    });
    expect((await roles.effectiveCompanyRole(tied, bottom))?.inheritedFrom?.TierId).toBe(middle);
  });

  test("a chain that comes back to a company it passed ends there", async () => {
    const first = await db.addCompany();
    const second = await db.addCompany(first, true);
    const third = await db.addCompany(second, true);
    await db.Tier.update({ inheritRoles: true } as never, { where: { id: first } });
    await setParent(first, third);
    const thirdEditor = await db.companyMember(third, EDITOR);
    const outsider = await db.addUser();

    expect(await roles.effectiveCompanyRole(thirdEditor, second)).toMatchObject({
      TierRoleId: EDITOR,
      inheritedFrom: { TierId: third, TierRoleId: EDITOR },
    });
    expect(await roles.effectiveCompanyRole(outsider, first)).toBeNull();
  });

  test("a company that is its own parent ends at itself", async () => {
    const company = await db.addCompany(null, true);
    await setParent(company, company);
    const editor = await db.companyMember(company, EDITOR);

    expect(await roles.effectiveCompanyRole(editor, company)).toMatchObject({
      TierRoleId: EDITOR,
      inheritedFrom: null,
    });
  });

  test("a company that does not exist gives nothing", async () => {
    const user = await db.addUser();

    expect(await roles.effectiveCompanyRole(user, 999999)).toBeNull();
    expect(await roles.effectiveCompanyRole(user, "not-an-id")).toBeNull();
    expect(await roles.effectiveCompanyRole(user, null)).toBeNull();
    expect(await roles.effectiveCompanyRole(user, undefined)).toBeNull();
  });
});

describe("effectiveCompanyRoles", () => {
  test("a chain of three companies resolves in three queries, however long the chain", async () => {
    const { top, middle, bottom } = await chainOfThree();
    const near = await db.addCompany();
    const nearChild = await db.addCompany(near, true);
    const editor = await db.companyMember(top, EDITOR);
    await db.joinCompany(near, editor, REVIEWER);

    let result = new Map<number, { TierRoleId: number }>();
    const forChain = await db.countQueries(async () => {
      result = await roles.effectiveCompanyRoles(editor, [top, middle, bottom]);
    });
    const forOneLink = await db.countQueries(() =>
      roles.effectiveCompanyRoles(editor, [nearChild]),
    );

    expect(forChain).toBe(3);
    expect(forOneLink).toBe(forChain);
    expect(Object.fromEntries([...result].map(([id, role]) => [id, role.TierRoleId]))).toEqual({
      [top]: EDITOR,
      [middle]: EDITOR,
      [bottom]: EDITOR,
    });
  });

  test("with every option off a company read is one query and reads no other company", async () => {
    const parent = await db.addCompany();
    const child = await db.addCompany(parent, false);
    const member = await db.companyMember(parent, OWNER);
    await db.joinCompany(child, member, REVIEWER);

    let result = new Map<number, { TierRoleId: number }>();
    const queries = await db.countQueries(async () => {
      result = await roles.effectiveCompanyRoles(member, [parent, child]);
    });

    expect(queries).toBe(1);
    expect(Object.fromEntries([...result].map(([id, role]) => [id, role.TierRoleId]))).toEqual({
      [parent]: OWNER,
      [child]: REVIEWER,
    });
  });
});

describe("boundaries below a chain of companies", () => {
  test("a parent company Editor is an Editor on a boundary when the child company and the boundary have the option on", async () => {
    const parent = await db.addCompany();
    const child = await db.addCompany(parent, true);
    const boundary = await db.addBoundaryTo(child, true);
    const editor = await db.companyMember(parent, EDITOR);

    expect(await roles.effectiveBoundaryRole(editor, boundary)).toEqual({
      BoundaryRoleId: EDITOR,
      ownRoleId: null,
      inheritedFrom: { TierId: parent, TierRoleId: EDITOR },
    });
  });

  test.each([
    ["the boundary", true, false],
    ["the child company", false, true],
  ])("turning the option off at %s stops the parent company role", async (_, child, own) => {
    const parent = await db.addCompany();
    const company = await db.addCompany(parent, child);
    const boundary = await db.addBoundaryTo(company, own);
    const editor = await db.companyMember(parent, EDITOR);

    expect(await roles.effectiveBoundaryRole(editor, boundary)).toBeNull();
  });

  test("a parent company Owner arrives on the boundary as Co-owner", async () => {
    const { top, bottom } = await chainOfThree();
    const boundary = await db.addBoundaryTo(bottom, true);
    const owner = await db.companyMember(top, OWNER);

    expect((await roles.effectiveBoundaryRole(owner, boundary))?.BoundaryRoleId).toBe(CO_OWNER);
  });

  test("a chain of three companies costs no more queries than one company", async () => {
    const { top, bottom } = await chainOfThree();
    const near = await db.addCompany();
    const user = await db.addUser();
    await db.joinCompany(top, user, EDITOR);
    await db.joinCompany(near, user, EDITOR);
    const deep: number[] = [];
    const shallow: number[] = [];
    for (let i = 0; i < 5; i++) {
      deep.push(await db.addBoundaryTo(bottom, true));
      shallow.push(await db.addBoundaryTo(near, true));
    }

    let result = new Map<number, unknown>();
    const forDeep = await db.countQueries(async () => {
      result = await roles.effectiveBoundaryRoles(user, deep);
    });
    const forShallow = await db.countQueries(() =>
      roles.effectiveBoundaryRoles(user, shallow.slice(0, 1)),
    );

    expect(forDeep).toBe(4);
    expect(forShallow).toBe(forDeep);
    expect([...result.keys()].sort()).toEqual([...deep].sort());
  });

  test("with every option off the boundary reads make no company query", async () => {
    const parent = await db.addCompany();
    const child = await db.addCompany(parent, false);
    const boundaries = [await db.addBoundaryTo(child, false), await db.addBoundaryTo(child, false)];
    const user = await db.companyMember(parent, OWNER);
    await db.joinBoundary(boundaries[0], user, REVIEWER);

    let result = new Map<number, { BoundaryRoleId: number }>();
    const queries = await db.countQueries(async () => {
      result = await roles.effectiveBoundaryRoles(user, boundaries);
    });
    const membersQueries = await db.countQueries(() =>
      roles.effectiveMembersByBoundary(boundaries),
    );

    expect(queries).toBe(2);
    expect(membersQueries).toBe(2);
    expect(Object.fromEntries([...result].map(([id, role]) => [id, role.BoundaryRoleId]))).toEqual({
      [boundaries[0]]: REVIEWER,
    });
  });
});

describe("reachableBoundaryRoles below a chain of companies", () => {
  test("reaches the boundaries of every company below that takes roles from the one above", async () => {
    const { top, middle, bottom } = await chainOfThree();
    const offChild = await db.addCompany(top, false);
    const viaBottom = await db.addBoundaryTo(bottom, true);
    const viaMiddle = await db.addBoundaryTo(middle, true);
    const closed = await db.addBoundaryTo(bottom, false);
    const blocked = await db.addBoundaryTo(offChild, true);
    const user = await db.companyMember(top, OWNER);

    let result = new Map<number, { BoundaryRoleId: number }>();
    const queries = await db.countQueries(async () => {
      result = await roles.reachableBoundaryRoles(user);
    });

    expect(queries).toBe(4);
    expect(result.get(viaBottom)?.BoundaryRoleId).toBe(CO_OWNER);
    expect(result.get(viaMiddle)?.BoundaryRoleId).toBe(CO_OWNER);
    expect(result.has(closed)).toBe(false);
    expect(result.has(blocked)).toBe(false);
  });

  test("a cycle of companies ends and reaches each boundary once", async () => {
    const first = await db.addCompany(null, true);
    const second = await db.addCompany(first, true);
    await setParent(first, second);
    const inFirst = await db.addBoundaryTo(first, true);
    const inSecond = await db.addBoundaryTo(second, true);
    const user = await db.companyMember(first, EDITOR);

    const result = await roles.reachableBoundaryRoles(user);

    expect(result.get(inFirst)?.inheritedFrom).toEqual({ TierId: first, TierRoleId: EDITOR });
    expect(result.get(inSecond)?.inheritedFrom).toEqual({ TierId: first, TierRoleId: EDITOR });
  });
});

describe("effectiveCompanyMembers", () => {
  test("with the option off lists the stored members only, in one query", async () => {
    const parent = await db.addCompany();
    const child = await db.addCompany(parent, false);
    const owner = await db.companyMember(child, OWNER);
    await db.companyMember(parent, EDITOR);
    const company = (await db.Tier.findByPk(child))!;

    let members: unknown[] = [];
    const queries = await db.countQueries(async () => {
      members = await roles.effectiveCompanyMembers(company);
    });

    expect(queries).toBe(1);
    expect(members).toEqual([
      { UserId: owner, TierRoleId: OWNER, ownRoleId: OWNER, inheritedFrom: null },
    ]);
  });

  test("with the option on adds the members of each company up the chain", async () => {
    const { top, middle, bottom } = await chainOfThree();
    const owner = await db.companyMember(bottom, OWNER);
    const topOwner = await db.companyMember(top, OWNER);
    const middleReviewer = await db.companyMember(middle, REVIEWER);
    const raised = await db.companyMember(bottom, REVIEWER);
    await db.joinCompany(middle, raised, EDITOR);

    const company = (await db.Tier.findByPk(bottom))!;
    let members: unknown[] = [];
    const queries = await db.countQueries(async () => {
      members = await roles.effectiveCompanyMembers(company);
    });

    expect(queries).toBe(2);
    expect(members).toEqual([
      { UserId: owner, TierRoleId: OWNER, ownRoleId: OWNER, inheritedFrom: null },
      {
        UserId: topOwner,
        TierRoleId: CO_OWNER,
        ownRoleId: null,
        inheritedFrom: { TierId: top, TierRoleId: OWNER },
      },
      {
        UserId: raised,
        TierRoleId: EDITOR,
        ownRoleId: REVIEWER,
        inheritedFrom: { TierId: middle, TierRoleId: EDITOR },
      },
      {
        UserId: middleReviewer,
        TierRoleId: REVIEWER,
        ownRoleId: null,
        inheritedFrom: { TierId: middle, TierRoleId: REVIEWER },
      },
    ]);
  });
});
