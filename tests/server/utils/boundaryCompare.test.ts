import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  COMPLIANT,
  NON_COMPLIANT,
  NOT_APPLICABLE,
  openSummaryDb,
  type SummaryDb,
} from "../helpers/summaryDb";
import type { BoundaryComparison } from "../../../types/boundaryCompare";

const stamps = {
  creationDate: "2026-12-01T00:00:00.000Z",
  lastUpdate: "2026-12-01T00:00:00.000Z",
};

let db: SummaryDb;
let compareBoundaries: (referenceId: number, targetId: number) => Promise<BoundaryComparison>;
let createControlRecords: (boundaryId: number, controlRev: string) => Promise<void>;
let ids: Record<string, number>;

const controlIds: Record<string, { ControlId: number; ControlEnhancementId: number | null }> = {};

async function setStatus(boundaryId: number, number: string, ComplianceStatusId: number) {
  const item = await db.ControlRecordItem.findOne({
    where: controlIds[number],
    include: [{ model: db.ControlRecord, where: { BoundaryId: boundaryId }, attributes: [] }],
  });
  await item!.update({ ComplianceStatusId });
}

async function addControl(revisionId: number, familyName: string, number: string, enhanced = 0) {
  const { control } = await db.addControl(revisionId, familyName, number, enhanced);
  controlIds[number] = { ControlId: control.id, ControlEnhancementId: null };
  if (!enhanced) return;
  const enhancement = await db.ControlEnhancement.findOne({ where: { ControlId: control.id } });
  controlIds[`${number}(1)`] = { ControlId: control.id, ControlEnhancementId: enhancement!.id };
}

async function rowCounts() {
  const counts: Record<string, number> = {};
  for (const [name, model] of Object.entries(db.sequelize.models)) {
    counts[name] = await model.count();
  }
  return counts;
}

const libraryNamed = (filename: string) =>
  db.StigLibrary.create({ filename, hash: filename, ...stamps } as never);

beforeAll(async () => {
  db = await openSummaryDb();
  ({ compareBoundaries } = await import("../../../server/utils/boundaryCompare"));
  ({ createControlRecords } = await import("../../../server/utils/controls"));

  const rev5 = await db.addRevision("rev5");
  await addControl(rev5.id, "Access Control", "AC-1", 1);
  await addControl(rev5.id, "Access Control", "AC-10");
  await addControl(rev5.id, "Access Control", "AC-2");
  await addControl(rev5.id, "Audit and Accountability", "AU-2");

  const newerLibrary = await libraryNamed("newer.zip");
  const os = await db.addStig("Operating System", { stigid: "OS_STIG", version: "2" });
  const osNewer = await db.addStig(
    "Operating System",
    { stigid: "OS_STIG", version: "3", stigRelease: 1 },
    newerLibrary,
  );
  const webServer = await db.addStig("Web Server", { stigid: "WEB_STIG" });
  const database = await db.addStig("Database", { stigid: "DB_STIG" }, newerLibrary);
  const firefoxOld = await db.addStig("Firefox for Windows", { stigid: "MOZ_Firefox_Windows" });
  const firefox = await db.addStig("Firefox", { stigid: "MOZ_Firefox_STIG" }, newerLibrary);
  const outsideLibrary = await db.addStig("Outside the library", { stigid: "OUTSIDE_STIG" });
  await db.StigAlias.bulkCreate([
    { id: 1, alias: "MOZ_Firefox_Windows", identifier: "MOZ_Firefox_STIG", ...stamps },
    { id: 2, alias: "MOZ_Firefox_Linux", identifier: "MOZ_Firefox_STIG", ...stamps },
  ]);

  const reference = await db.addBoundary("Reference");
  const referenceWeb = await db.addSystem(reference.id, "web1");
  const referenceApp = await db.addSystem(reference.id, "app1");
  await db.applyStig(referenceWeb, os);
  await db.applyStig(referenceApp, os);
  await db.applyStig(referenceWeb, webServer);
  await db.applyStig(referenceWeb, firefoxOld);

  const target = await db.addBoundary("Target", { StigLibraryId: newerLibrary.id });
  const targetDb = await db.addSystem(target.id, "db1");
  await db.applyStig(targetDb, osNewer);
  await db.applyStig(targetDb, database);
  await db.applyStig(targetDb, firefox);
  await db.applyStig(targetDb, outsideLibrary);

  const [os1, os2, os3] = [
    await db.addRule(os, "high"),
    await db.addRule(os, "medium"),
    await db.addRule(os, "low"),
  ];
  await db.addAssessment(referenceWeb, os, [
    { rule: os1, status: "Open" },
    { rule: os2, status: "Not_Applicable" },
    { rule: os3, status: "NotAFinding" },
  ]);
  await db.addAssessment(referenceApp, os, [
    { rule: os1, status: "NotAFinding" },
    { rule: os2, status: "Not_Reviewed" },
    { rule: os3, status: "Open", statusOverride: "NotAFinding" },
  ]);
  const [newer1, newer2] = [await db.addRule(osNewer, "high"), await db.addRule(osNewer, "low")];
  await db.addAssessment(targetDb, osNewer, [
    { rule: newer1, status: "Open" },
    { rule: newer2, status: "Not_Applicable" },
  ]);
  await db.addAssessment(referenceWeb, webServer, [
    { rule: await db.addRule(webServer, "medium"), status: "Open" },
  ]);

  await createControlRecords(reference.id, "5");
  await createControlRecords(target.id, "5");
  await setStatus(reference.id, "AC-1", COMPLIANT);
  await setStatus(target.id, "AC-1", NON_COMPLIANT);
  await setStatus(reference.id, "AC-1(1)", NOT_APPLICABLE);
  await setStatus(target.id, "AC-1(1)", NOT_APPLICABLE);
  await setStatus(target.id, "AU-2", COMPLIANT);

  const disjoint = await db.addBoundary("Disjoint");
  await db.applyStig(await db.addSystem(disjoint.id, "mail1"), webServer);
  const noControlRecords = await db.addBoundary("No control records");

  const rev4Document = await db.PolicyDocument.create({
    title: "NIST SP 800-53 Revision 4",
    version: "4",
    ...stamps,
  });
  const onRev4 = await db.addBoundary("On revision 4", { PolicyDocumentId: rev4Document.id });

  ids = {
    reference: reference.id,
    target: target.id,
    disjoint: disjoint.id,
    noControlRecords: noControlRecords.id,
    onRev4: onRev4.id,
    newerLibrary: newerLibrary.id,
    os: os.id,
    osNewer: osNewer.id,
    webServer: webServer.id,
    database: database.id,
    firefoxOld: firefoxOld.id,
    firefox: firefox.id,
  };
}, 60000);

