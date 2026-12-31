import { QueryTypes, type Transaction } from "sequelize";
import type {
  BoundaryCounts,
  BoundaryCountsRollup,
  UniqueCounts,
} from "../../types/boundarySummary";
import type { ControlFindingCounts } from "../../types/controlFindings";
import type { VulnCounts } from "../../types/nessus";
import { CONTROL_STATUS_BY_ID, RISK_FACTOR_BY_NESSUS_SEVERITY } from "./boundarySummary";
import { initializeCounts, initializeSeverityCounts } from "./findings";

type Row = Record<string, string | number | null>;

const FINDING_STATUSES = ["Open", "NotAFinding", "Not_Applicable", "Not_Reviewed"] as const;
const SEVERITY_CATEGORIES = ["catI", "catII", "catIII"] as const;

const BOUNDARIES_SQL = `
SELECT "id" AS "boundaryId" FROM "Boundaries" WHERE "id" IN (:boundaryIds)`;

const SYSTEMS_SQL = `
SELECT "BoundaryId" AS "boundaryId", COUNT(*) AS "systems"
FROM "Systems"
WHERE "BoundaryId" IN (:boundaryIds)
GROUP BY "BoundaryId"`;

const BOUNDARY_GROUPS_CTE = `
"boundaryGroups"("boundaryId", "groupId") AS (VALUES :boundaryGroups),`;

const RULE_GROUPS_BY_GROUP = `
  UNION ALL
  SELECT
    NULL, g."groupId", NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    MAX(r."statusRank"), MAX(r."severityRank")
  FROM "libraryRuleResults" r
  JOIN "boundaryGroups" g ON g."boundaryId" = r."boundaryId"
  GROUP BY g."groupId", r."ruleId"`;

