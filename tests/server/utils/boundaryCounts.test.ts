import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  COMPLIANT,
  NESSUS_CRITICAL,
  NON_COMPLIANT,
  NOT_APPLICABLE,
  NOT_REVIEWED,
  openSummaryDb,
  type SummaryDb,
} from "../helpers/summaryDb";
import type {
  BoundaryCounts,
  BoundaryCountsRollup,
  BoundarySumary,
  UniqueCounts,
} from "../../../types/boundarySummary";

const STATUSES = ["Open", "NotAFinding", "Not_Applicable", "Not_Reviewed"];
const SEVERITIES = ["high", "medium", "low"];
const RISK_FACTORS = ["None", "Low", "Medium", "High", "Critical"];
const CONTROL_STATUS_IDS = [null, COMPLIANT, NON_COMPLIANT, NOT_APPLICABLE, NOT_REVIEWED];
const stamps = {
  creationDate: "2026-12-01T00:00:00.000Z",
  lastUpdate: "2026-12-01T00:00:00.000Z",
};
const noFindings = { Open: 0, NotAFinding: 0, Not_Applicable: 0, Not_Reviewed: 0 };
const noSeverities = { catI: 0, catII: 0, catIII: 0 };
const noVulns = { Critical: 0, High: 0, Medium: 0, Low: 0, None: 0 };
const noControlFindings = { Compliant: 0, Non_Compliant: 0, Not_Applicable: 0, Not_Reviewed: 0 };

let db: SummaryDb;
let getBoundaryCounts: (
  boundaryIds: number[],
  groupOf?: Map<number, number>,
) => Promise<BoundaryCountsRollup>;
let getBoundarySummary: (boundaryId: number) => Promise<BoundarySumary>;
let createControlRecords: (boundaryId: number, version: string) => Promise<unknown>;
const RANDOM_BOUNDARIES = Array.from({ length: 6 }, (_, b) => `random boundary ${b}`);
const SHARING_BOUNDARIES = Array.from({ length: 3 }, (_, b) => `sharing boundary ${b}`);
type RuleResult = { status: string; statusOverride?: string; severityOverride?: string };
type PluginResult = { statusOverride?: string; severityOverride?: number };
type AcrossCase = {
  behaviour: string;
  pair: string;
  rule: { severity: string; inA: RuleResult; inB: RuleResult };
  plugin: { riskFactor: string; inA: PluginResult; inB: PluginResult };
  company: UniqueCounts;
};

const ACROSS_CASES: AcrossCase[] = [
  {
    behaviour: "counts it open while one boundary has it open and another closes it by override",
    pair: "closed in B",
    rule: {
      severity: "medium",
      inA: { status: "Open" },
      inB: { status: "Open", statusOverride: "NotAFinding" },
    },
    plugin: { riskFactor: "High", inA: {}, inB: { statusOverride: "NotAFinding" } },
    company: {
      uniqueCounts: { ...noFindings, Open: 1 },
      uniqueSeverityCounts: { ...noSeverities, catII: 1 },
      vulnUniqueCounts: { ...noVulns, High: 1 },
    },
  },
  {
    behaviour: "does not count it open when every boundary has it closed",
    pair: "closed everywhere",
    rule: {
      severity: "medium",
      inA: { status: "NotAFinding" },
      inB: { status: "Open", statusOverride: "Not_Applicable" },
    },
    plugin: {
      riskFactor: "High",
      inA: { statusOverride: "NotAFinding" },
      inB: { statusOverride: "Not_Applicable" },
    },
    company: {
      uniqueCounts: { ...noFindings, NotAFinding: 1 },
      uniqueSeverityCounts: noSeverities,
      vulnUniqueCounts: noVulns,
    },
  },
  {
    behaviour: "keeps the severity of the boundary where it is open when another lowers it",
    pair: "lowered in B",
    rule: {
      severity: "high",
      inA: { status: "Open" },
      inB: { status: "Open", severityOverride: "low" },
    },
    plugin: { riskFactor: "High", inA: {}, inB: { severityOverride: 1 } },
    company: {
      uniqueCounts: { ...noFindings, Open: 1 },
      uniqueSeverityCounts: { ...noSeverities, catI: 1 },
      vulnUniqueCounts: { ...noVulns, High: 1 },
    },
  },
  {
    behaviour: "ignores a severity override in a boundary where it is closed",
    pair: "raised where closed",
    rule: {
      severity: "low",
      inA: { status: "Open" },
      inB: { status: "Open", statusOverride: "NotAFinding", severityOverride: "high" },
    },
    plugin: {
      riskFactor: "Low",
      inA: {},
      inB: { statusOverride: "NotAFinding", severityOverride: NESSUS_CRITICAL },
    },
    company: {
      uniqueCounts: { ...noFindings, Open: 1 },
      uniqueSeverityCounts: { ...noSeverities, catIII: 1 },
      vulnUniqueCounts: { ...noVulns, Low: 1 },
    },
  },
  {
    behaviour: "takes the highest severity among the boundaries where it is open",
    pair: "raised where open",
    rule: {
      severity: "low",
      inA: { status: "Open" },
      inB: { status: "Open", severityOverride: "high" },
    },
    plugin: { riskFactor: "Low", inA: {}, inB: { severityOverride: NESSUS_CRITICAL } },
    company: {
      uniqueCounts: { ...noFindings, Open: 1 },
      uniqueSeverityCounts: { ...noSeverities, catI: 1 },
      vulnUniqueCounts: { ...noVulns, Critical: 1 },
    },
  },
];
const pairOf = ({ pair }: AcrossCase) => [`${pair} A`, `${pair} B`];