afterAll(() => db?.close());

describe("compareBoundaries control posture", () => {
  let comparison: BoundaryComparison;
  beforeAll(async () => {
    comparison = await compareBoundaries(ids.reference, ids.target);
  });

  test("describes both boundaries and their shared policy document", () => {
    expect(comparison.reference).toEqual({
      id: ids.reference,
      name: "Reference",
      StigLibraryId: db.library.id,
      stigLibrary: "library.zip",
    });
    expect(comparison.target).toEqual({
      id: ids.target,
      name: "Target",
      StigLibraryId: ids.newerLibrary,
      stigLibrary: "newer.zip",
    });
    expect(comparison.PolicyDocument).toMatchObject({
      id: db.rev5Document.id,
      title: "NIST SP 800-53 Revision 5",
      version: "5",
    });
  });

  test("gives each control and enhancement a status on each side, in number order", () => {
    const [accessControl, audit] = comparison.controlPosture;
    expect(accessControl.name).toBe("Access Control");
    expect(
      accessControl.controls.map(({ number, reference, target }) => [number, reference, target]),
    ).toEqual([
      ["AC-1", "Compliant", "Non_Compliant"],
      ["AC-1(1)", "Not_Applicable", "Not_Applicable"],
      ["AC-2", "Not_Reviewed", "Not_Reviewed"],
      ["AC-10", "Not_Reviewed", "Not_Reviewed"],
    ]);
    expect(audit.name).toBe("Audit and Accountability");
    expect(audit.controls).toEqual([
      expect.objectContaining({
        number: "AU-2",
        title: "AU-2",
        ControlEnhancementId: null,
        reference: "Not_Reviewed",
        target: "Compliant",
      }),
    ]);
  });

  test("counts the statuses of each family on each side", () => {
    const [accessControl, audit] = comparison.controlPosture;
    expect(accessControl.reference).toEqual({
      Compliant: 1,
      Non_Compliant: 0,
      Not_Applicable: 1,
      Not_Reviewed: 2,
    });
    expect(accessControl.target).toEqual({
      Compliant: 0,
      Non_Compliant: 1,
      Not_Applicable: 1,
      Not_Reviewed: 2,
    });
    expect(audit.target).toEqual({
      Compliant: 1,
      Non_Compliant: 0,
      Not_Applicable: 0,
      Not_Reviewed: 0,
    });
  });

  test("leaves a side empty when that boundary has no control records", async () => {
    const { controlPosture } = await compareBoundaries(ids.reference, ids.noControlRecords);
    const ac1 = controlPosture[0].controls[0];
    expect(ac1).toMatchObject({ number: "AC-1", reference: "Compliant", target: null });
    expect(controlPosture[0].target).toEqual({
      Compliant: 0,
      Non_Compliant: 0,
      Not_Applicable: 0,
      Not_Reviewed: 0,
    });
  });
});

