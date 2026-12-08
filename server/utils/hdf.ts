import { createHash } from "node:crypto";
import { version } from "../../package.json";
import { Boundary, CciItem, CciReference, System } from "../../db/models";
import {
  getEvaluationSummary,
  type EvalSummary,
  type EvalSummaryAssessmentItem,
  type EvalSummaryOverride,
  type EvalSummaryStigData,
} from "./evaluations";
import { Cve } from "~/db/models/cve";
import { NessusOverride } from "~/db/models/nessusOverride";
import { NessusPlugin } from "~/db/models/nessusPlugin";
import { NessusReport } from "~/db/models/nessusReport";
import { NessusReportItem } from "~/db/models/nessusReportItem";
import { Protocol } from "~/db/models/protocols";
import { catSeverityToStig } from "~/utils/stig";

export type HdfStatus = "passed" | "failed" | "skipped";

export type HdfOverrideTag = {
  system: string;
  type: "status" | "severity";
  value: string;
  original: string;
  justification?: string;
  locked?: boolean;
};

export type HdfResult = {
  status: HdfStatus;
  code_desc: string;
  start_time: string;
  run_time: number;
  message?: string;
  skip_message?: string;
};

export type HdfControl = {
  id: string;
  title: string;
  desc: string;
  descriptions: { label: string; data: string }[];
  impact: number;
  refs: never[];
  tags: Record<string, unknown>;
  code: string;
  source_location: Record<string, never>;
  results: HdfResult[];
};

export type HdfProfile = {
  name: string;
  title: string;
  version: string;
  summary: string;
  supports: never[];
  attributes: never[];
  groups: never[];
  status: "loaded";
  sha256: string;
  controls: HdfControl[];
};

export type HdfDocument = {
  platform: { name: string; release: string; target_id: string };
  version: string;
  statistics: { duration: number };
  profiles: HdfProfile[];
};

export type HdfNessusPlugin = {
  pluginId: number;
  pluginName: string;
  severity: number;
  riskFactor: string;
  description: string;
  synopsis: string;
  solution: string;
  cves: string[];
};

export type HdfNessusItem = {
  systemName: string;
  port: number;
  protocol: string;
  pluginSeverity: number;
  pluginOutput: string | null;
  severityOverride: number | null;
  severityOverrideJustification: string | null;
  statusOverride: string | null;
  statusOverrideJustification: string | null;
  statusLock: string | null;
  severityLock: number | null;
};

const STIG_IMPACT: Record<string, number> = { low: 0.3, medium: 0.5, high: 0.7 };
const NESSUS_IMPACT = [0, 0.3, 0.5, 0.7, 0.9];
const NESSUS_SEVERITY = ["None", "Low", "Medium", "High", "Critical"];
const SKIP_REASON: Record<string, string> = {
  Not_Applicable: "Not Applicable",
  Not_Reviewed: "Not Reviewed",
};

export function hdfStatus(status: string | null | undefined): HdfStatus {
  if (status === "Open") return "failed";
  if (status === "NotAFinding") return "passed";
  return "skipped";
}

// HDF has no Not Applicable result status. Heimdall reads a control with impact 0 as Not Applicable.
export function hdfStigImpact(severity: string, statuses: string[]): number {
  if (statuses.length > 0 && statuses.every((status) => status === "Not_Applicable")) return 0;
  return STIG_IMPACT[severity] ?? 0.5;
}

export function hdfNessusImpact(severity: number): number {
  return NESSUS_IMPACT[severity] ?? 0;
}

function hdfResult(status: string, codeDesc: string, detail: string, startTime: string): HdfResult {
  const result: HdfResult = {
    status: hdfStatus(status),
    code_desc: codeDesc,
    start_time: startTime,
    run_time: 0,
  };
  if (result.status === "skipped") {
    result.skip_message = detail || SKIP_REASON[status] || "Not Reviewed";
    return result;
  }
  if (detail) result.message = detail;
  return result;
}

function joinText(...parts: (string | null | undefined)[]): string {
  return parts.filter((part) => part && part.trim()).join("\n\n");
}