const COMPARED = [
  "edge cases",
  ...RANDOM_BOUNDARIES,
  ...SHARING_BOUNDARIES,
  ...ACROSS_CASES.flatMap(pairOf),
  "empty boundary",
];
const WORST_FIRST = {
  uniqueCounts: ["Open", "Not_Reviewed", "NotAFinding", "Not_Applicable"],
  uniqueSeverityCounts: ["catI", "catII", "catIII"],
  vulnUniqueCounts: ["Critical", "High", "Medium", "Low", "None"],
} as const;
const ids: Record<string, number> = {};
let blankOnSqlite: "" | undefined;

function seededRandom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = seededRandom(231);
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
const sometimes = <T>(value: T, otherwise: T | undefined = undefined) =>
  random() < 0.3 ? value : otherwise;

function uniqueNumbers(summary: BoundarySumary): UniqueCounts {
  return {
    uniqueCounts: summary.uniqueCounts,
    uniqueSeverityCounts: summary.uniqueSeverityCounts,
    vulnUniqueCounts: summary.vulnUniqueCounts,
  };
}

function tileNumbers(summary: BoundarySumary): BoundaryCounts {
  return {
    systemCount: summary.systemView.length,
    totalCounts: summary.totalCounts,
    uniqueCounts: summary.uniqueCounts,
    totalSeverityCounts: summary.totalSeverityCounts,
    uniqueSeverityCounts: summary.uniqueSeverityCounts,
    vulnTotalCounts: summary.vulnTotalCounts,
    vulnUniqueCounts: summary.vulnUniqueCounts,
    auditCounts: summary.auditCounts,
    assessorCounts: summary.assessorCounts,
  };
}

async function setControlStatuses(boundaryId: number, statusIds: () => (number | null)[]) {
  const items = await db.ControlRecordItem.findAll({
    include: [{ model: db.ControlRecord, where: { BoundaryId: boundaryId }, attributes: [] }],
  });
  for (const item of items) {
    const [AuditControlStatusId, AssessorControlStatusId] = statusIds();
    await item.update({ AuditControlStatusId, AssessorControlStatusId });
  }
}

