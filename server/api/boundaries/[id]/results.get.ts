import { Op } from "sequelize";
import {
  Assessment,
  AssessmentItem,
  Boundary,
  CciItem,
  CciReference,
  Stig,
  StigData,
  StigIdent,
  System,
  Tier,
} from "../../../../db/models";
import { initializeCounts, uniqueTransform } from "../../../utils/findings";
import { getHighestStigSeverity } from "~/utils/stig";
import type {
  BoundaryResultHost,
  BoundaryResultRule,
  BoundaryResultSeverity,
  BoundaryResultStatus,
  BoundaryResults,
} from "~/types/boundaryResults";

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 1000;

const severityRank: Record<string, number> = { high: 3, medium: 2, low: 1 };
const severityLabel: Record<string, BoundaryResultSeverity> = {
  high: "CAT I",
  medium: "CAT II",
  low: "CAT III",
};

// The one place stored statuses become response strings, so an alternate style can be added here.
const statusLabel: Record<string, BoundaryResultStatus> = {
  Open: "Open",
  NotAFinding: "NotAFinding",
  Not_Applicable: "Not_Applicable",
  Not_Reviewed: "Not_Reviewed",
};

const totalKey = {
  Open: "totalOpen",
  NotAFinding: "totalClose",
  Not_Applicable: "totalNA",
  Not_Reviewed: "totalNotReviewed",
} as const;

const uniqueKey = {
  Open: "uniqueOpen",
  NotAFinding: "uniqueClose",
  Not_Applicable: "uniqueNA",
  Not_Reviewed: "uniqueNotReviewed",
} as const;

const splitList = (value: string | null | undefined): string[] =>
  (value ?? "")
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);

const isDowngraded = (effective: string, catalog: string): boolean =>
  (severityRank[effective] ?? 0) < (severityRank[catalog] ?? 0);

function readWholeNumber(value: unknown, name: string, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const text = String(value);
  if (!/^\d+$/.test(text)) {
    throw createError({ statusCode: 400, statusMessage: `${name} must be a whole number.` });
  }
  return parseInt(text, 10);
}

type RuleGroup = {
  title: string;
  stigData: StigData;
  hosts: (BoundaryResultHost & { effectiveSeverity: string })[];
};