const stigFindingsSql = (grouped: boolean) => `
WITH ${grouped ? BOUNDARY_GROUPS_CTE : ""}
"currentResults" AS (
  SELECT
    s."BoundaryId" AS "boundaryId",
    b."StigLibraryId" AS "libraryId",
    ai."StigDatumId" AS "ruleId",
    COALESCE(NULLIF(ai."statusOverride", ''), CAST(ai."status" AS TEXT)) AS "status",
    COALESCE(NULLIF(CAST(ai."severityOverride" AS TEXT), ''), CAST(sd."severity" AS TEXT))
      AS "severity"
  FROM "Systems" s
  JOIN "Boundaries" b ON b."id" = s."BoundaryId"
  JOIN "Assessments" a ON a."SystemId" = s."id" AND a."succeededByAssessmentId" IS NULL
  JOIN "AssessmentItems" ai ON ai."AssessmentId" = a."id"
  JOIN "StigData" sd ON sd."id" = ai."StigDatumId"
  WHERE s."BoundaryId" IN (:boundaryIds)
),
"ruleResults" AS (
  SELECT
    "boundaryId",
    "libraryId",
    "ruleId",
    SUM(CASE WHEN "status" = 'Open' THEN 1 ELSE 0 END) AS "Open",
    SUM(CASE WHEN "status" = 'NotAFinding' THEN 1 ELSE 0 END) AS "NotAFinding",
    SUM(CASE WHEN "status" = 'Not_Applicable' THEN 1 ELSE 0 END) AS "Not_Applicable",
    SUM(CASE WHEN "status" = 'Not_Reviewed' THEN 1 ELSE 0 END) AS "Not_Reviewed",
    SUM(CASE WHEN "status" = 'Open' AND "severity" = 'high' THEN 1 ELSE 0 END) AS "catI",
    SUM(CASE WHEN "status" = 'Open' AND "severity" = 'medium' THEN 1 ELSE 0 END) AS "catII",
    SUM(CASE WHEN "status" = 'Open' AND "severity" = 'low' THEN 1 ELSE 0 END) AS "catIII"
  FROM "currentResults"
  GROUP BY "boundaryId", "libraryId", "ruleId"
),
"libraryRuleResults" AS (
  SELECT
    "boundaryId",
    "ruleId",
    "Open", "NotAFinding", "Not_Applicable", "Not_Reviewed", "catI", "catII", "catIII",
    CASE
      WHEN "Open" > 0 THEN 4 WHEN "Not_Reviewed" > 0 THEN 3
      WHEN "NotAFinding" > 0 THEN 2 WHEN "Not_Applicable" > 0 THEN 1 ELSE 0
    END AS "statusRank",
    CASE WHEN "catI" > 0 THEN 3 WHEN "catII" > 0 THEN 2 WHEN "catIII" > 0 THEN 1 ELSE 0 END
      AS "severityRank"
  FROM "ruleResults" r
  WHERE EXISTS (
    SELECT 1
    FROM "Stig_StigData" ss
    JOIN "StigLibrary_Stigs" ls ON ls."StigId" = ss."StigId"
    WHERE ss."StigDatumId" = r."ruleId" AND ls."StigLibraryId" = r."libraryId"
  )
),
"ruleGroups" AS (
  -- Postgres will not match an untyped NULL "groupId" here to the integer of a later branch
  SELECT
    "boundaryId", CAST(NULL AS INTEGER) AS "groupId", "Open", "NotAFinding", "Not_Applicable",
    "Not_Reviewed", "catI", "catII", "catIII", "statusRank", "severityRank"
  FROM "libraryRuleResults"
  UNION ALL
  SELECT
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, MAX("statusRank"), MAX("severityRank")
  FROM "libraryRuleResults"
  GROUP BY "ruleId"${grouped ? RULE_GROUPS_BY_GROUP : ""}
)
SELECT
  "boundaryId",
  "groupId",
  SUM("Open") AS "total.Open",
  SUM("NotAFinding") AS "total.NotAFinding",
  SUM("Not_Applicable") AS "total.Not_Applicable",
  SUM("Not_Reviewed") AS "total.Not_Reviewed",
  SUM(CASE WHEN "statusRank" = 4 THEN 1 ELSE 0 END) AS "unique.Open",
  SUM(CASE WHEN "statusRank" = 3 THEN 1 ELSE 0 END) AS "unique.Not_Reviewed",
  SUM(CASE WHEN "statusRank" = 2 THEN 1 ELSE 0 END) AS "unique.NotAFinding",
  SUM(CASE WHEN "statusRank" = 1 THEN 1 ELSE 0 END) AS "unique.Not_Applicable",
  SUM("catI") AS "total.catI",
  SUM("catII") AS "total.catII",
  SUM("catIII") AS "total.catIII",
  SUM(CASE WHEN "severityRank" = 3 THEN 1 ELSE 0 END) AS "unique.catI",
  SUM(CASE WHEN "severityRank" = 2 THEN 1 ELSE 0 END) AS "unique.catII",
  SUM(CASE WHEN "severityRank" = 1 THEN 1 ELSE 0 END) AS "unique.catIII"
FROM "ruleGroups"
GROUP BY "boundaryId", "groupId"`;

const PLUGIN_GROUPS_BY_GROUP = `
  UNION ALL
  SELECT NULL, g."groupId", NULL, MAX(o."severity")
  FROM "openPlugins" o
  JOIN "boundaryGroups" g ON g."boundaryId" = o."boundaryId"
  GROUP BY g."groupId", o."pluginId"`;