async function addEdgeCaseBoundary() {
  const boundary = await db.addBoundary("Edge cases");
  const web = await db.addSystem(boundary.id, "web1");
  const database = await db.addSystem(boundary.id, "db1");
  await db.addSystem(boundary.id, "bare1");

  const os = await db.addStig("Operating System");
  const high = await db.addRule(os, "high");
  const medium = await db.addRule(os, "medium");
  const low = await db.addRule(os, "low");
  const unrated = await db.addRule(os, "info");
  const sharedStig = await db.addStig("Shares a rule");
  await (sharedStig as any).addStigDatum(high);

  const outsideLibrary = await db.addStig("Outside the library");
  const outsideRule = await db.addRule(outsideLibrary, "high");
  await (db.library as any).removeStig(outsideLibrary);

  for (const system of [web, database]) {
    await db.applyStig(system, os);
    await db.applyStig(system, outsideLibrary);
  }

  const replaced = await db.addAssessment(web, os, [{ rule: high, status: "NotAFinding" }]);
  const current = await db.addAssessment(web, os, [
    { rule: high, status: "Open", statusOverride: "" },
    { rule: medium, status: "Not_Reviewed", severityOverride: blankOnSqlite },
    { rule: low, status: "Open", statusOverride: "Not_Applicable" },
    { rule: unrated, status: "Open" },
  ]);
  await replaced.update({ succeededByAssessmentId: current.id });
  await db.addAssessment(database, os, [
    { rule: high, status: "NotAFinding", statusOverride: "Open", severityOverride: "low" },
    { rule: low, status: "Not_Applicable", statusOverride: "Not_Reviewed" },
    { rule: unrated, status: "Open", severityOverride: "medium" },
  ]);
  await db.addAssessment(web, outsideLibrary, [{ rule: outsideRule, status: "Open" }]);

  const webScan = await db.addReport(web);
  const databaseScan = await db.addReport(database);
  const openOverClosed = await db.addPlugin("open beats closed", "High", "CVE-2026-1001");
  await db.addReportItem(webScan, openOverClosed, { statusOverride: "NotAFinding" });
  await db.addReportItem(databaseScan, openOverClosed, { statusOverride: "Open" });
  const lowered = await db.addPlugin("lowered to low", "Critical", "CVE-2026-1002");
  await db.addReportItem(webScan, lowered, { severityOverride: 1 });
  await db.addReportItem(databaseScan, lowered, { severityOverride: 0 });
  const highestOverride = await db.addPlugin("highest override wins", "None", "CVE-2026-1003");
  await db.addReportItem(webScan, highestOverride, { severityOverride: 2 });
  await db.addReportItem(databaseScan, highestOverride, { severityOverride: NESSUS_CRITICAL });
  const notReviewed = await db.addPlugin("not reviewed", "Medium", "CVE-2026-1004");
  await db.addReportItem(webScan, notReviewed, { statusOverride: "Not_Reviewed" });
  const blankOverride = await db.addPlugin("blank override", "Low", "CVE-2026-1005");
  await db.addReportItem(webScan, blankOverride, { statusOverride: blankOnSqlite });
  const twoCves = await db.addPlugin("two CVEs", "Medium", "CVE-2026-1006");
  const { Cve } = await import("../../../db/models/cve");
  const secondCve = await Cve.create({ cveId: "CVE-2026-1007", ...stamps } as never);
  await (secondCve as any).addNessusPlugin(twoCves);
  await db.addReportItem(webScan, twoCves);
  await db.addReportItem(databaseScan, twoCves);
  await db.addReportItem(webScan, await db.addPlugin("no CVE", "Critical"));

  await createControlRecords(boundary.id, "5");
  const statuses = [
    [COMPLIANT, NON_COMPLIANT],
    [NOT_APPLICABLE, null],
    [null, NOT_REVIEWED],
  ];
  await setControlStatuses(boundary.id, () => statuses.shift() ?? [null, null]);

  const rev4 = await db.addRevision("rev4");
  const family = await db.ControlFamily.findOne();
  const otherRevision = await db.ControlRecord.create({
    BoundaryId: boundary.id,
    ControlFamilyId: family!.id,
    ControlRevisionId: rev4.id,
    ...stamps,
  } as never);
  await db.ControlRecordItem.create({
    ControlRecordId: otherRevision.id,
    AuditControlStatusId: COMPLIANT,
    AssessorControlStatusId: COMPLIANT,
    ...stamps,
  } as never);

  return boundary;
}

async function addCaseBoundaries(across: AcrossCase) {
  const [nameA, nameB] = pairOf(across);
  const stig = await db.addStig(`${across.pair} STIG`);
  const rule = await db.addRule(stig, across.rule.severity);
  const plugin = await db.addPlugin(across.pair, across.plugin.riskFactor, `CVE-${across.pair}`);
  const sides = [
    [nameA, across.rule.inA, across.plugin.inA],
    [nameB, across.rule.inB, across.plugin.inB],
  ] as const;
  for (const [name, ruleResult, pluginResult] of sides) {
    const boundary = await db.addBoundary(name);
    const system = await db.addSystem(boundary.id, `${name} host`);
    await db.applyStig(system, stig);
    await db.addAssessment(system, stig, [{ rule, ...ruleResult }]);
    await db.addReportItem(await db.addReport(system), plugin, pluginResult);
    ids[name] = boundary.id;
  }
}