describe("compareBoundaries STIG coverage", () => {
  test("matches a STIG across libraries by benchmark id with both versions and their counts", async () => {
    const { stigCoverage } = await compareBoundaries(ids.reference, ids.target);
    expect(stigCoverage.both).toContainEqual({
      reference: {
        id: ids.os,
        stigid: "OS_STIG",
        title: "Operating System",
        version: "2",
        release: 3,
        date: "01 Dec 2026",
        findings: { Open: 1, NotAFinding: 1, Not_Reviewed: 1, Not_Applicable: 0 },
      },
      target: {
        id: ids.osNewer,
        stigid: "OS_STIG",
        title: "Operating System",
        version: "3",
        release: 1,
        date: "01 Dec 2026",
        findings: { Open: 1, NotAFinding: 0, Not_Reviewed: 0, Not_Applicable: 1 },
      },
      deviations: 0,
    });
  });

  test("counts each paired STIG the way the boundary STIG view does, overrides included", async () => {
    const { findBoundaryForSummary, summarizeBoundary } = await import(
      "../../../server/utils/boundarySummary"
    );
    const comparison = await compareBoundaries(ids.reference, ids.target);
    const os = comparison.stigCoverage.both.find((pair) => pair.reference.id === ids.os)!;
    const summary = await summarizeBoundary(await findBoundaryForSummary(ids.reference));
    const stigViewRow = summary.boundaryView.find((stig) => stig.id === ids.os)!;
    expect(os.reference.findings).toEqual(stigViewRow.findings);
  });

  test("gives zeros to a paired STIG that has no assessed rules", async () => {
    const { stigCoverage } = await compareBoundaries(ids.reference, ids.target);
    const firefox = stigCoverage.both.find((pair) => pair.target.id === ids.firefox)!;
    const zeros = { Open: 0, NotAFinding: 0, Not_Reviewed: 0, Not_Applicable: 0 };
    expect(firefox.reference.findings).toEqual(zeros);
    expect(firefox.target.findings).toEqual(zeros);
  });

  test("gives no counts to a STIG on one side only", async () => {
    const { stigCoverage } = await compareBoundaries(ids.reference, ids.target);
    expect(stigCoverage.onlyReference).toHaveLength(1);
    expect(stigCoverage.onlyReference[0]).not.toHaveProperty("findings");
  });

  test("matches a STIG through its alias whichever side has the old benchmark id", async () => {
    const forward = await compareBoundaries(ids.reference, ids.target);
    const backward = await compareBoundaries(ids.target, ids.reference);
    const pairOf = (comparison: BoundaryComparison, stigid: string) =>
      comparison.stigCoverage.both.find(
        ({ reference, target }) => reference.stigid === stigid || target.stigid === stigid,
      );
    expect(pairOf(forward, "MOZ_Firefox_STIG")).toMatchObject({
      reference: { id: ids.firefoxOld },
      target: { id: ids.firefox },
    });
    expect(pairOf(backward, "MOZ_Firefox_STIG")).toMatchObject({
      reference: { id: ids.firefox },
      target: { id: ids.firefoxOld },
    });
  });

  test("lists STIGs on one side only and leaves out STIGs outside the boundary's library", async () => {
    const { stigCoverage } = await compareBoundaries(ids.reference, ids.target);
    expect(stigCoverage.onlyReference.map((stig) => stig.id)).toEqual([ids.webServer]);
    expect(stigCoverage.onlyTarget.map((stig) => stig.id)).toEqual([ids.database]);
    expect(stigCoverage.both.map((pair) => pair.reference.title)).toEqual([
      "Firefox for Windows",
      "Operating System",
    ]);
  });

  test("returns no matches and still the control posture when no STIG is shared", async () => {
    const comparison = await compareBoundaries(ids.target, ids.disjoint);
    expect(comparison.stigCoverage.both).toEqual([]);
    expect(comparison.stigCoverage.onlyReference).toHaveLength(3);
    expect(comparison.stigCoverage.onlyTarget.map((stig) => stig.id)).toEqual([ids.webServer]);
    expect(comparison.controlPosture.map((family) => family.name)).toEqual([
      "Access Control",
      "Audit and Accountability",
    ]);
  });
});

