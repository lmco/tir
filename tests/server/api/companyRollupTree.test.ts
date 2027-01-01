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
import type { CompanyRollup, CompanySubtotal } from "../../../types/boundarySummary";

const caller = vi.hoisted(() => ({ id: 0 }));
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

const ADDITIVE_GROUPS = [
  "totalCounts",
  "totalSeverityCounts",
  "vulnTotalCounts",
  "auditCounts",
  "assessorCounts",
] as const;
const noFindings = { Open: 0, NotAFinding: 0, Not_Applicable: 0, Not_Reviewed: 0 };
const noSeverities = { catI: 0, catII: 0, catIII: 0 };
const noVulns = { Critical: 0, High: 0, Medium: 0, Low: 0, None: 0 };
const BOUNDARY_NAMES = ["P1", "P2", "A1", "A2", "G1", "B1", "E1"] as const;
type BoundaryName = (typeof BOUNDARY_NAMES)[number];

let db: InheritanceDb;
let rollup: (event: unknown) => Promise<CompanyRollup>;
const company: Record<string, number> = {};
const boundary = {} as Record<BoundaryName, number>;

beforeAll(async () => {
  db = await openInheritanceDb();
  const permissionCheck = await import("~/server/utils/permissionCheck");
  vi.stubGlobal("getCookie", () => "session-id");
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("userCheck", permissionCheck.userCheck);
  rollup = (await import("~/server/api/tiers/[tierId]/rollup.get")).default as never;

  const stig = await db.addStig("Operating System");
  const high = await db.addRule(stig, "high");
  const medium = await db.addRule(stig, "medium");
  const low = await db.addRule(stig, "low");
  const plugin = await db.addPlugin("web server", "High", "CVE-2026-2340");

  const addCompany = async (name: string, parentId: number | null) =>
    (await db.Tier.create({ name, parentId, ...stamps } as never)).id as number;
  company.root = await addCompany("Root Co", null);
  company.a = await addCompany("Child A", company.root);
  company.g = await addCompany("Grandchild G", company.a);
  company.b = await addCompany("Child B", company.root);
  company.e = await addCompany("Empty Child", company.root);
  company.flat = await addCompany("Flat Co", null);

  type Result = { rule: unknown; status: string; statusOverride?: string };
  const results: Record<BoundaryName, Result[]> = {
    P1: [{ rule: high, status: "Open" }],
    P2: [{ rule: medium, status: "NotAFinding" }],
    A1: [{ rule: high, status: "Open" }],
    A2: [
      { rule: high, status: "Open", statusOverride: "NotAFinding" },
      { rule: low, status: "Open" },
    ],
    G1: [
      { rule: high, status: "Open" },
      { rule: medium, status: "Open" },
    ],
    B1: [
      { rule: high, status: "NotAFinding" },
      { rule: low, status: "Open" },
    ],
    E1: [{ rule: low, status: "Open" }],
  };
  const companyOf: Record<BoundaryName, number> = {
    P1: company.root,
    P2: company.root,
    A1: company.a,
    A2: company.a,
    G1: company.g,
    B1: company.b,
    E1: company.e,
  };
  for (const name of BOUNDARY_NAMES) {
    boundary[name] = (await db.addBoundary(name, { TierId: companyOf[name] })).id as number;
    const system = await db.addSystem(boundary[name], `host-${name}`);
    await db.applyStig(system, stig);
    await db.addAssessment(system, stig, results[name] as never);
  }
  await db.addReportItem(await db.addReport(await systemOf("A1")), plugin);
  await db.addReportItem(await db.addReport(await systemOf("B1")), plugin, {
    statusOverride: "NotAFinding",
  });
}, 60_000);

afterAll(() => db?.close());

async function systemOf(name: BoundaryName) {
  return (await db.System.findOne({ where: { BoundaryId: boundary[name] } }))!;
}

function rollupOf(tierId: number, as: number) {
  caller.id = as;
  return rollup({
    path: `/api/tiers/${tierId}/rollup`,
    context: { requestId: "request-1", params: { tierId: String(tierId) } },
  });
}

type CompanyKey = "root" | "a" | "g" | "b" | "e";
const EVERY_COMPANY: CompanyKey[] = ["root", "a", "g", "b", "e"];

