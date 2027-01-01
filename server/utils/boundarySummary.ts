import { Op } from "sequelize";
import {
  Assessment,
  AssessmentItem,
  Boundary,
  Control,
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
} from "../../db/models";
import { Cve } from "../../db/models/cve";
import { NessusPlugin } from "../../db/models/nessusPlugin";
import { NessusReport } from "../../db/models/nessusReport";
import { NessusReportItem } from "../../db/models/nessusReportItem";
import type {
  BoundarySumary,
  CveEntry,
  NessusReportEntry,
  SctmEntry,
  StigEntry,
  SystemEntry,
  VulnEntry,
} from "../../types/boundarySummary";
import type { ControlFindingCounts, ControlStatus } from "../../types/controlFindings";
import type { FindingCounts } from "../../types/findings";
import type { VulnCounts } from "../../types/nessus";
import type { SeverityCounts } from "../../types/severity";
import {
  addFindings,
  initializeCounts,
  initializeSeverityCounts,
  uniqueTransform,
  uniqueTransformCounts,
  uniqueTransformSeverityCounts,
} from "./findings";

export type SummaryBoundary = Boundary & { StigLibrary: StigLibrary };

const NESSUS_SEVERITY_BY_RISK_FACTOR: { [riskFactor: string]: number } = {
  None: 0,
  Low: 1,
  Medium: 2,
  High: 3,
  Critical: 4,
};
export const RISK_FACTOR_BY_NESSUS_SEVERITY = ["None", "Low", "Medium", "High", "Critical"];

export const CONTROL_STATUS_BY_ID: { [id: number]: ControlStatus } = {
  1: "Compliant",
  2: "Non_Compliant",
  3: "Not_Applicable",
  4: "Not_Reviewed",
};

export async function getBoundarySummary(boundaryId: number): Promise<BoundarySumary> {
  return summarizeBoundary(await findBoundaryForSummary(boundaryId));
}

export async function findBoundaryForSummary(
  boundaryId: number,
  requestedId: string = String(boundaryId),
): Promise<SummaryBoundary> {
  const boundary = await Boundary.findOne({
    include: [
      {
        model: System,
        include: [
          {
            model: Stig,
            attributes: ["id", "title", "version", "stigRelease", "stigDate"],
            include: [
              {
                model: Evaluation,
                attributes: ["id", "lastUpdate"],
                where: { BoundaryId: boundaryId },
                required: false,
              },
            ],
          },
        ],
      },
      { model: StigLibrary },
      { model: Tier },
      { model: PolicyDocument },
    ],
    where: { id: boundaryId },
  });
  return requireBoundaryWithLibrary(boundary, requestedId);
}

export function requireBoundaryWithLibrary(
  boundary: Boundary | null,
  requestedId: string,
): SummaryBoundary {
  if (!boundary) {
    throw createError({
      statusCode: 404,
      statusMessage: `Boundary not Found. BoundaryId: ${requestedId}`,
    });
  }
  if (!boundary.StigLibrary) {
    throw createError({
      statusCode: 400,
      statusMessage: `Boundary does not have a Stig Library Associated.`,
    });
  }
  return boundary as SummaryBoundary;
}

export async function summarizeBoundary(boundary: SummaryBoundary): Promise<BoundarySumary> {
  const boundaryInfo = {
    id: boundary.id,
    name: boundary.name,
    StigLibraryId: boundary.StigLibrary.id,
    stigLibrary: boundary.StigLibrary.filename,
    PolicyDocumentId: boundary.PolicyDocumentId,
    PolicyDocument: boundary.PolicyDocument,
    TierId: boundary.TierId,
    Tier: boundary.Tier?.name,
  };

  const assessedRules = await findAssessedRules(boundary.id, boundary.StigLibrary.id);
  const plugins = await findPluginsWithCves(boundary.id);
  const stigs = countStigFindings(assessedRules, boundary);
  const vulns = countVulnerabilities(plugins);
  const controls = countControlRecords(await findControlRecords(boundary));

  return {
    boundaryInfo,
    boundaryView: stigs.boundaryView,
    systemView: stigs.systemView,
    vulnView: vulns.vulnView,
    sctmView: controls.sctmView,
    uniqueCounts: stigs.uniqueCounts,
    totalCounts: stigs.totalCounts,
    vulnTotalCounts: vulns.vulnTotalCounts,
    vulnUniqueCounts: vulns.vulnUniqueCounts,
    auditCounts: controls.auditCounts,
    assessorCounts: controls.assessorCounts,
    uniqueSeverityCounts: stigs.uniqueSeverityCounts,
    totalSeverityCounts: stigs.totalSeverityCounts,
  };
}