describe("compareBoundaries STIG coverage with old and new benchmarks in one library", () => {
  const firefoxIds: Record<string, number> = {};
  beforeAll(async () => {
    const library = await libraryNamed("firefox.zip");
    const windows = await db.addStig(
      "Firefox for Windows",
      { stigid: "MOZ_Firefox_Windows" },
      library,
    );
    const linux = await db.addStig("Firefox for Linux", { stigid: "MOZ_Firefox_Linux" }, library);
    const unified = await db.addStig("Firefox", { stigid: "MOZ_Firefox_STIG" }, library);
    const boundaryApplying = async (name: string, ...stigs: (typeof windows)[]) => {
      const boundary = await db.addBoundary(name, { StigLibraryId: library.id });
      const system = await db.addSystem(boundary.id, `${name} system`);
      for (const stig of stigs) await db.applyStig(system, stig);
      return boundary.id;
    };
    Object.assign(firefoxIds, {
      windows: windows.id,
      linux: linux.id,
      unified: unified.id,
      unifiedOnly: await boundaryApplying("Unified Firefox", unified),
      windowsAndUnified: await boundaryApplying("Windows and unified Firefox", windows, unified),
      linuxOnly: await boundaryApplying("Linux Firefox", linux),
      windowsAndLinux: await boundaryApplying("Windows and Linux Firefox", windows, linux),
    });
  });

  const pairs = (comparison: BoundaryComparison) =>
    comparison.stigCoverage.both.map(({ reference, target }) => [reference.id, target.id]);

  test("pairs the old benchmark with the applied new one when the library also holds the old", async () => {
    const comparison = await compareBoundaries(ids.reference, firefoxIds.unifiedOnly);
    expect(pairs(comparison)).toEqual([[ids.firefoxOld, firefoxIds.unified]]);
  });

  test("prefers the same benchmark id over an alias", async () => {
    const comparison = await compareBoundaries(ids.reference, firefoxIds.windowsAndUnified);
    expect(pairs(comparison)).toEqual([[ids.firefoxOld, firefoxIds.windows]]);
    expect(comparison.stigCoverage.onlyTarget.map((stig) => stig.id)).toEqual([firefoxIds.unified]);
  });

  test("leaves Firefox for Windows and Firefox for Linux unpaired though both alias to Firefox", async () => {
    const comparison = await compareBoundaries(ids.reference, firefoxIds.linuxOnly);
    expect(comparison.stigCoverage.both).toEqual([]);
    expect(comparison.stigCoverage.onlyReference.map((stig) => stig.id)).toContain(ids.firefoxOld);
    expect(comparison.stigCoverage.onlyTarget.map((stig) => stig.id)).toEqual([firefoxIds.linux]);
  });

  test("leaves Firefox unpaired when the reference has both Firefox for Windows and for Linux", async () => {
    const { stigCoverage } = await compareBoundaries(
      firefoxIds.windowsAndLinux,
      firefoxIds.unifiedOnly,
    );
    expect(stigCoverage.both).toEqual([]);
    expect(stigCoverage.onlyReference.map((stig) => stig.id).sort()).toEqual(
      [firefoxIds.windows, firefoxIds.linux].sort(),
    );
    expect(stigCoverage.onlyTarget.map((stig) => stig.id)).toEqual([firefoxIds.unified]);
  });

  test("leaves Firefox unpaired when the target has both Firefox for Windows and for Linux", async () => {
    const { stigCoverage } = await compareBoundaries(
      firefoxIds.unifiedOnly,
      firefoxIds.windowsAndLinux,
    );
    expect(stigCoverage.both).toEqual([]);
    expect(stigCoverage.onlyReference.map((stig) => stig.id)).toEqual([firefoxIds.unified]);
    expect(stigCoverage.onlyTarget.map((stig) => stig.id).sort()).toEqual(
      [firefoxIds.windows, firefoxIds.linux].sort(),
    );
  });
});

