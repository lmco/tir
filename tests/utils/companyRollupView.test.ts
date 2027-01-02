import { describe, expect, test } from "vitest";
import type { AdditiveCounts, CompanyRollup, UniqueCounts } from "~/types/boundarySummary";
import {
  coverageText,
  coveredBoundaries,
  fetchRollupState,
  mayOpenRow,
  readCompanyRollup,
  rowCountGroups,
  rowRollup,
  spokenCounts,
  type ExplorerRow,
  type RollupState,
} from "~/utils/companyRollupView";

function additive(n: number): AdditiveCounts {
  const controls = { Compliant: n, Non_Compliant: 2 * n, Not_Applicable: 0, Not_Reviewed: n };
  return {
    systemCount: n,
    totalCounts: { Open: 3 * n, NotAFinding: 5 * n, Not_Applicable: n, Not_Reviewed: 2 * n },
    totalSeverityCounts: { catI: n, catII: n, catIII: n },
    vulnTotalCounts: { Critical: n, High: 2 * n, Medium: 0, Low: n, None: 0 },
    auditCounts: controls,
    assessorCounts: controls,
  };
}

function unique(n: number): UniqueCounts {
  return {
    uniqueCounts: { Open: n, NotAFinding: n, Not_Applicable: n, Not_Reviewed: n },
    uniqueSeverityCounts: { catI: n, catII: n, catIII: n },
    vulnUniqueCounts: { Critical: n, High: n, Medium: n, Low: n, None: n },
  };
}

const response: CompanyRollup = {
  company: { id: 1, name: "Acme" },
  coverage: { boundariesCovered: 3, boundariesTotal: 6, companiesTotal: 3 },
  sumOfBoundaries: additive(7),
  uniqueAcrossBoundaries: unique(2),
  boundaries: [
    { id: 10, name: "One", ...additive(1), ...unique(1) },
    { id: 11, name: "Two", ...additive(2), ...unique(2) },
  ],
  boundariesWithoutRole: [{ id: 12, name: "Three" }],
  childCompanies: [
    {
      id: 10,
      name: "Child",
      coverage: { boundariesCovered: 1, boundariesTotal: 3, companiesTotal: 1 },
      sumOfBoundaries: additive(4),
      uniqueAcrossBoundaries: unique(2),
    },
  ],
  childCompaniesWithoutRole: [{ id: 20, name: "Closed" }],
};

const row = (type: ExplorerRow["type"], id: number, myRoleId: number | null = 3): ExplorerRow => ({
  type,
  id,
  myRoleId,
});
const loaded: RollupState = { kind: "loaded", rollup: readCompanyRollup(response) };
const failing = (statusCode?: number) => () =>
  Promise.reject(Object.assign(new Error("refused"), { statusCode }));

describe("readCompanyRollup", () => {
  test.each([
    "totalCounts",
    "totalSeverityCounts",
    "vulnTotalCounts",
    "auditCounts",
    "assessorCounts",
  ] as const)("the %s tile equals the sum of the rows", (group) => {
    const { totals, rows } = readCompanyRollup(response);
    for (const [key, total] of Object.entries(totals[group])) {
      const sum = Object.values(rows).reduce(
        (n, { counts }) => n + (counts[group] as Record<string, number>)[key]!,
        0,
      );
      expect(total).toBe(sum);
    }
  });

  test("the systems tile equals the sum of the rows", () => {
    const { totals, rows } = readCompanyRollup(response);
    expect(totals.systemCount).toBe(
      Object.values(rows).reduce((n, { counts }) => n + counts.systemCount, 0),
    );
  });

  test("unique tiles are the response's figures and not the sum of the rows", () => {
    const view = readCompanyRollup(response);
    const sumOfRowUniques = response.boundaries.reduce(
      (n, { uniqueCounts }) => n + uniqueCounts.Open,
      0,
    );

    expect(view.unique).toEqual(unique(2));
    expect(view.unique.uniqueCounts.Open).not.toBe(sumOfRowUniques);
  });

  test("a child company row has its subtotal and its own coverage", () => {
    expect(rowRollup(row("Company", 10), loaded)).toEqual({
      kind: "counts",
      counts: additive(4),
      coverage: { boundariesCovered: 1, boundariesTotal: 3, companiesTotal: 1 },
    });
  });

  test("a boundary with the id of a child company keeps its own counts and no coverage", () => {
    const boundary = rowRollup(row("Boundary", 10), loaded);

    expect(boundary).toMatchObject({ kind: "counts", counts: { systemCount: 1 } });
    expect(boundary).not.toHaveProperty("coverage");
  });
});

describe("fetchRollupState", () => {
  test("a response is loaded", async () => {
    expect(await fetchRollupState(() => Promise.resolve(response))).toEqual(loaded);
  });

  test("403 is the no-role state", async () => {
    expect(await fetchRollupState(failing(403))).toEqual({ kind: "noRole" });
  });

  test.each([401, 404, 500, undefined])("%s is a failure", async (statusCode) => {
    expect(await fetchRollupState(failing(statusCode))).toMatchObject({
      kind: "failed",
      error: { message: "refused" },
    });
  });
});

