import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  COMPLIANT,
  NESSUS_CRITICAL,
  NON_COMPLIANT,
  NOT_APPLICABLE,
  openSummaryDb,
  type SummaryDb,
} from "../helpers/summaryDb";
import type { BoundarySumary } from "../../../types/boundarySummary";

const EVALUATED = "2026-12-05T10:00:00.000Z";
const noFindings = { Open: 0, NotAFinding: 0, Not_Applicable: 0, Not_Reviewed: 0 };
const noSeverities = { catI: 0, catII: 0, catIII: 0 };
const noControlFindings = { Compliant: 0, Non_Compliant: 0, Not_Applicable: 0, Not_Reviewed: 0 };

let db: SummaryDb;
let getBoundarySummary: (boundaryId: number) => Promise<BoundarySumary>;
let summary: BoundarySumary;
let ids: Record<string, number>;

async function rowCounts() {
  const counts: Record<string, number> = {};
  for (const [name, model] of Object.entries(db.sequelize.models)) {
    counts[name] = await model.count();
  }
  return counts;
}

beforeAll(async () => {
  db = await openSummaryDb();
  ({ getBoundarySummary } = await import("../../../server/utils/boundarySummary"));
  const { createControlRecords } = await import("../../../server/utils/controls");

  const rev5 = await db.addRevision("rev5");
  await db.addControl(rev5.id, "Access Control", "AC-1", 1);
  await db.addControl(rev5.id, "Audit and Accountability", "AU-2");

  const boundary = await db.addBoundary("Populated");
  const web = await db.addSystem(boundary.id, "web1");
  const database = await db.addSystem(boundary.id, "db1");
  const bare = await db.addSystem(boundary.id, "bare1");

  const os = await db.addStig("Operating System");
  const high = await db.addRule(os, "high");
  const medium = await db.addRule(os, "medium");
  const low = await db.addRule(os, "low");
  const app = await db.addStig("Application");
  const appMedium = await db.addRule(app, "medium");

  await db.applyStig(web, os);
  await db.applyStig(web, app);
  await db.applyStig(database, os);
  await db.applyStig(database, app);

  const replaced = await db.addAssessment(web, os, [
    { rule: high, status: "Open" },
    { rule: medium, status: "Open" },
    { rule: low, status: "Open" },
  ]);
  const current = await db.addAssessment(web, os, [
    { rule: high, status: "Open" },
    { rule: medium, status: "NotAFinding" },
    { rule: low, status: "Not_Reviewed" },
  ]);
  await replaced.update({ succeededByAssessmentId: current.id });
  await db.addAssessment(database, os, [
    { rule: high, status: "NotAFinding", statusOverride: "Open", severityOverride: "low" },
    { rule: medium, status: "Open" },
    { rule: low, status: "Not_Applicable" },
  ]);
  await db.addAssessment(web, app, [{ rule: appMedium, status: "Open", severityOverride: "high" }]);
  await db.addEvaluation(boundary.id, os.id, EVALUATED);

  const webScan = await db.addReport(web);
  const databaseScan = await db.addReport(database);
  const openOnTwoHosts = await db.addPlugin("open on two hosts", "High", "CVE-2026-0001");
  await db.addReportItem(webScan, openOnTwoHosts);
  await db.addReportItem(databaseScan, openOnTwoHosts);
  const closedByOverride = await db.addPlugin("closed by override", "Medium", "CVE-2026-0002");
  await db.addReportItem(webScan, closedByOverride, { statusOverride: "NotAFinding" });
  const raisedToCritical = await db.addPlugin("raised to critical", "Low", "CVE-2026-0003");
  await db.addReportItem(webScan, raisedToCritical, { severityOverride: NESSUS_CRITICAL });
  const withoutCve = await db.addPlugin("without a CVE", "Critical");
  await db.addReportItem(webScan, withoutCve);

  await createControlRecords(boundary.id, "5");
  const accessControlItem = await db.ControlRecordItem.findOne({
    where: { ControlEnhancementId: null },
    include: [
      { model: db.ControlRecord, where: { BoundaryId: boundary.id }, attributes: [] },
      { model: db.Control, where: { title: "AC-1" }, attributes: [] },
    ],
  });
  await accessControlItem!.update({
    ComplianceStatusId: COMPLIANT,
    AuditControlStatusId: NON_COMPLIANT,
    AssessorControlStatusId: NOT_APPLICABLE,
  });

  const neighbour = await db.addBoundary("Neighbour");
  const neighbourSystem = await db.addSystem(neighbour.id, "other1");
  await db.applyStig(neighbourSystem, os);
  await db.addAssessment(neighbourSystem, os, [{ rule: high, status: "Open" }]);
  await db.addReportItem(await db.addReport(neighbourSystem), openOnTwoHosts);

  ids = {
    boundary: boundary.id,
    neighbour: neighbour.id,
    web: web.id,
    database: database.id,
    bare: bare.id,
    os: os.id,
    app: app.id,
    openOnTwoHosts: openOnTwoHosts.id,
    closedByOverride: closedByOverride.id,
    raisedToCritical: raisedToCritical.id,
    withoutCve: withoutCve.id,
  };
  summary = await getBoundarySummary(boundary.id);
}, 60000);