async function member(companies: CompanyKey[], names: BoundaryName[], UserRoleId?: number) {
  const user = await db.addUser(UserRoleId);
  for (const key of companies) await db.joinCompany(company[key]!, user, REVIEWER);
  for (const name of names) await db.joinBoundary(boundary[name], user, EDITOR);
  return user;
}

const refusalOf = (tierId: number, as: number) =>
  rollupOf(tierId, as).then(
    () => "answered",
    (error) => ({ statusCode: error.statusCode, ...error.data, requestId: undefined }),
  );

const REFUSAL = {
  statusCode: 403,
  code: "FORBIDDEN",
  message: "A role on this company is required.",
  requestId: undefined,
};

type Additive = CompanyRollup["sumOfBoundaries"];

function addUp(parts: Additive[]) {
  const sum: Record<string, unknown> = {
    systemCount: parts.reduce((total, part) => total + part.systemCount, 0),
  };
  for (const group of ADDITIVE_GROUPS) {
    const keys = Object.keys(parts[0]![group]);
    sum[group] = Object.fromEntries(
      keys.map((key) => [
        key,
        parts.reduce((total, part) => total + (part[group] as Record<string, number>)[key]!, 0),
      ]),
    );
  }
  return sum;
}

function ownRowsAndChildSubtotals(result: CompanyRollup): Additive[] {
  return [...result.boundaries, ...result.childCompanies.map((child) => child.sumOfBoundaries)];
}

const childNamed = (result: CompanyRollup, name: string) =>
  result.childCompanies.find((child) => child.name === name) as CompanySubtotal;