// A lock wins over the override saved on the assessment item, as it does in the STIG views.
// The item's justification was written for the item override, so a locked value does not carry it.
export function resolveStigItem(
  item: EvalSummaryAssessmentItem,
  locks: EvalSummaryOverride[],
  stigSeverity: string,
) {
  const system = item.Assessment.System;
  const lockOf = (type: string) =>
    locks.find((lock) => lock.systemId === system.id && lock.type === type);
  const statusLock = lockOf("status");
  const severityLock = lockOf("severity");

  const status = statusLock?.value || item.statusOverride || item.status;
  const severity: string =
    catSeverityToStig(severityLock?.value) || item.severityOverride || stigSeverity;

  const overrides: HdfOverrideTag[] = [];
  if (statusLock || item.statusOverride) {
    overrides.push({
      system: system.name,
      type: "status",
      value: status,
      original: item.status,
      ...(statusLock
        ? { locked: true }
        : item.statusOverrideJustification && {
            justification: item.statusOverrideJustification,
          }),
    });
  }
  if (severityLock || item.severityOverride) {
    overrides.push({
      system: system.name,
      type: "severity",
      value: severity,
      original: stigSeverity,
      ...(severityLock
        ? { locked: true }
        : item.severityOverrideJustification && {
            justification: item.severityOverrideJustification,
          }),
    });
  }

  return { systemName: system.name, status, severity, overrides };
}

export function hdfStigControl(
  stigData: EvalSummaryStigData,
  startTime: string,
  nistByCci: Map<string, string[]> = new Map(),
): HdfControl {
  const ccis = stigData.StigIdents.map((ident) => ident.text);
  const nist = [...new Set(ccis.flatMap((cci) => nistByCci.get(cci) ?? []))];
  const resolved = stigData.AssessmentItems.map((item) => ({
    item,
    ...resolveStigItem(item, stigData.Overrides, stigData.severity),
  }));
  const overrides = resolved.flatMap((entry) => entry.overrides);

  return {
    id: stigData.vuln_num,
    title: stigData.rule_title,
    desc: stigData.vuln_discuss ?? "",
    descriptions: [
      { label: "check", data: stigData.check_check_content ?? "" },
      { label: "fix", data: stigData.fixtext ?? "" },
    ],
    impact: hdfStigImpact(
      stigData.effectiveSeverity,
      resolved.map((entry) => entry.status),
    ),
    refs: [],
    tags: {
      gid: stigData.vuln_num,
      gtitle: stigData.group_title,
      rid: stigData.rule_id,
      stig_id: stigData.rule_ver,
      severity: stigData.effectiveSeverity,
      cci: ccis,
      ...(nist.length > 0 && { nist }),
      ...(stigData.effectiveSeverity !== stigData.severity && {
        original_severity: stigData.severity,
      }),
      ...(overrides.length > 0 && { overrides }),
    },
    code: "",
    source_location: {},
    results: resolved.map((entry) =>
      hdfResult(
        entry.status,
        `${entry.systemName}: ${entry.status}`,
        joinText(entry.item.finding_details, entry.item.comments),
        startTime,
      ),
    ),
  };
}

// Severity locks are stored as text, either the number or the risk name.
export function hdfNessusLockSeverity(value: string | null | undefined): number | null {
  if (value == null || value.trim() === "") return null;
  const index = NESSUS_SEVERITY.findIndex((name) => name.toLowerCase() === value.toLowerCase());
  if (index >= 0) return index;
  const severity = Number(value);
  return Number.isInteger(severity) && severity >= 0 && severity <= 4 ? severity : null;
}

// Findings that are still open set the severity, as in the vulnerability view.
function hdfNessusSeverity(
  pluginSeverity: number,
  findings: { status: string; severity: number }[],
): number {
  if (findings.length === 0) return pluginSeverity;
  const highest = (statuses: string[]) =>
    findings
      .filter((finding) => statuses.includes(finding.status))
      .reduce((max, finding) => Math.max(max, finding.severity), -1);

  const open = highest(["Open", "Not_Reviewed"]);
  if (open >= 0) return open;
  return Math.max(highest(["NotAFinding"]), 0);
}