describe("compareBoundaries STIG counts with a rule shared by two STIGs in one library", () => {
  const shared: Record<string, number> = {};
  beforeAll(async () => {
    const library = await libraryNamed("shared.zip");
    const otherLibrary = await libraryNamed("shared-other.zip");
    const first = await db.addStig("Shared first", { stigid: "SHARED_FIRST" }, library);
    const second = await db.addStig("Shared second", { stigid: "SHARED_SECOND" }, library);
    const firstOnly = await db.addRule(first, "high");
    const secondOnly = await db.addRule(second, "high");
    const sharedRule = await db.addRule(first, "medium");
    await (second as any).addStigDatum(sharedRule);

    const appliedTo = async (name: string, ...stigs: (typeof first)[]) => {
      const boundary = await db.addBoundary(name, { StigLibraryId: library.id });
      const system = await db.addSystem(boundary.id, `${name} system`);
      for (const stig of stigs) await db.applyStig(system, stig);
      return { boundary: boundary.id, system };
    };
    const both = await appliedTo("Both shared STIGs", first, second);
    await db.addAssessment(both.system, first, [
      { rule: firstOnly, status: "NotAFinding" },
      { rule: sharedRule, status: "NotAFinding" },
    ]);
    await db.addAssessment(both.system, second, [
      { rule: secondOnly, status: "Not_Applicable" },
      { rule: sharedRule, status: "Open" },
    ]);
    const secondOnlyBoundary = await appliedTo("Second shared STIG only", second);
    await db.addAssessment(secondOnlyBoundary.system, second, [
      { rule: secondOnly, status: "Not_Applicable" },
      { rule: sharedRule, status: "Open" },
    ]);

    const other = await db.addBoundary("Other shared library", {
      StigLibraryId: otherLibrary.id,
    });
    const otherSystem = await db.addSystem(other.id, "other system");
    for (const stigid of ["SHARED_FIRST", "SHARED_SECOND"]) {
      await db.applyStig(
        otherSystem,
        await db.addStig(`Other ${stigid}`, { stigid }, otherLibrary),
      );
    }
    Object.assign(shared, {
      both: both.boundary,
      secondOnly: secondOnlyBoundary.boundary,
      other: other.id,
    });
  });

  const zeros = { Open: 0, NotAFinding: 0, Not_Reviewed: 0, Not_Applicable: 0 };

  async function expectCountsOfTheStigView(boundaryId: number) {
    const { findBoundaryForSummary, summarizeBoundary } = await import(
      "../../../server/utils/boundarySummary"
    );
    const summary = await summarizeBoundary(await findBoundaryForSummary(boundaryId));
    const { stigCoverage } = await compareBoundaries(boundaryId, shared.other);
    expect(stigCoverage.both.length).toBeGreaterThan(0);
    for (const { reference } of stigCoverage.both) {
      const row = summary.boundaryView.find((stig) => stig.id === reference.id);
      expect({ stigid: reference.stigid, findings: reference.findings }).toEqual({
        stigid: reference.stigid,
        findings: row?.findings ?? zeros,
      });
    }
    return stigCoverage.both;
  }

  test("counts the shared rule once, under the STIG the boundary STIG view uses", async () => {
    const both = await expectCountsOfTheStigView(shared.both);
    expect(both).toHaveLength(2);
    const total = both.reduce((sum, pair) => sum + pair.reference.findings.Open, 0);
    expect(total).toBe(1);
  });

  test("leaves the shared rule out when the STIG view counts it under an unpaired STIG", async () => {
    const both = await expectCountsOfTheStigView(shared.secondOnly);
    expect(both.map((pair) => pair.reference.stigid)).toEqual(["SHARED_SECOND"]);
    expect(both[0].reference.findings).toEqual({ ...zeros, Not_Applicable: 1 });
  });
});

