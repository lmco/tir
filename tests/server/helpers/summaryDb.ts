import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sequelize } from "sequelize";
import { vi } from "vitest";
import { createMigrator } from "../../../db/umzug.js";

const POSTGRES_URL = process.env.SUMMARY_TEST_POSTGRES_URL;

const stamps = {
  creationDate: "2026-12-01T00:00:00.000Z",
  lastUpdate: "2026-12-01T00:00:00.000Z",
};

export const COMPLIANT = 1;
export const NON_COMPLIANT = 2;
export const NOT_APPLICABLE = 3;
export const NOT_REVIEWED = 4;
export const NESSUS_CRITICAL = 4;

function sqliteDatabase() {
  const dir = mkdtempSync(join(tmpdir(), "tir-summary-"));
  return {
    runtimeConfig: { usesqlite: "true", database_url: `sqlite:${join(dir, "summary.sqlite")}` },
    remove: () => Promise.resolve(rmSync(dir, { recursive: true })),
  };
}

async function postgresDatabase(url: string) {
  const name = `summary_${randomBytes(6).toString("hex")}`;
  const server = new Sequelize(url, { logging: false });
  await server.query(`CREATE DATABASE "${name}"`);
  const target = new URL(url);
  target.pathname = `/${name}`;
  return {
    runtimeConfig: { usesqlite: "false", database_url: target.toString() },
    remove: async () => {
      await server.query(`DROP DATABASE "${name}"`);
      await server.close();
    },
  };
}

