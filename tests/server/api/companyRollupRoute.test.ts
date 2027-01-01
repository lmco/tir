import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  ADMIN,
  EDITOR,
  OWNER,
  REVIEWER,
  openInheritanceDb,
  stamps,
  type InheritanceDb,
} from "../helpers/inheritanceDb";
import type { CompanyRollup } from "../../../types/boundarySummary";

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

let db: InheritanceDb;
let rollup: (event: unknown) => Promise<CompanyRollup>;
let acme: number;
let acmeBoundaries: { id: number; name: string }[];
let inheriting: { company: number; on: number[]; off: number };

const userCheck = vi.fn();

beforeAll(async () => {
  db = await openInheritanceDb();
  const permissionCheck = await import("~/server/utils/permissionCheck");
  userCheck.mockImplementation(permissionCheck.userCheck);
  vi.stubGlobal("getCookie", () => "session-id");
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("userCheck", userCheck);
  rollup = (await import("~/server/api/tiers/[tierId]/rollup.get")).default as never;

  const stig = await db.addStig("Operating System");
  const high = await db.addRule(stig, "high");
  const medium = await db.addRule(stig, "medium");
  const low = await db.addRule(stig, "low");
  const plugin = await db.addPlugin("web server", "High", "CVE-2026-2320");

  acme = (await db.Tier.create({ name: "Acme", ...stamps } as never)).id as number;
  acmeBoundaries = [];
  for (let n = 1; n <= 7; n++) {
    const boundary = await db.addBoundary(`Acme ${n}`, { TierId: acme });
    acmeBoundaries.push({ id: boundary.id, name: boundary.name });
    const system = await db.addSystem(boundary.id, `host${n}`);
    await db.applyStig(system, stig);
    const results =
      n === 2
        ? [
            { rule: high, status: "Open", statusOverride: "NotAFinding" },
            { rule: medium, status: "NotAFinding" },
            { rule: low, status: "Open" },
          ]
        : [
            { rule: high, status: "Open" },
            { rule: medium, status: "NotAFinding" },
          ];
    await db.addAssessment(system, stig, results);
    if (n === 1 || n === 5) await db.addReportItem(await db.addReport(system), plugin);
  }

  const first = await db.companyWithBoundary(true);
  const secondOn = await db.addBoundary("Inherits too", {
    TierId: first.company,
    inheritRoles: true,
  });
  const off = await db.addBoundary("Keeps its own members", { TierId: first.company });
  await db.addSystem(first.boundary, "inherited1");
  await db.addSystem(secondOn.id, "inherited2");
  await db.addSystem(off.id, "own1");
  inheriting = { company: first.company, on: [first.boundary, secondOn.id], off: off.id };
}, 60_000);

afterAll(() => db?.close());

function rollupOf(tierId: unknown, as: number) {
  caller.id = as;
  return rollup({
    path: `/api/tiers/${tierId}/rollup`,
    context: { requestId: "request-1", params: { tierId: String(tierId) } },
  });
}

async function acmeMember(boundaryNumbers: number[], UserRoleId?: number) {
  const user = await db.addUser(UserRoleId);
  await db.joinCompany(acme, user, REVIEWER);
  for (const n of boundaryNumbers) await db.joinBoundary(acmeBoundaries[n - 1]!.id, user, EDITOR);
  return user;
}

const acmeIds = (...numbers: number[]) => numbers.map((n) => acmeBoundaries[n - 1]!.id);
const acmeNamed = (...numbers: number[]) => numbers.map((n) => acmeBoundaries[n - 1]);

function sumOfRows(result: CompanyRollup) {
  const sum: Record<string, unknown> = {
    systemCount: result.boundaries.reduce((total, row) => total + row.systemCount, 0),
  };
  for (const group of ADDITIVE_GROUPS) {
    const keys = Object.keys(result.sumOfBoundaries[group]);
    sum[group] = Object.fromEntries(
      keys.map((key) => [
        key,
        result.boundaries.reduce(
          (total, row) => total + (row[group] as Record<string, number>)[key]!,
          0,
        ),
      ]),
    );
  }
  return sum;
}