describe("GET /api/tiers/:tierId/rollup with child companies", () => {
  test("totals the whole tree for a member of every company and boundary in it", async () => {
    const result = await rollupOf(company.root!, await member(EVERY_COMPANY, [...BOUNDARY_NAMES]));

    expect(result.coverage).toEqual({
      boundariesCovered: 7,
      boundariesTotal: 7,
      companiesTotal: 5,
    });
    expect(result.boundaries.map((row) => row.name)).toEqual(["P1", "P2"]);
    expect(result.childCompanies.map((child) => child.name)).toEqual([
      "Child A",
      "Child B",
      "Empty Child",
    ]);
    expect(result.childCompaniesWithoutRole).toEqual([]);
    expect(result.sumOfBoundaries).toMatchObject({
      systemCount: 7,
      totalCounts: { ...noFindings, Open: 7, NotAFinding: 3 },
      totalSeverityCounts: { catI: 3, catII: 1, catIII: 3 },
      vulnTotalCounts: { ...noVulns, High: 1 },
    });
    expect(childNamed(result, "Child A")).toMatchObject({
      id: company.a,
      coverage: { boundariesCovered: 3, boundariesTotal: 3, companiesTotal: 2 },
      sumOfBoundaries: { systemCount: 3, totalCounts: { ...noFindings, Open: 4, NotAFinding: 1 } },
    });
  });

  test("makes the parent totals the sum of its own rows and its child subtotals", async () => {
    const callers: [CompanyKey[], BoundaryName[]][] = [
      [EVERY_COMPANY, [...BOUNDARY_NAMES]],
      [
        ["root", "a", "g"],
        ["P1", "A1", "G1"],
      ],
      [
        ["root", "a"],
        ["P1", "A1", "G1", "B1"],
      ],
    ];
    for (const [companies, names] of callers) {
      const result = await rollupOf(company.root!, await member(companies, names));
      expect(result.sumOfBoundaries).toEqual(addUp(ownRowsAndChildSubtotals(result)));
    }
  });

  test("counts a rule shared by companies once in the parent unique counts", async () => {
    const result = await rollupOf(company.root!, await member(EVERY_COMPANY, [...BOUNDARY_NAMES]));

    expect(result.uniqueAcrossBoundaries).toEqual({
      uniqueCounts: { ...noFindings, Open: 3 },
      uniqueSeverityCounts: { catI: 1, catII: 1, catIII: 1 },
      vulnUniqueCounts: { ...noVulns, High: 1 },
    });
    const parts = [
      ...result.boundaries.map((row) => row.uniqueSeverityCounts.catI),
      ...result.childCompanies.map(
        (child) => child.uniqueAcrossBoundaries.uniqueSeverityCounts.catI,
      ),
    ];
    expect(parts.reduce((sum, n) => sum + n, 0)).toBe(2);
  });

  test("keeps a rule open for a child company while an override closes it in one boundary", async () => {
    const result = await rollupOf(company.root!, await member(EVERY_COMPANY, [...BOUNDARY_NAMES]));

    expect(childNamed(result, "Child A").uniqueAcrossBoundaries).toEqual({
      uniqueCounts: { ...noFindings, Open: 3 },
      uniqueSeverityCounts: { catI: 1, catII: 1, catIII: 1 },
      vulnUniqueCounts: { ...noVulns, High: 1 },
    });
    expect(childNamed(result, "Child B").uniqueAcrossBoundaries).toEqual({
      uniqueCounts: { ...noFindings, Open: 1, NotAFinding: 1 },
      uniqueSeverityCounts: { ...noSeverities, catIII: 1 },
      vulnUniqueCounts: noVulns,
    });
  });

  test("gives a member of the parent and the child the child's own rollup as its row", async () => {
    const user = await member(["root", "a", "g"], ["P1", "A1", "G1"]);

    const parent = await rollupOf(company.root!, user);
    const child = await rollupOf(company.a!, user);

    const { id, name, ...row } = childNamed(parent, "Child A");
    expect({ id, name }).toEqual(child.company);
    expect(row).toEqual({
      coverage: child.coverage,
      sumOfBoundaries: child.sumOfBoundaries,
      uniqueAcrossBoundaries: child.uniqueAcrossBoundaries,
    });
    expect(row.coverage).toEqual({ boundariesCovered: 2, boundariesTotal: 3, companiesTotal: 2 });
    expect(row.sumOfBoundaries).toMatchObject({
      systemCount: 2,
      totalCounts: { ...noFindings, Open: 3 },
      totalSeverityCounts: { ...noSeverities, catI: 2, catII: 1 },
    });
  });

  test("names a child company the caller holds no company role on, whatever boundary roles they hold in it", async () => {
    const user = await member(["root"], ["P1", "A1", "G1"]);

    const result = await rollupOf(company.root!, user);

    expect(result.childCompanies).toEqual([]);
    expect(result.childCompaniesWithoutRole).toContainEqual({ id: company.a, name: "Child A" });
    expect(result.coverage).toEqual({
      boundariesCovered: 1,
      boundariesTotal: 7,
      companiesTotal: 5,
    });
    expect(result.sumOfBoundaries).toMatchObject({
      systemCount: 1,
      totalCounts: { ...noFindings, Open: 1 },
    });
    expect(result.uniqueAcrossBoundaries.uniqueSeverityCounts).toEqual({
      ...noSeverities,
      catI: 1,
    });
    expect(await refusalOf(company.a!, user)).toEqual(REFUSAL);
  });

  test("refuses a boundary member with no company role on the company holding the boundary", async () => {
    const user = await member([], ["A1"]);

    expect(await refusalOf(company.a!, user)).toEqual(REFUSAL);
    expect(await refusalOf(company.root!, user)).toEqual(REFUSAL);
  });

  test("keeps a grandchild out of the parent when the child in between has no company role", async () => {
    const user = await member(["root", "g"], ["G1"]);

    const parent = await rollupOf(company.root!, user);
    const grandchild = await rollupOf(company.g!, user);

    expect(parent.childCompanies).toEqual([]);
    expect(parent.childCompaniesWithoutRole).toContainEqual({ id: company.a, name: "Child A" });
    expect(parent.coverage.boundariesCovered).toBe(0);
    expect(parent.sumOfBoundaries.systemCount).toBe(0);
    expect(grandchild.boundaries.map((row) => row.id)).toEqual([boundary.G1]);
    expect(await refusalOf(company.a!, user)).toEqual(REFUSAL);
  });

  test("counts a boundary three levels down only with a role on it", async () => {
    const withG1 = await rollupOf(company.root!, await member(["root", "a", "g"], ["G1"]));
    const withoutG1 = await rollupOf(company.root!, await member(["root", "a", "g"], ["A1"]));

    expect(childNamed(withG1, "Child A")).toMatchObject({
      coverage: { boundariesCovered: 1, boundariesTotal: 3 },
      sumOfBoundaries: { systemCount: 1, totalCounts: { ...noFindings, Open: 2 } },
    });
    expect(childNamed(withoutG1, "Child A")).toMatchObject({
      coverage: { boundariesCovered: 1, boundariesTotal: 3 },
      sumOfBoundaries: {
        systemCount: 1,
        totalCounts: { ...noFindings, Open: 1 },
        totalSeverityCounts: { ...noSeverities, catI: 1 },
      },
      uniqueAcrossBoundaries: { uniqueSeverityCounts: { ...noSeverities, catI: 1 } },
    });
  });

  test("names every company and boundary without numbers for a member of the root only", async () => {
    const result = await rollupOf(company.root!, await member(["root"], []));

    expect(result.coverage).toEqual({
      boundariesCovered: 0,
      boundariesTotal: 7,
      companiesTotal: 5,
    });
    expect(result.boundaries).toEqual([]);
    expect(result.childCompanies).toEqual([]);
    expect(result.childCompaniesWithoutRole.map((child) => child.name)).toEqual([
      "Child A",
      "Child B",
      "Empty Child",
    ]);
    expect(result.sumOfBoundaries.totalCounts).toEqual(noFindings);
  });

  test("shows a child company the caller belongs to with zero numbers when no boundary in it is reachable", async () => {
    const user = await member(["root", "e"], ["P1"]);

    const parent = await rollupOf(company.root!, user);
    const child = await rollupOf(company.e!, user);

    const { id, name, ...row } = childNamed(parent, "Empty Child");
    expect({ id, name }).toEqual(child.company);
    expect(row.coverage).toEqual({ boundariesCovered: 0, boundariesTotal: 1, companiesTotal: 1 });
    expect(row.sumOfBoundaries.totalCounts).toEqual(noFindings);
    expect(row.uniqueAcrossBoundaries.uniqueCounts).toEqual(noFindings);
    expect(row).toEqual({
      coverage: child.coverage,
      sumOfBoundaries: child.sumOfBoundaries,
      uniqueAcrossBoundaries: child.uniqueAcrossBoundaries,
    });
  });

  test("refuses a global Admin without roles on a root, a child and an unknown company like anyone", async () => {
    const admin = await db.addUser(ADMIN);
    const outsider = await db.addUser();

    expect([
      await refusalOf(company.root!, admin),
      await refusalOf(company.a!, admin),
      await refusalOf(999999, admin),
      await refusalOf(company.root!, outsider),
      await refusalOf(999999, outsider),
    ]).toEqual(Array(5).fill(REFUSAL));
  });

  test("treats a global Admin who holds roles by those roles", async () => {
    const admin = await member(["root"], ["P1", "A1"], ADMIN);

    const result = await rollupOf(company.root!, admin);

    expect(result.boundaries.map((row) => row.name)).toEqual(["P1"]);
    expect(result.childCompanies).toEqual([]);
    expect(result.coverage.boundariesCovered).toBe(1);
  });

  test("leaks no numbers of a boundary or company the caller cannot reach", async () => {
    const result = await rollupOf(company.root!, await member(["root", "a"], ["P1", "A1", "G1"]));

    for (const row of [...result.boundariesWithoutRole, ...result.childCompaniesWithoutRole]) {
      expect(Object.keys(row).sort()).toEqual(["id", "name"]);
    }
    expect(childNamed(result, "Child A")).toMatchObject({
      coverage: { boundariesCovered: 1, boundariesTotal: 3 },
      sumOfBoundaries: { systemCount: 1, totalCounts: { ...noFindings, Open: 1 } },
    });
    expect(result.uniqueAcrossBoundaries.uniqueSeverityCounts).toEqual({
      ...noSeverities,
      catI: 1,
    });
  });

  test("runs as many queries for a three-level tree as for a company without children", async () => {
    const user = await member(EVERY_COMPANY, [...BOUNDARY_NAMES]);
    await db.joinCompany(company.flat!, user, REVIEWER);
    const flatBoundary = await db.addBoundary("Flat 1", { TierId: company.flat });
    await db.joinBoundary(flatBoundary.id, user, EDITOR);
    const query = vi.spyOn(db.sequelize, "query");

    const queriesFor = async (tierId: number) => {
      query.mockClear();
      await rollupOf(tierId, user);
      return query.mock.calls.length;
    };

    try {
      const flat = await queriesFor(company.flat!);
      expect(await queriesFor(company.root!)).toBe(flat);
      expect(flat).toBeLessThanOrEqual(14);
    } finally {
      query.mockRestore();
    }
  });
});