export default defineEventHandler(async (event): Promise<BoundaryResults> => {
  const rawId = getRouterParam(event, "id") ?? "";
  if (!/^\d+$/.test(rawId)) {
    throw createError({ statusCode: 400, statusMessage: "Valid boundary id required." });
  }
  const boundaryId = parseInt(rawId, 10);

  const query = getQuery(event);
  const requestedLimit = readWholeNumber(query.limit, "limit", DEFAULT_LIMIT);
  if (requestedLimit < 1) {
    throw createError({ statusCode: 400, statusMessage: "limit must be at least 1." });
  }
  const limit = Math.min(requestedLimit, MAX_LIMIT);
  const offset = readWholeNumber(query.offset, "offset", 0);

  const checkResult = await userCheck(event, undefined, boundaryId, undefined);
  if (!checkResult.BoundaryRoleId) {
    throw createError({
      statusCode: 401,
      statusMessage: "Permission Not Granted. Not a member of this boundary.",
    });
  }

  const boundary = await Boundary.findByPk(boundaryId, {
    attributes: ["id", "name", "PolicyDocumentId"],
    include: [{ model: Tier, attributes: ["id", "name"] }],
  });
  if (!boundary) {
    throw createError({ statusCode: 404, statusMessage: `Boundary not found: ${boundaryId}` });
  }

  const cciItems = await CciItem.findAll({
    attributes: ["cciId"],
    include: [
      {
        model: CciReference,
        attributes: ["index"],
        through: { attributes: [] },
        required: true,
        where: { PolicyDocumentId: boundary.PolicyDocumentId },
      },
    ],
  });
  const controlsByCci = new Map<string, string[]>();
  for (const item of cciItems) {
    controlsByCci.set(
      item.cciId,
      (item.CciReferences ?? []).map((reference) => reference.index).filter(Boolean),
    );
  }

  const items = await AssessmentItem.findAll({
    attributes: ["id", "status", "statusOverride", "severityOverride"],
    include: [
      {
        model: Assessment,
        attributes: ["id"],
        required: true,
        where: { succeededByAssessmentId: { [Op.is]: null } },
        include: [
          {
            model: System,
            attributes: ["id", "name", "hostName", "hostFQDN", "hostIP", "hostMAC"],
            required: true,
            where: { BoundaryId: boundaryId },
          },
          { model: Stig, attributes: ["id", "title"], required: true },
        ],
      },
      {
        model: StigData,
        attributes: ["id", "vuln_num", "rule_id", "rule_ver", "severity"],
        required: true,
        include: [
          {
            model: StigIdent,
            attributes: ["text"],
            through: { attributes: [] },
            required: false,
            where: { system: { [Op.like]: "%cci" } },
          },
        ],
      },
    ],
  });

  const groups = new Map<number, RuleGroup>();
  for (const item of items) {
    const stigData = item.StigDatum!;
    const system = item.Assessment!.System!;
    const catalogSeverity = stigData.severity ?? "";
    const effectiveSeverity = item.severityOverride || catalogSeverity;

    let group = groups.get(stigData.id);
    if (!group) {
      group = { title: item.Assessment!.Stig!.title, stigData, hosts: [] };
      groups.set(stigData.id, group);
    }
    group.hosts.push({
      host: system.hostName || system.name,
      fqdn: system.hostFQDN ?? "",
      ip: splitList(system.hostIP),
      mac: splitList(system.hostMAC),
      status: statusLabel[item.statusOverride || item.status],
      severity: severityLabel[effectiveSeverity] ?? "",
      isDowngraded: isDowngraded(effectiveSeverity, catalogSeverity),
      effectiveSeverity,
    });
  }

  const ordered = [...groups.values()].sort(
    (a, b) =>
      a.title.localeCompare(b.title) ||
      a.stigData.vuln_num.localeCompare(b.stigData.vuln_num, undefined, { numeric: true }) ||
      a.stigData.id - b.stigData.id,
  );

  const totals = { totalOpen: 0, totalClose: 0, totalNA: 0, totalNotReviewed: 0 };
  const uniques = { uniqueOpen: 0, uniqueClose: 0, uniqueNA: 0, uniqueNotReviewed: 0 };
  let totalChecks = 0;
  const rules: BoundaryResultRule[] = [];
  for (const group of ordered) {
    const { stigData } = group;
    const catalogSeverity = stigData.severity ?? "";

    const counts = initializeCounts();
    for (const host of group.hosts) {
      counts[host.status]++;
      totals[totalKey[host.status]]++;
    }
    totalChecks += group.hosts.length;
    const status = uniqueTransform(counts) as BoundaryResultStatus;
    uniques[uniqueKey[status]]++;

    const severity = getHighestStigSeverity(
      group.hosts.map((host) => host.effectiveSeverity),
      catalogSeverity,
    );

    const ccis = [...new Set((stigData.StigIdents ?? []).map((ident) => ident.text))].sort();
    const controls = [...new Set(ccis.flatMap((cci) => controlsByCci.get(cci) ?? []))].sort();

    rules.push({
      title: group.title,
      vulnID: stigData.vuln_num,
      ruleID: stigData.rule_id,
      stigID: stigData.rule_ver,
      status,
      severity: severityLabel[severity] ?? "",
      isDowngraded: isDowngraded(severity, catalogSeverity),
      controls,
      ccis,
      hosts: group.hosts
        .map(({ effectiveSeverity: _effectiveSeverity, ...host }) => host)
        .sort((a, b) => a.host.localeCompare(b.host)),
    });
  }

  return {
    companyID: boundary.Tier?.id ?? null,
    companyName: boundary.Tier?.name ?? "",
    boundaryID: boundary.id,
    boundaryName: boundary.name,
    ...uniques,
    totalRules: rules.length,
    ...totals,
    totalChecks,
    limit,
    offset,
    results: rules.slice(offset, offset + limit),
  };
});
