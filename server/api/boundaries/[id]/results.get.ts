import { Op } from "sequelize";
import {
  Assessment,
  AssessmentItem,
  CciItem,
  CciReference,
  Stig,
  StigData,
  StigIdent,
  System,
} from "../../../../db/models";
import { initializeCounts, uniqueTransform } from "../../../utils/findings";
import {
  compareVulnNum,
  isSeverityDowngraded,
  readResultsPaging,
  requireResultsBoundary,
  resultSeverity,
} from "../../../utils/boundaryResults";
import { getHighestStigSeverity } from "~/utils/stig";
import type {
  BoundaryResultRule,
  BoundaryResultStatus,
  BoundaryResults,
} from "~/types/boundaryResults";

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 1000;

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

type RuleGroup = {
  title: string;
  stigData: StigData;
  statuses: BoundaryResultStatus[];
  severities: string[];
};

export default defineEventHandler(async (event): Promise<BoundaryResults> => {
  const { limit, offset } = readResultsPaging(event, DEFAULT_LIMIT, MAX_LIMIT);
  const { boundary, header } = await requireResultsBoundary(event);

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
          { model: System, attributes: ["id"], required: true, where: { BoundaryId: boundary.id } },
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
    let group = groups.get(stigData.id);
    if (!group) {
      group = { title: item.Assessment!.Stig!.title, stigData, statuses: [], severities: [] };
      groups.set(stigData.id, group);
    }
    group.statuses.push((item.statusOverride || item.status) as BoundaryResultStatus);
    group.severities.push(item.severityOverride || (stigData.severity ?? ""));
  }

  const ordered = [...groups.values()].sort(
    (a, b) =>
      a.title.localeCompare(b.title) ||
      compareVulnNum(a.stigData.vuln_num, b.stigData.vuln_num) ||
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
    for (const hostStatus of group.statuses) {
      counts[hostStatus]++;
      totals[totalKey[hostStatus]]++;
    }
    totalChecks += group.statuses.length;
    const status = uniqueTransform(counts) as BoundaryResultStatus;
    uniques[uniqueKey[status]]++;

    const severity = getHighestStigSeverity(group.severities, catalogSeverity);
    const ccis = [...new Set((stigData.StigIdents ?? []).map((ident) => ident.text))].sort();
    const controls = [...new Set(ccis.flatMap((cci) => controlsByCci.get(cci) ?? []))].sort();

    rules.push({
      title: group.title,
      vulnID: stigData.vuln_num,
      ruleID: stigData.rule_id,
      stigID: stigData.rule_ver,
      status,
      severity: resultSeverity(severity),
      isDowngraded: isSeverityDowngraded(severity, catalogSeverity),
      controls,
      ccis,
    });
  }

  return {
    ...header,
    ...uniques,
    totalRules: rules.length,
    ...totals,
    totalChecks,
    limit,
    offset,
    results: rules.slice(offset, offset + limit),
  };
});