describe("a loop in parentId", () => {
  test("stops at a company already visited", async () => {
    const first = (await db.Tier.create({ name: "Loop 1", ...stamps } as never)).id as number;
    const second = (await db.Tier.create({ name: "Loop 2", parentId: first, ...stamps } as never))
      .id as number;
    await db.Tier.update({ parentId: second }, { where: { id: first } });
    const firstBoundary = await db.addBoundary("Loop 1 boundary", { TierId: first });
    const secondBoundary = await db.addBoundary("Loop 2 boundary", { TierId: second });
    const user = await db.addUser();
    await db.joinCompany(first, user, REVIEWER);
    await db.joinCompany(second, user, REVIEWER);
    await db.joinBoundary(firstBoundary.id, user, EDITOR);
    await db.joinBoundary(secondBoundary.id, user, EDITOR);

    const result = await rollupOf(first, user);

    expect(result.coverage).toEqual({
      boundariesCovered: 2,
      boundariesTotal: 2,
      companiesTotal: 2,
    });
    expect(result.boundaries.map((row) => row.id)).toEqual([firstBoundary.id]);
    expect(result.childCompanies.map((child) => child.id)).toEqual([second]);
    expect(result.childCompanies[0]!.coverage.companiesTotal).toBe(1);
  });

  test("leaves out a company that is its own parent", async () => {
    const self = (await db.Tier.create({ name: "Own parent", ...stamps } as never)).id as number;
    await db.Tier.update({ parentId: self }, { where: { id: self } });
    const own = await db.addBoundary("Own parent boundary", { TierId: self });
    const user = await db.addUser();
    await db.joinCompany(self, user, REVIEWER);
    await db.joinBoundary(own.id, user, EDITOR);

    const result = await rollupOf(self, user);

    expect(result.coverage).toEqual({
      boundariesCovered: 1,
      boundariesTotal: 1,
      companiesTotal: 1,
    });
    expect(result.childCompanies).toEqual([]);
    expect(result.childCompaniesWithoutRole).toEqual([]);
  });
});