describe("GET /api/tiers/:tierId/rollup", () => {
  test("totals every boundary for a member of all of them", async () => {
    const result = await rollupOf(acme, await acmeMember([1, 2, 3, 4, 5, 6, 7]));

    expect(result.company).toEqual({ id: acme, name: "Acme" });
    expect(result.coverage).toEqual({
      boundariesCovered: 7,
      boundariesTotal: 7,
      companiesTotal: 1,
    });
    expect(result.boundaries.map((row) => row.id)).toEqual(acmeIds(1, 2, 3, 4, 5, 6, 7));
    expect(result.boundariesWithoutRole).toEqual([]);
    expect(result.childCompanies).toEqual([]);
    expect(result.childCompaniesWithoutRole).toEqual([]);
    expect(result.sumOfBoundaries).toEqual({
      systemCount: 7,
      totalCounts: { ...noFindings, Open: 7, NotAFinding: 8 },
      totalSeverityCounts: { catI: 6, catII: 0, catIII: 1 },
      vulnTotalCounts: { ...noVulns, High: 2 },
      auditCounts: expect.any(Object),
      assessorCounts: expect.any(Object),
    });
    expect(result.sumOfBoundaries).toEqual(sumOfRows(result));
  });

  test("counts a rule or plugin shared by boundaries once in the company unique counts", async () => {
    const result = await rollupOf(acme, await acmeMember([1, 2, 3, 4, 5, 6, 7]));
    const sumOfRowUniques = (pick: (row: CompanyRollup["boundaries"][number]) => number) =>
      result.boundaries.reduce((n, row) => n + pick(row), 0);

    expect(sumOfRowUniques((row) => row.uniqueCounts.Open)).toBe(7);
    expect(sumOfRowUniques((row) => row.vulnUniqueCounts.High)).toBe(2);
    expect(result.uniqueAcrossBoundaries).toEqual({
      uniqueCounts: { ...noFindings, Open: 2, NotAFinding: 1 },
      uniqueSeverityCounts: { catI: 1, catII: 0, catIII: 1 },
      vulnUniqueCounts: { ...noVulns, High: 1 },
    });
  });

  test("totals 4 of 7 boundaries and names the other 3 without numbers", async () => {
    const result = await rollupOf(acme, await acmeMember([1, 3, 5, 7]));

    expect(result.coverage).toEqual({
      boundariesCovered: 4,
      boundariesTotal: 7,
      companiesTotal: 1,
    });
    expect(result.boundaries.map((row) => row.id)).toEqual(acmeIds(1, 3, 5, 7));
    expect(result.boundariesWithoutRole).toEqual(acmeNamed(2, 4, 6));
    expect(result.sumOfBoundaries).toEqual(sumOfRows(result));
    expect(result.sumOfBoundaries).toMatchObject({
      systemCount: 4,
      totalCounts: { ...noFindings, Open: 4, NotAFinding: 4 },
      totalSeverityCounts: { ...noSeverities, catI: 4 },
      vulnTotalCounts: { ...noVulns, High: 2 },
    });
    expect(result.boundaries[0]).toMatchObject({
      id: acmeBoundaries[0]!.id,
      name: "Acme 1",
      systemCount: 1,
      totalCounts: { ...noFindings, Open: 1, NotAFinding: 1 },
      vulnTotalCounts: { ...noVulns, High: 1 },
    });
  });

  test("leaves the rules of a hidden boundary out of the company unique counts", async () => {
    const result = await rollupOf(acme, await acmeMember([1, 3, 5, 7]));

    expect(result.uniqueAcrossBoundaries).toEqual({
      uniqueCounts: { ...noFindings, Open: 1, NotAFinding: 1 },
      uniqueSeverityCounts: { ...noSeverities, catI: 1 },
      vulnUniqueCounts: { ...noVulns, High: 1 },
    });
  });

  test("gives a hidden boundary only its id and name", async () => {
    const result = await rollupOf(acme, await acmeMember([1]));

    for (const row of result.boundariesWithoutRole) {
      expect(Object.keys(row).sort()).toEqual(["id", "name"]);
    }
    expect(result.boundariesWithoutRole).toHaveLength(6);
  });

  test("names every boundary with zero totals for a company member without boundary roles", async () => {
    const result = await rollupOf(acme, await acmeMember([]));

    expect(result.coverage).toEqual({
      boundariesCovered: 0,
      boundariesTotal: 7,
      companiesTotal: 1,
    });
    expect(result.boundaries).toEqual([]);
    expect(result.boundariesWithoutRole).toEqual(acmeNamed(1, 2, 3, 4, 5, 6, 7));
    expect(result.sumOfBoundaries.systemCount).toBe(0);
    expect(result.sumOfBoundaries.totalCounts).toEqual(noFindings);
    expect(result.uniqueAcrossBoundaries.uniqueCounts).toEqual(noFindings);
  });

  test("refuses a global Admin without a role like any other caller", async () => {
    await expect(rollupOf(acme, await db.addUser(ADMIN))).rejects.toMatchObject({
      statusCode: 403,
      data: { code: "FORBIDDEN", message: "A role on this company is required." },
    });
  });

  test("counts a boundary a global Admin holds a role on in a company they belong to", async () => {
    const admin = await acmeMember([4], ADMIN);

    const result = await rollupOf(acme, admin);

    expect(result.boundaries.map((row) => row.id)).toEqual(acmeIds(4));
    expect(result.coverage).toEqual({
      boundariesCovered: 1,
      boundariesTotal: 7,
      companiesTotal: 1,
    });
  });

  test("counts the boundaries a company role reaches through inheritance", async () => {
    const editor = await db.companyMember(inheriting.company, EDITOR);

    const result = await rollupOf(inheriting.company, editor);

    expect(result.boundaries.map((row) => row.id).sort()).toEqual([...inheriting.on].sort());
    expect(result.boundariesWithoutRole.map((row) => row.id)).toEqual([inheriting.off]);
    expect(result.coverage).toEqual({
      boundariesCovered: 2,
      boundariesTotal: 3,
      companiesTotal: 1,
    });
    expect(result.sumOfBoundaries.systemCount).toBe(2);
  });

  test("refuses a caller with no role on the company", async () => {
    const outsider = await db.addUser();

    await expect(rollupOf(acme, outsider)).rejects.toMatchObject({
      statusCode: 403,
      data: { code: "FORBIDDEN", message: "A role on this company is required." },
    });
  });

  test("refuses a boundary member who holds no role on the company", async () => {
    const boundaryOnly = await db.addUser();
    await db.joinBoundary(acmeBoundaries[0]!.id, boundaryOnly, OWNER);

    await expect(rollupOf(acme, boundaryOnly)).rejects.toMatchObject({ statusCode: 403 });
  });

  test("refuses a company that does not exist exactly as one without a role, also for an Admin", async () => {
    const refusalOf = (tierId: number, as: number) =>
      rollupOf(tierId, as).catch((error) => ({
        statusCode: error.statusCode,
        ...error.data,
        requestId: undefined,
      }));
    const outsider = await db.addUser();
    const admin = await db.addUser(ADMIN);

    const refusals = [
      await refusalOf(999999, outsider),
      await refusalOf(acme, outsider),
      await refusalOf(999999, admin),
    ];

    expect(refusals).toEqual(
      Array(3).fill({
        statusCode: 403,
        code: "FORBIDDEN",
        message: "A role on this company is required.",
        requestId: undefined,
      }),
    );
  });

  test.each(["abc", "0", "-2", "2147483648"])(
    "rejects the company id %s before checking roles",
    async (tierId) => {
      userCheck.mockClear();

      await expect(rollupOf(tierId, await db.addUser())).rejects.toMatchObject({
        statusCode: 400,
        data: { code: "VALIDATION_ERROR" },
      });
      expect(userCheck).not.toHaveBeenCalled();
    },
  );
});