async function addRandomContent(name: string, library = db.library) {
  const stigs = [];
  for (let s = 0; s < 3; s++) {
    const stig = await db.addStig(`${name} STIG ${s}`);
    if (library !== db.library) {
      await (library as any).addStig(stig);
      await (db.library as any).removeStig(stig);
    }
    const rules = [];
    for (let r = 0; r < 2 + Math.floor(random() * 4); r++) {
      rules.push(await db.addRule(stig, pick(SEVERITIES)));
    }
    stigs.push({ stig, rules });
  }
  const plugins = [];
  for (let p = 0; p < 4; p++) {
    plugins.push(
      await db.addPlugin(
        `${name} plugin ${p}`,
        pick(RISK_FACTORS),
        sometimes(undefined, `CVE-${name}-${p}`),
      ),
    );
  }
  return { stigs, plugins };
}

async function addRandomBoundary(
  name: string,
  library = db.library,
  content?: Awaited<ReturnType<typeof addRandomContent>>,
) {
  const boundary = await db.addBoundary(name, { StigLibraryId: library.id });
  const { stigs, plugins } = content ?? (await addRandomContent(name, library));

  for (let n = 0; n < 1 + Math.floor(random() * 4); n++) {
    const system = await db.addSystem(boundary.id, `${name} host ${n}`);
    for (const { stig, rules } of stigs) {
      if (random() < 0.25) continue;
      await db.applyStig(system, stig);
      const results = () =>
        rules
          .filter(() => random() < 0.9)
          .map((rule) => ({
            rule,
            status: pick(STATUSES),
            statusOverride: sometimes(pick(["", ...STATUSES])),
            severityOverride: sometimes(pick([blankOnSqlite, ...SEVERITIES])),
          }));
      const assessment = await db.addAssessment(system, stig, results());
      if (random() < 0.3) {
        const successor = await db.addAssessment(system, stig, results());
        await assessment.update({ succeededByAssessmentId: successor.id });
      }
    }
    const scan = await db.addReport(system);
    for (const plugin of plugins) {
      if (random() < 0.3) continue;
      await db.addReportItem(scan, plugin, {
        statusOverride: sometimes(pick([blankOnSqlite, ...STATUSES])),
        severityOverride: sometimes(pick([0, 1, 2, 3, NESSUS_CRITICAL])),
      });
    }
  }

  await createControlRecords(boundary.id, "5");
  await setControlStatuses(boundary.id, () => [pick(CONTROL_STATUS_IDS), pick(CONTROL_STATUS_IDS)]);
  return boundary;
}

beforeAll(async () => {
  db = await openSummaryDb();
  blankOnSqlite = db.sequelize.getDialect() === "sqlite" ? "" : undefined;
  ({ getBoundaryCounts } = await import("../../../server/utils/boundaryCounts"));
  ({ getBoundarySummary } = await import("../../../server/utils/boundarySummary"));
  ({ createControlRecords } = await import("../../../server/utils/controls"));

  const rev5 = await db.addRevision("rev5");
  await db.addControl(rev5.id, "Access Control", "AC-1", 2);
  await db.addControl(rev5.id, "Audit and Accountability", "AU-2", 1);
  await db.addControl(rev5.id, "Configuration Management", "CM-6");

  ids["edge cases"] = (await addEdgeCaseBoundary()).id;

  const otherLibrary = await db.StigLibrary.create({
    filename: "other.zip",
    hash: "other",
    ...stamps,
  } as never);
  for (const [b, name] of RANDOM_BOUNDARIES.entries()) {
    const library = b % 3 === 2 ? otherLibrary : db.library;
    ids[name] = (await addRandomBoundary(`random${b}`, library)).id;
  }

  const sharedContent = await addRandomContent("shared");
  for (const [b, name] of SHARING_BOUNDARIES.entries()) {
    ids[name] = (await addRandomBoundary(`sharing${b}`, db.library, sharedContent)).id;
  }

  for (const across of ACROSS_CASES) await addCaseBoundaries(across);

  ids["empty boundary"] = (await db.addBoundary("Empty")).id;

  const noLibrary = await db.addBoundary("No library", { StigLibraryId: null });
  const noLibrarySystem = await db.addSystem(noLibrary.id, "lonely");
  const os = await db.addStig("No library OS");
  await db.addAssessment(noLibrarySystem, os, [
    { rule: await db.addRule(os, "high"), status: "Open" },
  ]);
  await db.addReportItem(
    await db.addReport(noLibrarySystem),
    await db.addPlugin("no library plugin", "High", "CVE-2026-2001"),
  );
  ids.noLibrary = noLibrary.id;

  const noRevision = await db.addBoundary("No control revision", {
    PolicyDocumentId: db.documentWithoutControls.id,
  });
  await db.addSystem(noRevision.id, "unrevised");
  ids.noRevision = noRevision.id;
}, 120000);