afterAll(() => db?.close());

describe("getBoundarySummary on a populated boundary", () => {
  test("describes the boundary", () => {
    expect(summary.boundaryInfo).toMatchObject({
      id: ids.boundary,
      name: "Populated",
      StigLibraryId: db.library.id,
      stigLibrary: "library.zip",
      PolicyDocumentId: db.rev5Document.id,
      TierId: db.tier.id,
      Tier: "Company",
    });
    expect(summary.boundaryInfo.PolicyDocument?.version).toBe("5");
  });

  test("counts every current result once, with overrides applied", () => {
    expect(summary.totalCounts).toEqual({
      Open: 4,
      NotAFinding: 1,
      Not_Reviewed: 1,
      Not_Applicable: 1,
    });
    expect(summary.totalSeverityCounts).toEqual({ catI: 2, catII: 1, catIII: 1 });
  });

  test("collapses each rule to its worst status and severity across systems", () => {
    expect(summary.uniqueCounts).toEqual({ ...noFindings, Open: 3, Not_Reviewed: 1 });
    expect(summary.uniqueSeverityCounts).toEqual({ catI: 2, catII: 1, catIII: 0 });
  });

  test("lists each assessed STIG with its collapsed counts and evaluation date", () => {
    const byId = new Map(summary.boundaryView.map((stig) => [stig.id, stig]));
    expect(byId.size).toBe(2);
    expect(byId.get(ids.os)).toEqual({
      id: ids.os,
      title: "Operating System",
      version: "v2r3",
      date: "01 Dec 2026",
      lastUpdate: EVALUATED,
      findings: { ...noFindings, Open: 2, Not_Reviewed: 1 },
      severities: { catI: 1, catII: 1, catIII: 0 },
    });
    expect(byId.get(ids.app)).toEqual({
      id: ids.app,
      title: "Application",
      version: "v2r3",
      date: "01 Dec 2026",
      lastUpdate: "",
      findings: { ...noFindings, Open: 1 },
      severities: { catI: 1, catII: 0, catIII: 0 },
    });
  });

  test("lists each system with its results before overrides", () => {
    const byId = new Map(summary.systemView.map((system) => [system.id, system]));
    expect(byId.size).toBe(3);

    const web = byId.get(ids.web)!;
    expect(web).toMatchObject({
      name: "web1",
      override: true,
      findings: { Open: 2, NotAFinding: 1, Not_Reviewed: 1, Not_Applicable: 0 },
      severities: { catI: 1, catII: 1, catIII: 0 },
    });
    expect([...web.stigsApplied].sort()).toEqual([ids.os, ids.app].sort());

    const database = byId.get(ids.database)!;
    expect(database).toMatchObject({
      name: "db1",
      override: true,
      findings: { Open: 1, NotAFinding: 1, Not_Reviewed: 0, Not_Applicable: 1 },
      severities: { catI: 0, catII: 1, catIII: 0 },
    });
    expect([...database.stigsApplied].sort()).toEqual([ids.os, ids.app].sort());

    expect(byId.get(ids.bare)).toEqual({
      id: ids.bare,
      name: "bare1",
      override: false,
      stigsApplied: [],
      findings: noFindings,
      severities: noSeverities,
    });
  });

  test("lists plugins that have a CVE, open ones first", () => {
    const pluginIds = summary.vulnView.map((vuln) => vuln.id);
    expect([...pluginIds].sort()).toEqual(
      [ids.openOnTwoHosts, ids.closedByOverride, ids.raisedToCritical].sort(),
    );
    expect(pluginIds.at(-1)).toBe(ids.closedByOverride);

    const byId = new Map(summary.vulnView.map((vuln) => [vuln.id, vuln]));
    expect(byId.get(ids.openOnTwoHosts)).toMatchObject({
      pluginName: "open on two hosts",
      riskFactor: "High",
      riskOverride: false,
      status: "Open",
      Cves: [{ cveId: "CVE-2026-0001" }],
    });
    expect(
      byId
        .get(ids.openOnTwoHosts)!
        .NessusReportItems.map((item) => item.NessusReport.System.name)
        .sort(),
    ).toEqual(["db1", "web1"]);
    expect(byId.get(ids.closedByOverride)).toMatchObject({
      riskFactor: "Medium",
      status: "NotAFinding",
    });
    expect(byId.get(ids.raisedToCritical)).toMatchObject({
      riskFactor: "Critical",
      riskOverride: true,
      status: "Open",
    });
  });

  test("counts open plugins once and once per affected host", () => {
    expect(summary.vulnUniqueCounts).toEqual({ Critical: 1, High: 1, Medium: 0, Low: 0, None: 0 });
    expect(summary.vulnTotalCounts).toEqual({ Critical: 1, High: 2, Medium: 0, Low: 0, None: 0 });
  });

  test("lists one SCTM entry per control family", () => {
    const byFamily = new Map(summary.sctmView.map((entry) => [entry.controlFamilyName, entry]));
    expect(byFamily.size).toBe(2);
    expect(byFamily.get("Access Control")).toMatchObject({
      abbreviation: "AC",
      findings: { ...noControlFindings, Compliant: 1, Not_Reviewed: 1 },
    });
    expect(byFamily.get("Audit and Accountability")).toMatchObject({
      abbreviation: "AU",
      findings: { ...noControlFindings, Not_Reviewed: 1 },
    });
    expect(summary.auditCounts).toEqual({
      ...noControlFindings,
      Non_Compliant: 1,
      Not_Reviewed: 2,
    });
    expect(summary.assessorCounts).toEqual({
      ...noControlFindings,
      Not_Applicable: 1,
      Not_Reviewed: 2,
    });
  });

  test("leaves out the neighbouring boundary's results", async () => {
    const neighbour = await getBoundarySummary(ids.neighbour);
    expect(neighbour.totalCounts).toEqual({ ...noFindings, Open: 1 });
    expect(neighbour.systemView.map((system) => system.name)).toEqual(["other1"]);
    expect(neighbour.vulnTotalCounts).toEqual({ Critical: 0, High: 1, Medium: 0, Low: 0, None: 0 });
  });
});

