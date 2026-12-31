import { describe, expect, test } from "vitest";
import {
  holdsOwnMembership,
  latestMemberReload,
  managesMembers,
  ownsByOwnMembership,
  reloadMemberRows,
  roleComesFromCompany,
  storedRoleId,
  type MemberRow,
} from "../../utils/memberRows";

const KEY = "BoundaryRoleId";
const company = { TierId: 9, TierRoleId: 3, companyName: "Company" };

const own = (UserId: number, roleId: number): MemberRow => ({
  UserId,
  [KEY]: roleId,
  ownRoleId: roleId,
  inheritedFrom: null,
  readOnly: false,
});
const inheritedOnly = (UserId: number, roleId: number): MemberRow => ({
  UserId,
  [KEY]: roleId,
  ownRoleId: null,
  inheritedFrom: { ...company, TierRoleId: roleId === 2 ? 1 : roleId },
  readOnly: true,
});
const raised = (UserId: number, roleId: number, ownRoleId: number): MemberRow => ({
  UserId,
  [KEY]: roleId,
  ownRoleId,
  inheritedFrom: company,
  readOnly: false,
});
const companyRow = (UserId: number, roleId: number): MemberRow => ({
  UserId,
  TierRoleId: roleId,
});

describe("storedRoleId", () => {
  test("is the own role of a boundary member, not the inherited one", () => {
    expect(storedRoleId(raised(1, 3, 4), KEY)).toBe(4);
  });

  test("is the listed role on the company list, which has no own role field", () => {
    expect(storedRoleId(companyRow(1, 2), "TierRoleId")).toBe(2);
  });
});

describe("roleComesFromCompany", () => {
  test.each([
    ["an inherited-only member", inheritedOnly(1, 3), true],
    ["a member raised by the company", raised(1, 2, 4), true],
    [
      "a member whose own role is the stronger",
      { ...raised(1, 1, 1), inheritedFrom: company },
      false,
    ],
    ["a member with no company role", own(1, 3), false],
  ])("is %s: %s", (_, row, expected) => {
    expect(roleComesFromCompany(row, KEY)).toBe(expected);
  });

  test("is false on the company list", () => {
    expect(roleComesFromCompany(companyRow(1, 3), "TierRoleId")).toBe(false);
  });
});

describe("holdsOwnMembership", () => {
  test("lets an inherited-only user be added with an own role", () => {
    expect(holdsOwnMembership([own(1, 1), inheritedOnly(2, 3)], 2)).toBe(false);
  });

  test("refuses a user who already holds an own membership", () => {
    expect(holdsOwnMembership([own(1, 1), raised(2, 2, 4)], 2)).toBe(true);
    expect(holdsOwnMembership([companyRow(5, 3)], 5)).toBe(true);
  });
});

describe("managesMembers", () => {
  test.each([
    ["an inherited Co-owner", inheritedOnly(2, 2), true],
    ["an own Co-owner", own(2, 2), true],
    ["an inherited Editor", inheritedOnly(2, 3), false],
  ])("is %s: %s", (_, row, expected) => {
    expect(managesMembers([own(1, 1), row], 2, KEY)).toBe(expected);
  });

  test("follows the listed role on the company list", () => {
    expect(managesMembers([companyRow(2, 2)], 2, "TierRoleId")).toBe(true);
    expect(managesMembers([companyRow(2, 3)], 2, "TierRoleId")).toBe(false);
  });
});

describe("ownsByOwnMembership", () => {
  test("is true only for the stored Owner", () => {
    expect(ownsByOwnMembership([own(1, 1)], 1, KEY)).toBe(true);
    expect(ownsByOwnMembership([inheritedOnly(2, 2)], 2, KEY)).toBe(false);
    expect(ownsByOwnMembership([companyRow(3, 1)], 3, "TierRoleId")).toBe(true);
  });
});

describe("reloadMemberRows", () => {
  const rows = [own(1, 1), inheritedOnly(2, 3)];
  const failing = (statusCode: number) => () =>
    Promise.reject(Object.assign(new Error("refused"), { statusCode }));

  test("gives the rows of a list the caller can still read", async () => {
    expect(await reloadMemberRows(() => Promise.resolve({ Tier_Users: rows }), "Tier_Users")).toBe(
      rows,
    );
  });

  test.each([401, 403])("gives null when the list answers %i", async (code) => {
    expect(await reloadMemberRows(failing(code), "Boundary_Users")).toBeNull();
  });

  test("gives null when the list is gone", async () => {
    expect(await reloadMemberRows(() => Promise.resolve(null), "Boundary_Users")).toBeNull();
  });

  test("passes any other failure on", async () => {
    await expect(reloadMemberRows(failing(500), "Tier_Users")).rejects.toMatchObject({
      statusCode: 500,
    });
  });
});

describe("latestMemberReload", () => {
  function deferred<T>() {
    let settle!: { resolve: (value: T) => void; reject: (error: unknown) => void };
    const promise = new Promise<T>((resolve, reject) => (settle = { resolve, reject }));
    return { promise, ...settle };
  }
  const listOf = (...ids: number[]) => ({ Tier_Users: ids.map((id) => own(id, 3)) });

  test("an older reload that finishes last is superseded and the newer rows stand", async () => {
    const reload = latestMemberReload();
    const older = deferred<Record<string, unknown>>();
    const newer = deferred<Record<string, unknown>>();
    const first = reload(() => older.promise, "Tier_Users");
    const second = reload(() => newer.promise, "Tier_Users");

    newer.resolve(listOf(1));
    older.resolve(listOf(1, 3));

    expect(await second).toEqual({ kind: "rows", rows: listOf(1).Tier_Users });
    expect(await first).toEqual({ kind: "superseded" });
  });

  test("a superseded reload that lost access or failed is ignored", async () => {
    const reload = latestMemberReload();
    const lost = deferred<Record<string, unknown>>();
    const failed = deferred<Record<string, unknown>>();
    const first = reload(() => lost.promise, "Tier_Users");
    const second = reload(() => failed.promise, "Tier_Users");
    const third = reload(() => Promise.resolve(listOf(1)), "Tier_Users");

    lost.reject(Object.assign(new Error("refused"), { statusCode: 401 }));
    failed.reject(Object.assign(new Error("down"), { statusCode: 500 }));

    expect(await third).toEqual({ kind: "rows", rows: listOf(1).Tier_Users });
    expect(await first).toEqual({ kind: "superseded" });
    expect(await second).toEqual({ kind: "superseded" });
  });

  test("the latest reload reports lost access and passes other failures on", async () => {
    const reload = latestMemberReload();

    expect(await reload(() => Promise.resolve(null), "Tier_Users")).toEqual({ kind: "lost" });
    await expect(
      reload(
        () => Promise.reject(Object.assign(new Error("down"), { statusCode: 500 })),
        "Tier_Users",
      ),
    ).rejects.toMatchObject({ statusCode: 500 });
  });
});