const openVulnerabilitiesSql = (grouped: boolean) => `
WITH ${grouped ? BOUNDARY_GROUPS_CTE : ""}
"boundaryReportItems" AS (
  SELECT
    s."BoundaryId" AS "boundaryId",
    ri."NessusPluginId" AS "pluginId",
    CAST(ri."statusOverride" AS TEXT) AS "statusOverride",
    NULLIF(ri."severityOverride", 0) AS "severityOverride"
  FROM "NessusReportItems" ri
  JOIN "NessusReports" r ON r."id" = ri."NessusReportId"
  JOIN "Systems" s ON s."id" = r."SystemId"
  WHERE s."BoundaryId" IN (:boundaryIds)
),
"pluginResults" AS (
  SELECT
    i."boundaryId",
    p."id" AS "pluginId",
    CAST(p."riskFactor" AS TEXT) AS "riskFactor",
    COUNT(*) AS "hosts",
    MAX(CASE WHEN i."statusOverride" = 'Open' THEN 1 ELSE 0 END) AS "overriddenOpen",
    MAX(CASE WHEN i."statusOverride" IN ('NotAFinding', 'Not_Applicable', 'Not_Reviewed')
      THEN 1 ELSE 0 END) AS "overriddenClosed",
    MAX(i."severityOverride") AS "severityOverride"
  FROM "boundaryReportItems" i
  JOIN "NessusPlugins" p ON p."id" = i."pluginId"
  WHERE EXISTS (SELECT 1 FROM "Cve_NessusPlugins" cp WHERE cp."NessusPluginId" = p."id")
  GROUP BY i."boundaryId", p."id", p."riskFactor"
),
"openPlugins" AS (
  SELECT
    "boundaryId",
    "pluginId",
    "hosts",
    COALESCE(
      "severityOverride",
      CASE "riskFactor"
        WHEN 'None' THEN 0 WHEN 'Low' THEN 1 WHEN 'Medium' THEN 2 WHEN 'High' THEN 3
        WHEN 'Critical' THEN 4
      END
    ) AS "severity"
  FROM "pluginResults"
  WHERE "overriddenOpen" = 1 OR "overriddenClosed" = 0
),
"pluginGroups" AS (
  SELECT "boundaryId", CAST(NULL AS INTEGER) AS "groupId", "hosts", "severity" FROM "openPlugins"
  UNION ALL
  SELECT NULL, NULL, NULL, MAX("severity") FROM "openPlugins" GROUP BY "pluginId"${
    grouped ? PLUGIN_GROUPS_BY_GROUP : ""
  }
)
SELECT "boundaryId", "groupId", "severity", COUNT(*) AS "plugins", SUM("hosts") AS "hosts"
FROM "pluginGroups"
GROUP BY "boundaryId", "groupId", "severity"`;

const CONTROL_STATUSES_SQL = `
SELECT
  cr."BoundaryId" AS "boundaryId",
  cri."AuditControlStatusId" AS "auditStatusId",
  cri."AssessorControlStatusId" AS "assessorStatusId",
  COUNT(*) AS "items"
FROM "ControlRecordItems" cri
JOIN "ControlRecords" cr ON cr."id" = cri."ControlRecordId"
JOIN "Boundaries" b ON b."id" = cr."BoundaryId"
JOIN "PolicyDocuments" pd ON pd."id" = b."PolicyDocumentId"
WHERE cr."BoundaryId" IN (:boundaryIds)
  AND cr."ControlRevisionId" = (
    SELECT MIN(rev."id") FROM "ControlRevisions" rev WHERE rev."name" = 'rev' || pd."version"
  )
GROUP BY cr."BoundaryId", cri."AuditControlStatusId", cri."AssessorControlStatusId"`;

export async function getBoundaryCounts(
  boundaryIds: number[],
  groupOf: Map<number, number> = new Map(),
): Promise<BoundaryCountsRollup> {
  const rollup: BoundaryCountsRollup = {
    byBoundary: new Map(),
    uniqueAcrossBoundaries: emptyUniqueCounts(),
    uniqueByGroup: new Map([...new Set(groupOf.values())].map((id) => [id, emptyUniqueCounts()])),
  };
  if (boundaryIds.length === 0) return rollup;

  const boundaryGroups = [...groupOf].filter(([boundaryId]) => boundaryIds.includes(boundaryId));
  const grouped = boundaryGroups.length > 0;
  const replacements = { boundaryIds, boundaryGroups };
  const [boundaries, systems, stigFindings, openVulnerabilities, controlStatuses] =
    await Promise.all([
      select(BOUNDARIES_SQL, replacements),
      select(SYSTEMS_SQL, replacements),
      selectWithoutJit(stigFindingsSql(grouped), replacements),
      select(openVulnerabilitiesSql(grouped), replacements),
      select(CONTROL_STATUSES_SQL, replacements),
    ]);

  const { byBoundary, uniqueAcrossBoundaries, uniqueByGroup } = rollup;
  for (const row of boundaries) byBoundary.set(Number(row.boundaryId), emptyBoundaryCounts());
  const countsFor = (row: Row) => byBoundary.get(Number(row.boundaryId));
  const uniqueCountsFor = (row: Row) =>
    row.groupId === null ? uniqueAcrossBoundaries : uniqueByGroup.get(Number(row.groupId));

  for (const row of systems) {
    const counts = countsFor(row);
    if (counts) counts.systemCount = Number(row.systems);
  }
  for (const row of stigFindings) {
    if (row.boundaryId === null) {
      const unique = uniqueCountsFor(row);
      if (unique) applyUniqueStigFindings(unique, row);
      continue;
    }
    const counts = countsFor(row);
    if (!counts) continue;
    applyTotalStigFindings(counts, row);
    applyUniqueStigFindings(counts, row);
  }
  for (const row of openVulnerabilities) {
    if (row.boundaryId === null) {
      const unique = uniqueCountsFor(row);
      if (unique) applyUniqueOpenVulnerabilities(unique, row);
      continue;
    }
    const counts = countsFor(row);
    if (!counts) continue;
    applyTotalOpenVulnerabilities(counts, row);
    applyUniqueOpenVulnerabilities(counts, row);
  }
  for (const row of controlStatuses) {
    const counts = countsFor(row);
    if (counts) applyControlStatuses(counts, row);
  }
  return rollup;
}