afterAll(() => db?.close());

describe("getBoundaryCounts matches getBoundarySummary", () => {
  test.each(COMPARED)("on the %s", async (name) => {
    const { byBoundary } = await getBoundaryCounts(COMPARED.map((compared) => ids[compared]));
    expect(byBoundary.get(ids[name])).toEqual(tileNumbers(await getBoundarySummary(ids[name])));
  });

  test("on the edge cases, whose expected numbers are worked out by hand", async () => {
    const counts = (await getBoundaryCounts([ids["edge cases"]])).byBoundary.get(ids["edge cases"]);
    expect(counts).toEqual({
      systemCount: 3,
      totalCounts: { Open: 4, NotAFinding: 0, Not_Applicable: 1, Not_Reviewed: 2 },
      uniqueCounts: { Open: 2, NotAFinding: 0, Not_Applicable: 0, Not_Reviewed: 2 },
      totalSeverityCounts: { catI: 1, catII: 1, catIII: 1 },
      uniqueSeverityCounts: { catI: 1, catII: 1, catIII: 0 },
      vulnTotalCounts: { ...noVulns, Critical: 2, High: 2, Medium: 2, Low: 3 },
      vulnUniqueCounts: { ...noVulns, Critical: 1, High: 1, Medium: 1, Low: 2 },
      auditCounts: { ...noControlFindings, Compliant: 1, Not_Applicable: 1 },
      assessorCounts: { ...noControlFindings, Non_Compliant: 1, Not_Reviewed: 1 },
    });
  });
});

describe("getBoundaryCounts", () => {
  test("returns nothing for no boundaries", async () => {
    expect(await getBoundaryCounts([])).toEqual({
      byBoundary: new Map(),
      uniqueAcrossBoundaries: {
        uniqueCounts: noFindings,
        uniqueSeverityCounts: noSeverities,
        vulnUniqueCounts: noVulns,
      },
      uniqueByGroup: new Map(),
    });
  });

  test("leaves out ids that are not boundaries", async () => {
    const { byBoundary } = await getBoundaryCounts([ids["edge cases"], 9999]);
    expect([...byBoundary.keys()]).toEqual([ids["edge cases"]]);
  });

  test("counts no STIG results for a boundary with no STIG library", async () => {
    const counts = (await getBoundaryCounts([ids.noLibrary])).byBoundary.get(ids.noLibrary);
    expect(counts).toMatchObject({
      systemCount: 1,
      totalCounts: noFindings,
      uniqueCounts: noFindings,
      totalSeverityCounts: noSeverities,
      vulnUniqueCounts: { ...noVulns, High: 1 },
    });
  });

  test("counts no controls for a boundary whose policy document has no control revision", async () => {
    const counts = (await getBoundaryCounts([ids.noRevision])).byBoundary.get(ids.noRevision);
    expect(counts).toMatchObject({
      systemCount: 1,
      auditCounts: noControlFindings,
      assessorCounts: noControlFindings,
    });
  });
});

