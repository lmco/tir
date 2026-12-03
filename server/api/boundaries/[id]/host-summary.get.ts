import { Op } from "sequelize";
import { Assessment, AssessmentItem, Stig, StigData, System } from "../../../../db/models";
import {
  compareVulnNum,
  isSeverityDowngraded,
  readResultsPaging,
  requireResultsBoundary,
  resultSeverity,
  resultStatus,
} from "../../../utils/boundaryResults";
import type { BoundaryHost, BoundaryHostStig, BoundaryHostSummary } from "~/types/boundaryResults";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const splitList = (value: string | null | undefined): string[] =>
  (value ?? "")
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);

export default defineEventHandler(async (event): Promise<BoundaryHostSummary> => {
  const { limit, offset } = readResultsPaging(event, DEFAULT_LIMIT, MAX_LIMIT);
  const { boundary, header } = await requireResultsBoundary(event);

  const systems = await System.findAll({
    attributes: ["id", "name", "hostName", "hostFQDN", "hostIP", "hostMAC"],
    where: { BoundaryId: boundary.id },
    include: [
      {
        model: Assessment,
        attributes: ["id"],
        required: true,
        where: { succeededByAssessmentId: { [Op.is]: null } },
        include: [{ model: Stig, attributes: ["id", "title"], required: true }],
      },
    ],
  });

  const hosts = systems
    .map((system) => ({ system, host: system.hostName || system.name }))
    .sort((a, b) => a.host.localeCompare(b.host) || a.system.id - b.system.id);
  const page = hosts.slice(offset, offset + limit);

  const stigByAssessment = new Map<number, BoundaryHostStig>();
  const results: BoundaryHost[] = page.map(({ system, host }) => {
    const stigs = (system.Assessments ?? [])
      .map((assessment) => {
        const stig: BoundaryHostStig = { title: assessment.Stig!.title, findings: [] };
        stigByAssessment.set(assessment.id, stig);
        return stig;
      })
      .sort((a, b) => a.title.localeCompare(b.title));
    return {
      systemID: system.id,
      host,
      fqdn: system.hostFQDN ?? "",
      ip: splitList(system.hostIP),
      mac: splitList(system.hostMAC),
      stigs,
    };
  });

  const items =
    stigByAssessment.size === 0
      ? []
      : await AssessmentItem.findAll({
          attributes: ["id", "status", "statusOverride", "severityOverride", "AssessmentId"],
          where: { AssessmentId: { [Op.in]: [...stigByAssessment.keys()] } },
          include: [
            {
              model: StigData,
              attributes: ["id", "vuln_num", "rule_id", "rule_ver", "severity"],
              required: true,
            },
          ],
        });

  for (const item of items) {
    const stigData = item.StigDatum!;
    const catalogSeverity = stigData.severity ?? "";
    const effectiveSeverity = item.severityOverride || catalogSeverity;
    stigByAssessment.get(item.AssessmentId)!.findings.push({
      vulnID: stigData.vuln_num,
      ruleID: stigData.rule_id,
      stigID: stigData.rule_ver,
      status: resultStatus(item.statusOverride || item.status),
      severity: resultSeverity(effectiveSeverity),
      isDowngraded: isSeverityDowngraded(effectiveSeverity, catalogSeverity),
    });
  }
  for (const stig of stigByAssessment.values()) {
    stig.findings.sort((a, b) => compareVulnNum(a.vulnID, b.vulnID));
  }

  return { ...header, totalHosts: hosts.length, limit, offset, results };
});