export function hdfNessusControl(
  plugin: HdfNessusPlugin,
  items: HdfNessusItem[],
  startTime: string,
): HdfControl {
  const overrides: HdfOverrideTag[] = [];
  const resolved = items.map((item) => {
    // A lock wins over the override saved on the report item, as it does for STIG locks.
    const status = item.statusLock || item.statusOverride || "Open";
    // A severity override of None is stored as 0, so only null means no override.
    const severity = item.severityLock ?? item.severityOverride ?? item.pluginSeverity;

    if (item.statusLock || item.statusOverride) {
      overrides.push({
        system: item.systemName,
        type: "status",
        value: status,
        original: "Open",
        ...(item.statusLock
          ? { locked: true }
          : item.statusOverrideJustification && {
              justification: item.statusOverrideJustification,
            }),
      });
    }
    if (item.severityLock != null || item.severityOverride != null) {
      overrides.push({
        system: item.systemName,
        type: "severity",
        value: NESSUS_SEVERITY[severity] ?? String(severity),
        original: NESSUS_SEVERITY[item.pluginSeverity] ?? String(item.pluginSeverity),
        ...(item.severityLock != null
          ? { locked: true }
          : item.severityOverrideJustification && {
              justification: item.severityOverrideJustification,
            }),
      });
    }
    return { item, status, severity };
  });

  const severity = hdfNessusSeverity(plugin.severity, resolved);

  return {
    id: String(plugin.pluginId),
    title: plugin.pluginName,
    desc: joinText(plugin.synopsis, plugin.description),
    descriptions: [
      { label: "check", data: plugin.description ?? "" },
      { label: "fix", data: plugin.solution ?? "" },
    ],
    impact: hdfNessusImpact(severity),
    refs: [],
    tags: {
      severity: NESSUS_SEVERITY[severity] ?? String(severity),
      plugin_severity: plugin.severity,
      risk_factor: plugin.riskFactor,
      ...(plugin.cves.length > 0 && { cve: plugin.cves }),
      ...(overrides.length > 0 && { overrides }),
    },
    code: "",
    source_location: {},
    results: resolved.map((entry) =>
      hdfResult(
        entry.status,
        `${entry.item.systemName} ${entry.item.protocol}/${entry.item.port}: ${entry.status}`,
        entry.item.pluginOutput ?? "",
        startTime,
      ),
    ),
  };
}

function hdfProfile(
  name: string,
  title: string,
  profileVersion: string,
  summary: string,
  controls: HdfControl[],
): HdfProfile {
  return {
    name,
    title,
    version: profileVersion,
    summary,
    supports: [],
    attributes: [],
    groups: [],
    status: "loaded",
    sha256: createHash("sha256").update(`${name}\n${profileVersion}`).digest("hex"),
    controls,
  };
}

export function hdfStigProfile(
  stig: EvalSummary,
  startTime: string,
  nistByCci: Map<string, string[]> = new Map(),
): HdfProfile {
  const stigVersion = `V${stig.version}R${stig.stigRelease}`;
  return hdfProfile(
    stig.title,
    stig.title,
    stigVersion,
    joinText(`${stig.title} ${stigVersion}`, stig.stigDate),
    stig.StigData.map((stigData) => hdfStigControl(stigData, startTime, nistByCci)),
  );
}

async function nistControlsByCci(
  policyDocumentId: number,
  ccis: string[],
): Promise<Map<string, string[]>> {
  if (ccis.length === 0) return new Map();
  const items = await CciItem.findAll({
    attributes: ["id", "cciId"],
    where: { cciId: ccis },
    include: [
      {
        model: CciReference,
        attributes: ["index"],
        through: { attributes: [] },
        where: { PolicyDocumentId: policyDocumentId },
      },
    ],
  });
  return new Map(
    items.map((item) => [
      item.cciId,
      (item.CciReferences ?? []).map((reference) => reference.index).filter(Boolean),
    ]),
  );
}

async function stigProfiles(
  boundaryId: number,
  policyDocumentId: number,
  startTime: string,
): Promise<HdfProfile[]> {
  let summary: EvalSummary[];
  try {
    summary = (await getEvaluationSummary(boundaryId)) as EvalSummary[];
  } catch (error) {
    // getEvaluationSummary reports a boundary without STIG results as a 404.
    if ((error as { statusCode?: number }).statusCode === 404) return [];
    throw error;
  }
  const ccis = new Set(
    summary.flatMap((stig) =>
      stig.StigData.flatMap((stigData) => stigData.StigIdents.map((ident) => ident.text)),
    ),
  );
  const nistByCci = await nistControlsByCci(policyDocumentId, [...ccis]);
  return summary.map((stig) => hdfStigProfile(stig, startTime, nistByCci));
}