describe("a shared rule associated with the higher STIG id first", () => {
  const usesPostgres = Boolean(process.env.SUMMARY_TEST_POSTGRES_URL);
  const zeros = { Open: 0, NotAFinding: 0, Not_Reviewed: 0, Not_Applicable: 0 };
  const fixture: Record<string, number> = {};

  beforeAll(async () => {
    const library = await libraryNamed("higher-first.zip");
    const otherLibrary = await libraryNamed("higher-first-other.zip");
    const lower = await db.addStig("Lower id", { stigid: "HIGHER_FIRST_LOW" }, library);
    const higher = await db.addStig("Higher id", { stigid: "HIGHER_FIRST_HIGH" }, library);
    const sharedRule = await db.addRule(higher, "medium");
    await (lower as any).addStigDatum(sharedRule);

    const boundary = await db.addBoundary("Higher id first", { StigLibraryId: library.id });
    const system = await db.addSystem(boundary.id, "higher first system");
    await db.applyStig(system, lower);
    await db.applyStig(system, higher);
    await db.addAssessment(system, higher, [{ rule: sharedRule, status: "Open" }]);

    const other = await db.addBoundary("Higher id first other", {
      StigLibraryId: otherLibrary.id,
    });
    const otherSystem = await db.addSystem(other.id, "higher first other system");
    for (const stigid of ["HIGHER_FIRST_LOW", "HIGHER_FIRST_HIGH"]) {
      await db.applyStig(
        otherSystem,
        await db.addStig(`Other ${stigid}`, { stigid }, otherLibrary),
      );
    }
    Object.assign(fixture, {
      boundary: boundary.id,
      other: other.id,
      lower: lower.id,
      higher: higher.id,
      sharedRule: sharedRule.id,
    });
  });

  async function expectLowestIdCountsTheRule() {
    const { findBoundaryForSummary, summarizeBoundary } = await import(
      "../../../server/utils/boundarySummary"
    );
    const summary = await summarizeBoundary(await findBoundaryForSummary(fixture.boundary));
    const viewFindings = (stigId: number) =>
      summary.boundaryView.find((stig) => stig.id === stigId)?.findings ?? zeros;
    expect(viewFindings(fixture.lower)).toEqual({ ...zeros, Open: 1 });
    expect(viewFindings(fixture.higher)).toEqual(zeros);

    const { stigCoverage } = await compareBoundaries(fixture.boundary, fixture.other);
    expect(stigCoverage.both).toHaveLength(2);
    for (const { reference } of stigCoverage.both) {
      expect(reference.findings).toEqual(viewFindings(reference.id));
    }
  }

  test("the summary and the compare count it under the lower id", expectLowestIdCountsTheRule);

  test.skipIf(usesPostgres)(
    "the summary and the compare count it under the lower id when SQLite reverses row order",
    async () => {
      const firstStigOfRule = async () => {
        const [rows] = await db.sequelize.query(
          `SELECT "StigId" FROM "Stig_StigData" WHERE "StigDatumId" = ${fixture.sharedRule}`,
        );
        return (rows as { StigId: number }[])[0].StigId;
      };
      expect(await firstStigOfRule()).toBe(fixture.lower);
      await db.sequelize.query("PRAGMA reverse_unordered_selects = ON");
      try {
        expect(await firstStigOfRule()).toBe(fixture.higher);
        await expectLowestIdCountsTheRule();
      } finally {
        await db.sequelize.query("PRAGMA reverse_unordered_selects = OFF");
      }
    },
  );

  test("stigCountingRule picks the lowest id", async () => {
    const { stigCountingRule } = await import("../../../server/utils/boundarySummary");
    expect(stigCountingRule([9, 3, 5])).toBe(3);
    expect(stigCountingRule([])).toBeUndefined();
  });
});

describe("compareBoundaries refuses", () => {
  test("boundaries on different policy documents, naming both documents", async () => {
    await expect(compareBoundaries(ids.reference, ids.onRev4)).rejects.toMatchObject({
      statusCode: 422,
      statusMessage:
        "Boundaries on different policy documents cannot be compared: Reference uses " +
        "NIST SP 800-53 Revision 5, On revision 4 uses NIST SP 800-53 Revision 4.",
    });
  });

  test("a boundary that does not exist", async () => {
    await expect(compareBoundaries(ids.reference, 9999)).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});

test("compareBoundaries writes nothing", async () => {
  const before = await rowCounts();
  await compareBoundaries(ids.reference, ids.noControlRecords);
  await compareBoundaries(ids.reference, ids.target);
  expect(await rowCounts()).toEqual(before);
});