describe("rowRollup", () => {
  test("a boundary without a role has a marker and no numbers in every state", () => {
    const noRole = row("Boundary", 12, null);
    const text = "No role, not included in totals";

    expect(rowRollup(noRole, loaded)).toEqual({ kind: "marker", text });
    expect(rowRollup(noRole, { kind: "loading" })).toEqual({ kind: "marker", text });
    expect(rowRollup(noRole, { kind: "failed", error: null })).toEqual({ kind: "marker", text });
    expect(rowRollup(noRole, { kind: "noRole" })).toEqual({ kind: "marker", text: "No role" });
  });

  test("a child company without a role has the same marker", () => {
    expect(rowRollup(row("Company", 20, null), loaded)).toEqual({
      kind: "marker",
      text: "No role, not included in totals",
    });
  });

  test("a row whose role the rollup no longer sees is marked", () => {
    expect(rowRollup(row("Boundary", 12), loaded)).toEqual({
      kind: "marker",
      text: "No role, not included in totals",
    });
  });

  test("a row whose role is newer than the list has its counts", () => {
    expect(rowRollup(row("Boundary", 10, null), loaded)).toMatchObject({
      kind: "counts",
      counts: { systemCount: 1 },
    });
  });

  test("a row with a role shows nothing when there are no totals", () => {
    expect(rowRollup(row("Boundary", 10), { kind: "failed", error: null })).toEqual({
      kind: "none",
    });
    expect(rowRollup(row("Boundary", 10), { kind: "noRole" })).toEqual({ kind: "none" });
  });

  test("the top level marks no row", () => {
    expect(rowRollup(row("Company", 5, null), { kind: "hidden" })).toEqual({ kind: "none" });
  });
});

describe("rowCountGroups", () => {
  test("every number is spoken with its name, in the order of the header tiles", () => {
    const counts = {
      ...additive(1),
      totalSeverityCounts: { catI: 3, catII: 12, catIII: 40 },
      vulnTotalCounts: { Critical: 5, High: 4, Medium: 3, Low: 2, None: 1 },
    };
    const spoken = rowCountGroups(counts, "Systems").map((group) => [
      group.label,
      spokenCounts(group),
    ]);

    expect(spoken).toEqual([
      ["Systems", "1"],
      ["Open", "3, CAT I 3, CAT II 12, CAT III 40"],
      ["Vulns", "Critical 5, High 4, Medium 3, Low 2, None 1"],
    ]);
  });

  test("the numbers of the rows add up to the company totals", () => {
    const { totals, rows } = readCompanyRollup(response);
    const numbers = (counts: AdditiveCounts) =>
      rowCountGroups(counts, "Systems").flatMap(({ total, parts }) => [
        total ?? 0,
        ...parts.map(({ count }) => count),
      ]);
    const sums = Object.values(rows)
      .map(({ counts }) => numbers(counts))
      .reduce((sum, row) => sum.map((count, index) => count + row[index]!));

    expect(sums).toEqual(numbers(totals));
  });
});

describe("mayOpenRow", () => {
  const user = { isAdmin: false, atTopLevel: false };
  const admin = { isAdmin: true, atTopLevel: false };
  const loading: RollupState = { kind: "loading" };

  test("a row with a role opens", () => {
    expect(mayOpenRow(row("Boundary", 10), loading, user)).toBe(true);
    expect(mayOpenRow(row("Company", 5), loading, user)).toBe(true);
  });

  test("a boundary without a role opens for nobody", () => {
    expect(mayOpenRow(row("Boundary", 12, null), loading, user)).toBe(false);
    expect(mayOpenRow(row("Boundary", 12, null), loading, admin)).toBe(false);
  });

  test("a child company without a role opens only for an Admin", () => {
    expect(mayOpenRow(row("Company", 5, null), loading, user)).toBe(false);
    expect(mayOpenRow(row("Company", 5, null), loading, admin)).toBe(true);
  });

  test("a company at the top level opens for everyone", () => {
    expect(
      mayOpenRow(row("Company", 5, null), { kind: "hidden" }, { isAdmin: false, atTopLevel: true }),
    ).toBe(true);
  });

  test("loaded totals decide over the role in the list", () => {
    const roleGained = row("Boundary", 10, null);
    const roleLost = row("Boundary", 12);

    expect(mayOpenRow(roleGained, loaded, user)).toBe(true);
    expect(mayOpenRow(roleLost, loaded, user)).toBe(false);
    expect(mayOpenRow(roleLost, loaded, admin)).toBe(false);
    expect(mayOpenRow(row("Company", 20), loaded, user)).toBe(false);
    expect(mayOpenRow(row("Company", 20), loaded, admin)).toBe(true);
  });

  test("without totals the role in the list decides", () => {
    for (const state of [{ kind: "noRole" }, { kind: "failed", error: null }] as RollupState[]) {
      expect(mayOpenRow(row("Boundary", 12), state, user)).toBe(true);
      expect(mayOpenRow(row("Boundary", 10, null), state, user)).toBe(false);
    }
  });
});

describe("coverageText", () => {
  const text = (
    boundariesCovered: number,
    boundariesTotal: number,
    companiesTotal = 1,
    terms = { boundary: "Boundary", company: "Company" },
  ) => coverageText({ boundariesCovered, boundariesTotal, companiesTotal }, terms);

  test("states how many boundaries the totals cover", () => {
    expect(text(4, 7)).toBe("Totals cover 4 of 7 boundaries");
    expect(text(1, 1)).toBe("Totals cover 1 of 1 boundary");
    expect(text(0, 0)).toBe("No boundaries to total");
  });

  test("names the companies when there are child companies", () => {
    expect(text(4, 7, 3)).toBe("Totals cover 4 of 7 boundaries in 3 companies");
  });

  test("uses the configured terms", () => {
    expect(text(4, 7, 3, { boundary: "Enclave", company: "Program" })).toBe(
      "Totals cover 4 of 7 enclaves in 3 programs",
    );
  });

  test("a row states only the count", () => {
    const covered = (boundariesCovered: number, boundariesTotal: number) =>
      coveredBoundaries({ boundariesCovered, boundariesTotal, companiesTotal: 1 }, "Boundary");

    expect(covered(1, 3)).toBe("1 of 3 boundaries");
    expect(covered(0, 0)).toBe("No boundaries");
  });
});