async function nessusProfile(boundaryId: number, startTime: string): Promise<HdfProfile | null> {
  const systems = await System.findAll({
    where: { BoundaryId: boundaryId },
    attributes: ["id", "name"],
  });
  const reports = await NessusReport.findAll({
    where: { SystemId: systems.map((system) => system.id) },
    attributes: ["id", "SystemId"],
  });
  if (reports.length === 0) return null;

  const items = await NessusReportItem.findAll({
    where: { NessusReportId: reports.map((report) => report.id) },
    attributes: [
      "id",
      "port",
      "pluginOutput",
      "severityOverride",
      "severityOverrideJustification",
      "statusOverride",
      "statusOverrideJustification",
      "NessusPluginId",
      "NessusReportId",
      "ProtocolId",
    ],
    order: [["id", "ASC"]],
  });
  if (items.length === 0) return null;

  const plugins = await NessusPlugin.findAll({
    where: { id: [...new Set(items.map((item) => item.NessusPluginId))] },
    attributes: [
      "id",
      "pluginId",
      "pluginName",
      "severity",
      "riskFactor",
      "description",
      "synopsis",
      "solution",
    ],
    include: [{ model: Cve, attributes: ["cveId"], through: { attributes: [] } }],
  });
  const protocols = await Protocol.findAll({ attributes: ["id", "name"] });
  const locks = await NessusOverride.findAll({
    where: { SystemId: systems.map((system) => system.id) },
    attributes: ["type", "value", "SystemId", "NessusPluginId"],
  });

  const systemNames = new Map(systems.map((system) => [system.id, system.name]));
  const reportSystems = new Map(reports.map((report) => [report.id, report.SystemId]));
  const lockValues = new Map(
    locks.map((lock) => [
      `${lock.SystemId}:${lock.NessusPluginId}:${lock.type.toLowerCase()}`,
      lock.value,
    ]),
  );
  const protocolNames = new Map(protocols.map((protocol) => [protocol.id, protocol.name]));

  const pluginSeverities = new Map(plugins.map((plugin) => [plugin.id, plugin.severity]));
  const itemsByPlugin = new Map<number, HdfNessusItem[]>();
  for (const item of items) {
    const pluginItems = itemsByPlugin.get(item.NessusPluginId) ?? [];
    const systemId = reportSystems.get(item.NessusReportId);
    const lockKey = `${systemId}:${item.NessusPluginId}`;
    pluginItems.push({
      systemName: (systemId !== undefined && systemNames.get(systemId)) || "",
      port: item.port,
      protocol: protocolNames.get(item.ProtocolId) ?? "",
      pluginSeverity: pluginSeverities.get(item.NessusPluginId) ?? 0,
      pluginOutput: item.pluginOutput,
      severityOverride: item.severityOverride == null ? null : Number(item.severityOverride),
      severityOverrideJustification: item.severityOverrideJustification,
      statusOverride: item.statusOverride,
      statusOverrideJustification: item.statusOverrideJustification,
      statusLock: lockValues.get(`${lockKey}:status`) || null,
      severityLock: hdfNessusLockSeverity(lockValues.get(`${lockKey}:severity`)),
    });
    itemsByPlugin.set(item.NessusPluginId, pluginItems);
  }

  // A plugin has one row per plugin version. The newest row describes the control, and each
  // finding keeps the severity of the version it was scanned with.
  const newestPlugin = new Map<number, NessusPlugin>();
  const itemsByPluginId = new Map<number, HdfNessusItem[]>();
  for (const plugin of plugins.slice().sort((a, b) => a.id - b.id)) {
    newestPlugin.set(plugin.pluginId, plugin);
    const pluginItems = itemsByPluginId.get(plugin.pluginId) ?? [];
    pluginItems.push(...(itemsByPlugin.get(plugin.id) ?? []));
    itemsByPluginId.set(plugin.pluginId, pluginItems);
  }

  const controls = [...newestPlugin.values()]
    .sort((a, b) => a.pluginId - b.pluginId)
    .map((plugin) =>
      hdfNessusControl(
        {
          pluginId: plugin.pluginId,
          pluginName: plugin.pluginName,
          severity: plugin.severity,
          riskFactor: plugin.riskFactor,
          description: plugin.description,
          synopsis: plugin.synopsis,
          solution: plugin.solution,
          cves: (plugin.Cves ?? []).map((cve) => cve.cveId),
        },
        itemsByPluginId.get(plugin.pluginId) ?? [],
        startTime,
      ),
    );

  return hdfProfile(
    "Nessus",
    "Nessus Scan Results",
    version,
    `Nessus findings for ${reports.length} system(s)`,
    controls,
  );
}

export async function convertToHDF(boundaryId: number): Promise<HdfDocument | null> {
  const boundary = await Boundary.findByPk(boundaryId, {
    attributes: ["id", "name", "PolicyDocumentId"],
  });
  if (!boundary) return null;

  const started = Date.now();
  const startTime = new Date(started).toISOString();
  const profiles = await stigProfiles(boundaryId, boundary.PolicyDocumentId, startTime);
  const nessus = await nessusProfile(boundaryId, startTime);
  if (nessus) profiles.push(nessus);

  logger.info({
    service: "Export",
    message: `HDF export for BoundaryId: ${boundaryId} built ${profiles.length} profile(s)`,
  });

  return {
    platform: { name: "TIR", release: version, target_id: boundary.name },
    version,
    statistics: { duration: (Date.now() - started) / 1000 },
    profiles,
  };
}