describe("getBoundarySummary has no side effects", () => {
  test("writes nothing, even when the boundary has no control records", async () => {
    expect(await db.controlRecordCount(ids.neighbour)).toBe(0);
    const before = await rowCounts();

    const neighbour = await getBoundarySummary(ids.neighbour);

    expect(neighbour.sctmView).toEqual([]);
    expect(neighbour.auditCounts).toEqual(noControlFindings);
    expect(await rowCounts()).toEqual(before);
  });
});

describe("getBoundarySummary refuses", () => {
  test("a boundary that does not exist", async () => {
    await expect(getBoundarySummary(9999)).rejects.toMatchObject({
      statusCode: 404,
      statusMessage: "Boundary not Found. BoundaryId: 9999",
    });
  });

  test("a missing boundary with the id as the request spelled it", async () => {
    const { findBoundaryForSummary } = await import("../../../server/utils/boundarySummary");
    await expect(findBoundaryForSummary(123, "000123")).rejects.toMatchObject({
      statusCode: 404,
      statusMessage: "Boundary not Found. BoundaryId: 000123",
    });
  });

  test("a boundary with no STIG library", async () => {
    const boundary = await db.addBoundary("No library", { StigLibraryId: null });
    await expect(getBoundarySummary(boundary.id)).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: "Boundary does not have a Stig Library Associated.",
    });
  });

  test("a boundary whose policy document has no control revision", async () => {
    const boundary = await db.addBoundary("No controls", {
      PolicyDocumentId: db.documentWithoutControls.id,
    });
    await expect(getBoundarySummary(boundary.id)).rejects.toMatchObject({
      statusCode: 422,
      statusMessage: "Control Revision rev1 not found.",
    });
  });
});