export async function openSummaryDb() {
  const { runtimeConfig, remove } = POSTGRES_URL
    ? await postgresDatabase(POSTGRES_URL)
    : sqliteDatabase();
  vi.stubGlobal("useRuntimeConfig", () => runtimeConfig);
  let sequelize: Sequelize | undefined;
  const close = async () => {
    vi.unstubAllGlobals();
    try {
      await sequelize?.close();
    } finally {
      await remove();
    }
  };
  try {
    ({ sequelize } = await import("../../../db/sequelizeInstance"));
    return { ...(await migrateAndSeed(sequelize)), close };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}

async function migrateAndSeed(sequelize: Sequelize) {
  vi.stubGlobal("sequelize", sequelize);
  vi.stubGlobal("logger", { info: vi.fn(), error: vi.fn() });
  vi.stubGlobal("createError", (error: { statusCode: number; statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );

  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await createMigrator(sequelize).up();
  } finally {
    log.mockRestore();
  }

  const models = await import("../../../db/models");
  const { NessusPlugin } = await import("../../../db/models/nessusPlugin");
  const { NessusReport } = await import("../../../db/models/nessusReport");
  const { NessusReportItem } = await import("../../../db/models/nessusReportItem");
  const { Cve } = await import("../../../db/models/cve");
  const { NessusPluginFamily } = await import("../../../db/models/nessusPluginFamily");
  const { NessusServiceName } = await import("../../../db/models/nessusServiceName");
  const { Protocol } = await import("../../../db/models/protocols");
  const {
    Assessment,
    AssessmentItem,
    Boundary,
    ComplianceStatus,
    Control,
    ControlEnhancement,
    ControlFamily,
    ControlNumber,
    ControlRecord,
    ControlRecordItem,
    ControlRevision,
    Evaluation,
    PolicyDocument,
    Stig,
    StigData,
    StigLibrary,
    System,
    Tier,
  } = models;

  let serial = 0;
  const next = () => ++serial;

  const tier = await Tier.create({ name: "Company", ...stamps } as never);
  const library = await StigLibrary.create({
    filename: "library.zip",
    hash: "hash",
    ...stamps,
  } as never);
  const rev5Document = await PolicyDocument.create({
    title: "NIST SP 800-53 Revision 5",
    version: "5",
    ...stamps,
  });
  const documentWithoutControls = await PolicyDocument.create({
    title: "NIST SP 800-53A",
    version: "1",
    ...stamps,
  });
  await ComplianceStatus.bulkCreate(
    [
      { id: COMPLIANT, status: "Compliant" },
      { id: NON_COMPLIANT, status: "Non-Compliant" },
      { id: NOT_APPLICABLE, status: "Not Applicable" },
      { id: NOT_REVIEWED, status: "Not Reviewed" },
    ].map((status) => ({ ...status, ...stamps })),
  );

  const pluginFamily = await NessusPluginFamily.create({ name: "General", ...stamps } as never);
  const serviceName = await NessusServiceName.create({ name: "www", ...stamps } as never);
  const protocol = await Protocol.create({ name: "tcp", ...stamps } as never);

  const addRevision = (name: string) =>
    ControlRevision.create({
      name,
      filename: `${name}.xml`,
      hash: name,
      importComplete: true,
    } as never);

  const addControl = async (
    revisionId: number,
    familyName: string,
    number: string,
    enhancements = 0,
  ) => {
    const [family] = await ControlFamily.findOrCreate({
      where: { name: familyName },
      defaults: { name: familyName, ...stamps },
    });
    const controlNumber = await ControlNumber.create({ number, ...stamps });
    const control = await Control.create({
      ControlNumberId: controlNumber.id,
      ControlFamilyId: family.id,
      ControlRevisionId: revisionId,
      title: number,
      ...stamps,
    } as never);
    for (let i = 1; i <= enhancements; i++) {
      await ControlEnhancement.create({
        ControlId: control.id,
        enhancementIdentifier: `${number}(${i})`,
        title: `${number}(${i})`,
        guidance: "",
        ...stamps,
      } as never);
    }
    return { family, control };
  };

  const addBoundary = (name: string, fields: Record<string, unknown> = {}) =>
    Boundary.create({
      name,
      caveats: "",
      TierId: tier.id,
      StigLibraryId: library.id,
      PolicyDocumentId: rev5Document.id,
      ...stamps,
      ...fields,
    });

  const addSystem = (BoundaryId: number, name: string) =>
    System.create({ name, BoundaryId, ...stamps } as never);

  const addStig = async (
    title: string,
    fields: Record<string, unknown> = {},
    stigLibrary: InstanceType<typeof StigLibrary> = library,
  ) => {
    const n = next();
    const stig = await Stig.create({
      dc: "",
      xsi: "",
      cpe: "",
      xhtml: "",
      dsig: "",
      schemaLocation: "",
      stigid: `stig_${n}`,
      lang: "en",
      xmlns: "",
      status: "accepted",
      title,
      version: "2",
      stigRelease: 3,
      stigDate: "01 Dec 2026",
      filename: `${title}.xml`,
      ...stamps,
      ...fields,
    } as never);
    await (stigLibrary as any).addStig(stig);
    return stig;
  };

  const addRule = async (
    stig: InstanceType<typeof Stig>,
    severity: string,
    fields: Record<string, unknown> = {},
  ) => {
    const n = next();
    const rule = await StigData.create({
      vuln_num: `V-${n}`,
      group_title: "",
      description: "",
      rule_id: `SV-${n}`,
      severity,
      weight: "10.0",
      rule_ver: "",
      rule_title: "",
      vuln_discuss: "",
      documentable: "false",
      check__system: "",
      check_check_content: "",
      check_check_content_ref__name: "",
      check_check_content_ref__href: "",
      fix__id: "",
      fixtext: "",
      fixtext__fixref: "",
      ...stamps,
      ...fields,
    } as never);
    await (stig as any).addStigDatum(rule);
    return rule;
  };

  const applyStig = (system: InstanceType<typeof System>, stig: InstanceType<typeof Stig>) =>
    system.addStig(stig);

  type Result = {
    rule: InstanceType<typeof StigData>;
    status: string;
    statusOverride?: string;
    severityOverride?: string;
  };

  const addAssessment = async (
    system: InstanceType<typeof System>,
    stig: InstanceType<typeof Stig>,
    results: Result[],
  ) => {
    const assessment = await Assessment.create({
      classification: "U",
      customname: "",
      uuid: `uuid-${next()}`,
      comment: "",
      SystemId: system.id,
      StigId: stig.id,
      ...stamps,
    } as never);
    for (const { rule, ...item } of results) {
      await AssessmentItem.create({
        ...item,
        finding_details: "",
        comments: "",
        AssessmentId: assessment.id,
        StigDatumId: rule.id,
        ...stamps,
      } as never);
    }
    return assessment;
  };

  const addEvaluation = (BoundaryId: number, StigId: number, lastUpdate: string) =>
    Evaluation.create({
      classification: "U",
      customname: "",
      comment: "",
      BoundaryId,
      StigId,
      creationDate: stamps.creationDate,
      lastUpdate,
    } as never);

  const addPlugin = async (pluginName: string, riskFactor: string, cveId?: string) => {
    const n = next();
    const plugin = await NessusPlugin.create({
      pluginId: 10000 + n,
      pluginPublicationDate: "2026/01/01",
      pluginModificationDate: "2026/01/01",
      pluginName,
      fname: `${pluginName}.nasl`,
      scriptVersion: "1.0",
      severity: 1,
      pluginType: "remote",
      riskFactor,
      description: "",
      solution: "",
      synopsis: "",
      NessusPluginFamilyId: pluginFamily.id,
      ...stamps,
    } as never);
    if (cveId) {
      const cve = await Cve.create({ cveId, ...stamps } as never);
      await cve.addNessusPlugin(plugin);
    }
    return plugin;
  };

  const addReport = (system: InstanceType<typeof System>) =>
    NessusReport.create({
      name: `scan of ${system.name}`,
      reportHostName: system.name,
      hash: `report-${next()}`,
      SystemId: system.id,
      ...stamps,
    } as never);

  const addReportItem = (
    report: InstanceType<typeof NessusReport>,
    plugin: InstanceType<typeof NessusPlugin>,
    overrides: { statusOverride?: string; severityOverride?: number } = {},
  ) =>
    NessusReportItem.create({
      port: 443,
      pluginOutput: `${plugin.pluginName} on ${report.reportHostName}`,
      NessusReportId: report.id,
      NessusPluginId: plugin.id,
      NessusServiceNameId: serviceName.id,
      ProtocolId: protocol.id,
      ...overrides,
      ...stamps,
    } as never);

  return {
    sequelize,
    ...models,
    NessusReportItem,
    tier,
    library,
    rev5Document,
    documentWithoutControls,
    addRevision,
    addControl,
    addBoundary,
    addSystem,
    addStig,
    addRule,
    applyStig,
    addAssessment,
    addEvaluation,
    addPlugin,
    addReport,
    addReportItem,
    controlRecordCount: (BoundaryId: number) => ControlRecord.count({ where: { BoundaryId } }),
    controlRecordItemCount: () => ControlRecordItem.count(),
  };
}

export type SummaryDb = Awaited<ReturnType<typeof openSummaryDb>>;