describe("uniqueAcrossBoundaries", () => {
  test.each(COMPARED)("for the %s alone equals its own unique counts", async (name) => {
    const { uniqueAcrossBoundaries } = await getBoundaryCounts([ids[name]]);
    expect(uniqueAcrossBoundaries).toEqual(uniqueNumbers(await getBoundarySummary(ids[name])));
  });

  test.each(ACROSS_CASES)("for a rule $behaviour", async (across) => {
    const { uniqueAcrossBoundaries } = await getBoundaryCounts(pairOf(across).map((n) => ids[n]));
    expect(uniqueAcrossBoundaries.uniqueCounts).toEqual(across.company.uniqueCounts);
    expect(uniqueAcrossBoundaries.uniqueSeverityCounts).toEqual(
      across.company.uniqueSeverityCounts,
    );
  });

  test.each(ACROSS_CASES)("for a plugin $behaviour", async (across) => {
    const { uniqueAcrossBoundaries } = await getBoundaryCounts(pairOf(across).map((n) => ids[n]));
    expect(uniqueAcrossBoundaries.vulnUniqueCounts).toEqual(across.company.vulnUniqueCounts);
  });

  test.each([
    ["sharing boundaries", SHARING_BOUNDARIES],
    ["compared boundaries", COMPARED],
  ])(
    "for the %s is never more than their sum and never less than the largest, counted worst first",
    async (_, names) => {
      const { byBoundary, uniqueAcrossBoundaries } = await getBoundaryCounts(
        names.map((name) => ids[name]),
      );
      const boundaries = [...byBoundary.values()];
      for (const [group, keys] of Object.entries(WORST_FIRST)) {
        const field = group as keyof typeof WORST_FIRST;
        const count = (counts: UniqueCounts, key: string) =>
          (counts[field] as Record<string, number>)[key];
        let companyAtLeast = 0;
        const boundaryAtLeast = boundaries.map(() => 0);
        for (const key of keys) {
          const perBoundary = boundaries.map((counts) => count(counts, key));
          const company = count(uniqueAcrossBoundaries, key);
          expect(company).toBeLessThanOrEqual(perBoundary.reduce((sum, n) => sum + n, 0));
          companyAtLeast += company;
          perBoundary.forEach((n, b) => (boundaryAtLeast[b] += n));
          expect(companyAtLeast).toBeGreaterThanOrEqual(Math.max(...boundaryAtLeast));
        }
      }
    },
  );

  test("covers only the boundaries passed in", async () => {
    const closedInB = ids["closed in B B"];
    const { uniqueAcrossBoundaries } = await getBoundaryCounts([closedInB]);
    expect(uniqueAcrossBoundaries).toEqual({
      uniqueCounts: { ...noFindings, NotAFinding: 1 },
      uniqueSeverityCounts: noSeverities,
      vulnUniqueCounts: noVulns,
    });
  });
});

describe("uniqueByGroup", () => {
  test("for each group equals the unique counts across that group alone", async () => {
    const boundaryIds = COMPARED.map((name) => ids[name]!);
    const groupOf = new Map(boundaryIds.map((id, i) => [id, 1000 + (i % 3)]));

    const grouped = await getBoundaryCounts(boundaryIds, groupOf);

    const ungrouped = await getBoundaryCounts(boundaryIds);
    expect(grouped.byBoundary).toEqual(ungrouped.byBoundary);
    expect(grouped.uniqueAcrossBoundaries).toEqual(ungrouped.uniqueAcrossBoundaries);
    expect([...grouped.uniqueByGroup.keys()].sort()).toEqual([1000, 1001, 1002]);
    for (const [groupId, unique] of grouped.uniqueByGroup) {
      const members = boundaryIds.filter((id) => groupOf.get(id) === groupId);
      expect(unique).toEqual((await getBoundaryCounts(members)).uniqueAcrossBoundaries);
    }
  });

  test.each(ACROSS_CASES)(
    "keeps a rule and a plugin in its own group when it $behaviour",
    async (across) => {
      const [a, b] = pairOf(across).map((name) => ids[name]!);
      const { uniqueByGroup } = await getBoundaryCounts(
        [a!, b!],
        new Map([
          [a!, 1],
          [b!, 2],
        ]),
      );
      expect(uniqueByGroup.get(1)).toEqual((await getBoundaryCounts([a!])).uniqueAcrossBoundaries);
      expect(uniqueByGroup.get(2)).toEqual((await getBoundaryCounts([b!])).uniqueAcrossBoundaries);
    },
  );

  test("leaves a group whose boundaries are not passed in at zero", async () => {
    const edge = ids["edge cases"]!;
    const { uniqueByGroup } = await getBoundaryCounts([edge], new Map([[9999, 7]]));
    expect(uniqueByGroup).toEqual(
      new Map([
        [
          7,
          {
            uniqueCounts: noFindings,
            uniqueSeverityCounts: noSeverities,
            vulnUniqueCounts: noVulns,
          },
        ],
      ]),
    );
  });
});