describe("company roles inherited through the parent chain", () => {
  const rowFor = (result: CompanyRollup, id: number) =>
    result.childCompanies.find((child) => child.id === id);

  async function inheritingTree() {
    const parent = await db.addCompany();
    const inheriting = await db.addCompany(parent, true);
    const closed = await db.addCompany(parent, false);
    const user = await db.addUser();
    await db.joinCompany(parent, user, EDITOR);
    return { parent, inheriting, closed, user };
  }

  test("lets a parent member see and open a child company that inherits roles", async () => {
    const { parent, inheriting, user } = await inheritingTree();
    const boundaryOn = await db.addBoundaryTo(inheriting, true);

    const parentRollup = await rollupOf(parent, user);
    const childRollup = await rollupOf(inheriting, user);

    const { id, name, ...row } = rowFor(parentRollup, inheriting)!;
    expect({ id, name }).toEqual(childRollup.company);
    expect(row.coverage).toEqual({ boundariesCovered: 1, boundariesTotal: 1, companiesTotal: 1 });
    expect(row).toEqual({
      coverage: childRollup.coverage,
      sumOfBoundaries: childRollup.sumOfBoundaries,
      uniqueAcrossBoundaries: childRollup.uniqueAcrossBoundaries,
    });
    expect(childRollup.boundaries.map((boundary) => boundary.id)).toEqual([boundaryOn]);
  });

  test("names a child company with the option off and refuses its rollup to the same member", async () => {
    const { parent, closed, user } = await inheritingTree();
    const ownRole = await db.addBoundaryTo(closed, false);
    await db.joinBoundary(ownRole, user, EDITOR);

    const parentRollup = await rollupOf(parent, user);

    expect(rowFor(parentRollup, closed)).toBeUndefined();
    expect(parentRollup.childCompaniesWithoutRole.map((child) => child.id)).toContain(closed);
    expect(parentRollup.coverage.boundariesCovered).toBe(0);
    expect(await refusalOf(closed, user)).toEqual(REFUSAL);
  });

  test("counts a boundary in an inheriting child only when the boundary inherits or the caller holds a role on it", async () => {
    const { parent, inheriting, user } = await inheritingTree();
    const boundaryOn = await db.addBoundaryTo(inheriting, true);
    const boundaryOff = await db.addBoundaryTo(inheriting, false);
    const boundaryOffWithRole = await db.addBoundaryTo(inheriting, false);
    await db.joinBoundary(boundaryOffWithRole, user, REVIEWER);

    const childRollup = await rollupOf(inheriting, user);
    const parentRollup = await rollupOf(parent, user);

    expect(childRollup.boundaries.map((boundary) => boundary.id).sort()).toEqual(
      [boundaryOn, boundaryOffWithRole].sort(),
    );
    expect(childRollup.boundariesWithoutRole.map((boundary) => boundary.id)).toEqual([boundaryOff]);
    expect(rowFor(parentRollup, inheriting)!.coverage).toEqual({
      boundariesCovered: 2,
      boundariesTotal: 3,
      companiesTotal: 1,
    });
  });

  test("follows a three-level chain with the option on at both links, an Owner arriving as Co-owner", async () => {
    const top = await db.addCompany();
    const middle = await db.addCompany(top, true);
    const bottom = await db.addCompany(middle, true);
    const deep = await db.addBoundaryTo(bottom, true);
    const owner = await db.addUser();
    await db.joinCompany(top, owner, OWNER);

    const topRollup = await rollupOf(top, owner);
    const bottomRollup = await rollupOf(bottom, owner);
    const { effectiveCompanyRole } = await import("~/server/auth/effectiveRole");

    expect(rowFor(topRollup, middle)!.coverage).toEqual({
      boundariesCovered: 1,
      boundariesTotal: 1,
      companiesTotal: 2,
    });
    expect(topRollup.coverage.boundariesCovered).toBe(1);
    expect(bottomRollup.boundaries.map((boundary) => boundary.id)).toEqual([deep]);
    expect((await effectiveCompanyRole(owner, bottom))?.TierRoleId).toBe(CO_OWNER);
  });

  test("cuts off a grandchild when the link above it has the option off", async () => {
    const top = await db.addCompany();
    const middle = await db.addCompany(top, false);
    const bottom = await db.addCompany(middle, true);
    await db.addBoundaryTo(bottom, true);
    const member = await db.addUser();
    await db.joinCompany(top, member, EDITOR);

    const topRollup = await rollupOf(top, member);

    expect(topRollup.childCompaniesWithoutRole.map((child) => child.id)).toEqual([middle]);
    expect(topRollup.coverage.boundariesCovered).toBe(0);
    expect(await refusalOf(bottom, member)).toEqual(REFUSAL);
  });

  test("runs as many queries for an inheriting chain of three as for one inheriting child", async () => {
    const shallowTop = await db.addCompany();
    const shallowChild = await db.addCompany(shallowTop, true);
    await db.addBoundaryTo(shallowChild, true);
    const deepTop = await db.addCompany();
    const deepMiddle = await db.addCompany(deepTop, true);
    const deepBottom = await db.addCompany(deepMiddle, true);
    await db.addBoundaryTo(deepMiddle, true);
    await db.addBoundaryTo(deepBottom, true);
    const user = await db.addUser();
    await db.joinCompany(shallowTop, user, EDITOR);
    await db.joinCompany(deepTop, user, EDITOR);

    const shallow = await db.countQueries(() => rollupOf(shallowTop, user));
    const deep = await db.countQueries(() => rollupOf(deepTop, user));

    expect(deep).toBe(shallow);
    expect(shallow).toBeLessThanOrEqual(18);
  });
});