function findAssessedRules(boundaryId: number, stigLibraryId: number) {
  return StigData.findAll({
    attributes: ["id", "severity"],
    include: [
      {
        model: AssessmentItem,
        attributes: ["status", "statusOverride", "severityOverride"],
        required: true,
        include: [
          {
            model: Assessment,
            attributes: ["SystemId"],
            required: true,
            where: { succeededByAssessmentId: { [Op.is]: null } },
            include: [
              {
                model: System,
                attributes: ["name"],
                required: true,
                include: [
                  { model: Boundary, attributes: [], required: true, where: { id: boundaryId } },
                ],
              },
            ],
          },
        ],
      },
      {
        model: Stig,
        required: true,
        attributes: ["id"],
        include: [{ model: StigLibrary, where: { id: stigLibraryId }, required: true }],
      },
    ],
  });
}

function findPluginsWithCves(boundaryId: number) {
  return NessusPlugin.findAll({
    attributes: ["id", "pluginId", "pluginName", "riskFactor"],
    include: [
      { model: Cve, attributes: ["id", "cveId"], required: true, through: { attributes: [] } },
      {
        model: NessusReportItem,
        attributes: [
          "id",
          "pluginOutput",
          "cvssTemporalScore",
          "cvss3TemporalScore",
          "statusOverride",
          "severityOverride",
        ],
        required: true,
        include: [
          {
            model: NessusReport,
            attributes: ["id"],
            required: true,
            include: [
              {
                model: System,
                attributes: ["id", "name"],
                required: true,
                include: [
                  { model: Boundary, attributes: [], where: { id: boundaryId }, required: true },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
}

export async function findControlRevision(boundary: Boundary) {
  if (!boundary.PolicyDocument) {
    throw createError({
      statusCode: 422,
      statusMessage: "A policy document is required to generate the SCTM.",
    });
  }

  const revisionName = `rev${boundary.PolicyDocument.version}`;
  const revision = await ControlRevision.findOne({ where: { name: revisionName } });
  if (!revision) {
    throw createError({
      statusCode: 422,
      statusMessage: `Control Revision ${revisionName} not found.`,
    });
  }
  return revision;
}

async function findControlRecords(boundary: SummaryBoundary) {
  const revision = await findControlRevision(boundary);
  return ControlRecord.findAll({
    where: { BoundaryId: boundary.id, ControlRevisionId: revision.id },
    include: [
      {
        model: ControlRecordItem,
        attributes: ["ComplianceStatusId", "AuditControlStatusId", "AssessorControlStatusId"],
      },
      {
        model: ControlFamily,
        attributes: ["id", "name"],
        include: [{ model: Control, include: [ControlNumber], limit: 1 }],
      },
    ],
  });
}

export function stigCountingRule(stigIds: number[]) {
  return stigIds.length === 0 ? undefined : Math.min(...stigIds);
}

export function countsForStatus(status: string): FindingCounts {
  return {
    Open: status === "Open" ? 1 : 0,
    NotAFinding: status === "NotAFinding" ? 1 : 0,
    Not_Reviewed: status === "Not_Reviewed" ? 1 : 0,
    Not_Applicable: status === "Not_Applicable" ? 1 : 0,
  };
}

function openSeverityCounts(status: string, severity: string): SeverityCounts {
  const open = status === "Open";
  return {
    catI: open && severity === "high" ? 1 : 0,
    catII: open && severity === "medium" ? 1 : 0,
    catIII: open && severity === "low" ? 1 : 0,
  };
}

function addSeverityCounts(target: SeverityCounts, source: SeverityCounts) {
  target.catI += source.catI;
  target.catII += source.catII;
  target.catIII += source.catIII;
}

function countStigFindings(assessedRules: StigData[], boundary: SummaryBoundary) {
  const uniqueCounts = initializeCounts();
  const totalCounts = initializeCounts();
  const uniqueSeverityCounts = initializeSeverityCounts();
  const totalSeverityCounts = initializeSeverityCounts();
  const stigEntries = new Map<number, StigEntry>();
  const systemEntries = new Map<number, SystemEntry>();

  const systemEntry = (id: number, name: string) => {
    const existing = systemEntries.get(id);
    if (existing) return existing;
    const added: SystemEntry = {
      id,
      name,
      override: false,
      stigsApplied: [],
      findings: initializeCounts(),
      severities: initializeSeverityCounts(),
    };
    systemEntries.set(id, added);
    return added;
  };

  const applyStig = (entry: SystemEntry, stigId: number) => {
    if (!entry.stigsApplied.includes(stigId)) entry.stigsApplied.push(stigId);
  };

  const addToStig = (id: number, findings: FindingCounts, severities: SeverityCounts) => {
    const existing = stigEntries.get(id);
    if (!existing) {
      stigEntries.set(id, {
        id,
        title: "",
        version: "",
        date: "",
        lastUpdate: "",
        findings,
        severities,
      });
      return;
    }
    addFindings(existing.findings, findings);
    addSeverityCounts(existing.severities, severities);
  };

  for (const rule of assessedRules) {
    if (!rule.Stigs) {
      throw createError({
        statusCode: 400,
        statusMessage: `Unable to find associated Stig for StigDataId: ${rule.id}.`,
      });
    }
    const stigId = stigCountingRule(rule.Stigs.map((stig) => stig.id));
    if (!stigId) continue;

    const ruleCounts = initializeCounts();
    const ruleSeverityCounts = initializeSeverityCounts();

    for (const item of rule.AssessmentItems ?? []) {
      const assessment = item.Assessment!;
      const status = item.statusOverride || item.status;
      const findings = countsForStatus(status);
      const severities = openSeverityCounts(status, item.severityOverride || rule.severity);
      addFindings(ruleCounts, findings);
      addFindings(totalCounts, findings);
      addSeverityCounts(ruleSeverityCounts, severities);
      addSeverityCounts(totalSeverityCounts, severities);

      if (!assessment.System) {
        throw createError({
          statusCode: 400,
          statusMessage: `Missing assessment for AssessmentItemID: ${item.id}.`,
        });
      }

      const entry = systemEntry(assessment.SystemId, assessment.System.name);
      addFindings(entry.findings, countsForStatus(item.status));
      addSeverityCounts(entry.severities, openSeverityCounts(item.status, rule.severity));
      applyStig(entry, stigId);
      if (item.statusOverride || item.severityOverride) entry.override = true;
    }

    const collapsed = uniqueTransformCounts(ruleCounts);
    const collapsedSeverities = uniqueTransformSeverityCounts(ruleSeverityCounts);
    addFindings(uniqueCounts, collapsed);
    addSeverityCounts(uniqueSeverityCounts, collapsedSeverities);
    addToStig(stigId, collapsed, collapsedSeverities);
  }

  const appliedStigs: Stig[] = [];
  for (const system of boundary.Systems ?? []) {
    if (!system.Stigs) continue;
    const entry = systemEntry(system.id, system.name);
    for (const stig of system.Stigs) {
      applyStig(entry, stig.id);
      appliedStigs.push(stig);
    }
  }

  for (const entry of stigEntries.values()) {
    const stig = appliedStigs.find((applied) => applied.id === entry.id);
    if (!stig) continue;
    entry.title = stig.title;
    entry.version = `v${stig.version}r${stig.stigRelease}`;
    entry.date = stig.stigDate;
    const evaluation = stig.Evaluations?.[0];
    if (evaluation) entry.lastUpdate = evaluation.lastUpdate;
  }

  return {
    boundaryView: [...stigEntries.values()],
    systemView: [...systemEntries.values()],
    uniqueCounts,
    totalCounts,
    uniqueSeverityCounts,
    totalSeverityCounts,
  };
}

function countVulnerabilities(plugins: NessusPlugin[]) {
  const openVulns: VulnEntry[] = [];
  const notOpenVulns: VulnEntry[] = [];
  const vulnUniqueCounts: VulnCounts = { Critical: 0, High: 0, Medium: 0, Low: 0, None: 0 };
  const vulnTotalCounts: VulnCounts = { Critical: 0, High: 0, Medium: 0, Low: 0, None: 0 };

  for (const plugin of plugins) {
    const reportItems = plugin.NessusReportItems ?? [];
    const statusCounts = initializeCounts();
    let severity = NESSUS_SEVERITY_BY_RISK_FACTOR[plugin.riskFactor];
    let riskOverride = false;

    for (const reportItem of reportItems) {
      if (reportItem.statusOverride) {
        addFindings(statusCounts, countsForStatus(reportItem.statusOverride));
      }
      if (!reportItem.severityOverride) continue;
      if (!riskOverride || reportItem.severityOverride > severity) {
        severity = reportItem.severityOverride;
      }
      riskOverride = true;
    }

    const vuln: VulnEntry = {
      id: plugin.id,
      pluginId: plugin.pluginId,
      pluginName: plugin.pluginName,
      riskFactor: RISK_FACTOR_BY_NESSUS_SEVERITY[severity],
      riskOverride,
      status: uniqueTransform(statusCounts),
      Cves: (plugin.Cves ?? []).map((cve): CveEntry => ({ id: cve.id, cveId: cve.cveId })),
      NessusReportItems: reportItems.map(reportEntry),
    };

    if (vuln.status !== "Open") {
      notOpenVulns.push(vuln);
      continue;
    }
    const risk = vuln.riskFactor as keyof VulnCounts;
    vulnUniqueCounts[risk] = (vulnUniqueCounts[risk] || 0) + 1;
    vulnTotalCounts[risk] = (vulnTotalCounts[risk] || 0) + reportItems.length;
    openVulns.push(vuln);
  }

  return { vulnView: [...openVulns, ...notOpenVulns], vulnUniqueCounts, vulnTotalCounts };
}

function reportEntry(reportItem: NessusReportItem): NessusReportEntry {
  return {
    id: reportItem.id,
    pluginOutput: reportItem.pluginOutput,
    cvss3TemporalScore: reportItem.cvss3TemporalScore,
    cvssTemporalScore: reportItem.cvssTemporalScore,
    severityOverride: reportItem.severityOverride ?? undefined,
    statusOverride: reportItem.statusOverride ?? undefined,
    NessusReport: {
      id: reportItem.NessusReportId,
      System: {
        id: reportItem.NessusReport!.System!.id,
        name: reportItem.NessusReport!.System!.name,
      },
    },
  };
}

function initializeControlCounts(): ControlFindingCounts {
  return { Compliant: 0, Non_Compliant: 0, Not_Applicable: 0, Not_Reviewed: 0 };
}

function countControlStatus(counts: ControlFindingCounts, statusId?: number) {
  const status = statusId ? CONTROL_STATUS_BY_ID[statusId] : undefined;
  if (status) counts[status]++;
}

function countControlRecords(controlRecords: ControlRecord[]) {
  const auditCounts = initializeControlCounts();
  const assessorCounts = initializeControlCounts();

  const sctmView = controlRecords.map((record): SctmEntry => {
    const findings = initializeControlCounts();
    for (const item of record.ControlRecordItems ?? []) {
      countControlStatus(findings, item.ComplianceStatusId);
      countControlStatus(auditCounts, item.AuditControlStatusId);
      countControlStatus(assessorCounts, item.AssessorControlStatusId);
    }
    const family = record.ControlFamily;
    return {
      id: record.id,
      controlFamilyId: record.ControlFamilyId,
      controlFamilyName: family?.name ?? "Unknown",
      abbreviation: family?.Controls?.[0]?.ControlNumber?.number?.split("-")[0] ?? "N/A",
      date: record.lastUpdate,
      findings,
    };
  });

  return { sctmView, auditCounts, assessorCounts };
}