type Replacements = { boundaryIds: number[]; boundaryGroups: [number, number][] };

function select(sql: string, replacements: Replacements, transaction?: Transaction) {
  return sequelize.query<Row>(sql, {
    type: QueryTypes.SELECT,
    replacements,
    transaction,
  });
}

// Its plan cost sits near jit_optimize_above_cost, where compiling took longer than the query.
function selectWithoutJit(sql: string, replacements: Replacements) {
  if (sequelize.getDialect() !== "postgres") return select(sql, replacements);
  return sequelize.transaction(async (transaction) => {
    await sequelize.query("SET LOCAL jit = off", { transaction });
    return select(sql, replacements, transaction);
  });
}

function emptyVulnCounts(): VulnCounts {
  return { Critical: 0, High: 0, Medium: 0, Low: 0, None: 0 };
}

function emptyControlCounts(): ControlFindingCounts {
  return { Compliant: 0, Non_Compliant: 0, Not_Applicable: 0, Not_Reviewed: 0 };
}

export function emptyUniqueCounts(): UniqueCounts {
  return {
    uniqueCounts: initializeCounts(),
    uniqueSeverityCounts: initializeSeverityCounts(),
    vulnUniqueCounts: emptyVulnCounts(),
  };
}

export function emptyBoundaryCounts(): BoundaryCounts {
  return {
    systemCount: 0,
    totalCounts: initializeCounts(),
    totalSeverityCounts: initializeSeverityCounts(),
    vulnTotalCounts: emptyVulnCounts(),
    ...emptyUniqueCounts(),
    auditCounts: emptyControlCounts(),
    assessorCounts: emptyControlCounts(),
  };
}

function applyTotalStigFindings(counts: BoundaryCounts, row: Row) {
  for (const status of FINDING_STATUSES)
    counts.totalCounts[status] = Number(row[`total.${status}`]);
  for (const category of SEVERITY_CATEGORIES) {
    counts.totalSeverityCounts[category] = Number(row[`total.${category}`]);
  }
}

function applyUniqueStigFindings(counts: UniqueCounts, row: Row) {
  for (const status of FINDING_STATUSES) {
    counts.uniqueCounts[status] = Number(row[`unique.${status}`]);
  }
  for (const category of SEVERITY_CATEGORIES) {
    counts.uniqueSeverityCounts[category] = Number(row[`unique.${category}`]);
  }
}

function riskFactorOf(row: Row) {
  if (row.severity === null) return undefined;
  return RISK_FACTOR_BY_NESSUS_SEVERITY[Number(row.severity)] as keyof VulnCounts | undefined;
}

function applyTotalOpenVulnerabilities(counts: BoundaryCounts, row: Row) {
  const riskFactor = riskFactorOf(row);
  if (riskFactor) counts.vulnTotalCounts[riskFactor] += Number(row.hosts);
}

function applyUniqueOpenVulnerabilities(counts: UniqueCounts, row: Row) {
  const riskFactor = riskFactorOf(row);
  if (riskFactor) counts.vulnUniqueCounts[riskFactor] += Number(row.plugins);
}

function applyControlStatuses(counts: BoundaryCounts, row: Row) {
  const items = Number(row.items);
  const auditStatus = CONTROL_STATUS_BY_ID[Number(row.auditStatusId)];
  const assessorStatus = CONTROL_STATUS_BY_ID[Number(row.assessorStatusId)];
  if (auditStatus) counts.auditCounts[auditStatus] += items;
  if (assessorStatus) counts.assessorCounts[assessorStatus] += items;
}
