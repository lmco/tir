import { Op } from "sequelize";
import {
  Assessment,
  AssessmentItem,
  Boundary,
  Control,
  ControlEnhancement,
  ControlFamily,
  ControlNumber,
  ControlRecord,
  ControlRecordItem,
  Stig,
  StigData,
  StigAlias,
  PolicyDocument,
  StigLibrary,
  System,
} from "../../db/models";
import type {
  BoundaryComparison,
  ComparedBoundary,
  ComparedStig,
  ControlFamilyPosture,
  ControlPosture,
  FindingStatus,
  PairedStig,
  StigPair,
  StigRuleDeviations,
} from "../../types/boundaryCompare";
import { getHighestStigSeverity } from "../../utils/stig";
import type { ControlFindingCounts } from "../../types/controlFindings";
import type { FindingCounts } from "../../types/findings";
import { createApiError } from "./apiValidation";
import {
  CONTROL_STATUS_BY_ID,
  countsForStatus,
  findControlRevision,
  requireBoundaryWithLibrary,
  stigCountingRule,
  type SummaryBoundary,
} from "./boundarySummary";
import { addFindings, initializeCounts, uniqueTransformCounts } from "./findings";
import { compareRules, findDeviations, type RuleResults, type StigRule } from "./ruleCompare";

type Side = "reference" | "target";

type UncountedPair = Record<Side, ComparedStig>;

type AssessedItem = {
  id: number;
  status: string;
  statusOverride: string | null;
  severityOverride: string | null;
  "Assessment.StigId": number;
  "StigDatum.id": number;
  "StigDatum.rule_id": string;
};

type RuleOfStig = {
  rule_id: string;
  vuln_num: string;
  rule_title?: string;
  severity?: string;
  "Stigs.id": number;
};

type RuleInLibrary = { id: number; "Stigs.id": number };

const RULE_ID_CHUNK = 5000;

const byNumber = new Intl.Collator("en", { numeric: true });

export async function compareBoundaries(
  referenceId: number,
  targetId: number,
): Promise<BoundaryComparison> {
  const reference = await findBoundaryToCompare(referenceId);
  const target = await findBoundaryToCompare(targetId);
  assertSamePolicyDocument(reference, target);
  const revision = await findControlRevision(reference);

  const controlPosture = buildControlPosture({
    reference: await findControlItems(reference.id, revision.id),
    target: await findControlItems(target.id, revision.id),
  });
  const { both, ...unpaired } = await matchStigs(
    await findAppliedStigs(reference),
    await findAppliedStigs(target),
  );
  const stigCoverage = {
    ...unpaired,
    both: await countPairFindings(both, { reference, target }),
  };

  const { id, title, version } = reference.PolicyDocument!;
  return {
    reference: describeBoundary(reference),
    target: describeBoundary(target),
    PolicyDocument: { id, title, version },
    controlPosture,
    stigCoverage,
  };
}

export async function findRuleDeviations(
  referenceId: number,
  targetId: number,
  referenceStigId: number,
): Promise<StigRuleDeviations> {
  const { pair, rules } = await compareStigRules(referenceId, targetId, referenceStigId);
  return {
    ...pair,
    groupMatches: rules.compared.filter((rule) => rule.groupMatch).length,
    deviations: findDeviations(rules.compared),
    onlyReference: rules.onlyReference,
    onlyTarget: rules.onlyTarget,
  };
}

export async function compareStigRules(
  referenceId: number,
  targetId: number,
  referenceStigId: number,
) {
  const reference = await findBoundaryToCompare(referenceId);
  const target = await findBoundaryToCompare(targetId);
  assertSamePolicyDocument(reference, target);
  const { both } = await matchStigs(
    await findAppliedStigs(reference),
    await findAppliedStigs(target),
  );
  const pair = both.find((stigs) => stigs.reference.id === referenceStigId);
  if (!pair) {
    throw createApiError({
      statusCode: 404,
      code: "NOT_FOUND",
      message: `STIG ${referenceStigId} of boundary ${referenceId} has no match on boundary ${targetId}.`,
    });
  }

  const results = await findPairResults([pair], { reference, target });
  const rulesOf = await findRulesOfStigs(
    [pair.reference.id, pair.target.id],
    ["rule_title", "severity"],
  );
  const sides = pairSides(pair, rulesOf, results);
  return {
    pair: withFindings(pair, sides.results),
    rules: compareRules(sides.rules, sides.results),
  };
}

async function findBoundaryToCompare(boundaryId: number) {
  const boundary = await Boundary.findByPk(boundaryId, {
    attributes: ["id", "name", "PolicyDocumentId"],
    include: [
      { model: StigLibrary, attributes: ["id", "filename"] },
      { model: PolicyDocument, attributes: ["id", "title", "version"] },
    ],
  });
  return requireBoundaryWithLibrary(boundary, String(boundaryId));
}

function assertSamePolicyDocument(reference: SummaryBoundary, target: SummaryBoundary) {
  if (reference.PolicyDocumentId === target.PolicyDocumentId) return;
  const documentOf = (boundary: SummaryBoundary) =>
    boundary.PolicyDocument?.title ?? "no policy document";
  throw createError({
    statusCode: 422,
    statusMessage:
      `Boundaries on different policy documents cannot be compared: ` +
      `${reference.name} uses ${documentOf(reference)}, ${target.name} uses ${documentOf(target)}.`,
  });
}

function describeBoundary(boundary: SummaryBoundary): ComparedBoundary {
  return {
    id: boundary.id,
    name: boundary.name,
    StigLibraryId: boundary.StigLibrary.id,
    stigLibrary: boundary.StigLibrary.filename,
  };
}

function findControlItems(boundaryId: number, revisionId: number) {
  return ControlRecordItem.findAll({
    attributes: ["id", "ControlId", "ControlEnhancementId", "ComplianceStatusId"],
    include: [
      {
        model: ControlRecord,
        attributes: ["id", "ControlFamilyId"],
        required: true,
        where: { BoundaryId: boundaryId, ControlRevisionId: revisionId },
        include: [{ model: ControlFamily, attributes: ["id", "name"] }],
      },
      {
        model: Control,
        attributes: ["id", "title"],
        include: [{ model: ControlNumber, attributes: ["id", "number"] }],
      },
      { model: ControlEnhancement, attributes: ["id", "enhancementIdentifier", "title"] },
    ],
  });
}

function initializeControlCounts(): ControlFindingCounts {
  return { Compliant: 0, Non_Compliant: 0, Not_Applicable: 0, Not_Reviewed: 0 };
}

type FamilyInProgress = Omit<ControlFamilyPosture, "controls"> & {
  byControl: Map<string, ControlPosture>;
};

function buildControlPosture(items: Record<Side, ControlRecordItem[]>): ControlFamilyPosture[] {
  const families = new Map<number, FamilyInProgress>();

  const familyOf = (item: ControlRecordItem) => {
    const record = item.ControlRecord!;
    const existing = families.get(record.ControlFamilyId);
    if (existing) return existing;
    const added: FamilyInProgress = {
      controlFamilyId: record.ControlFamilyId,
      name: record.ControlFamily?.name ?? "Unknown",
      reference: initializeControlCounts(),
      target: initializeControlCounts(),
      byControl: new Map<string, ControlPosture>(),
    };
    families.set(record.ControlFamilyId, added);
    return added;
  };

  const controlOf = (family: FamilyInProgress, item: ControlRecordItem) => {
    const key = `${item.ControlId}:${item.ControlEnhancementId ?? ""}`;
    const existing = family.byControl.get(key);
    if (existing) return existing;
    const enhancement = item.ControlEnhancement;
    const added: ControlPosture = {
      ControlId: item.ControlId,
      ControlEnhancementId: item.ControlEnhancementId ?? null,
      number: enhancement?.enhancementIdentifier ?? item.Control?.ControlNumber?.number ?? "",
      title: enhancement?.title ?? item.Control?.title ?? "",
      reference: null,
      target: null,
    };
    family.byControl.set(key, added);
    return added;
  };

  for (const side of ["reference", "target"] as const) {
    for (const item of items[side]) {
      const family = familyOf(item);
      const status = CONTROL_STATUS_BY_ID[item.ComplianceStatusId ?? 0] ?? null;
      controlOf(family, item)[side] = status;
      if (status) family[side][status]++;
    }
  }

  return [...families.values()]
    .map(({ byControl, ...family }) => ({
      ...family,
      controls: [...byControl.values()].sort((a, b) => byNumber.compare(a.number, b.number)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function findAppliedStigs(boundary: SummaryBoundary) {
  return Stig.findAll({
    attributes: ["id", "stigid", "title", "version", "stigRelease", "stigDate"],
    include: [
      {
        model: System,
        attributes: ["id"],
        required: true,
        where: { BoundaryId: boundary.id },
        through: { attributes: [] },
      },
      {
        model: StigLibrary,
        attributes: ["id"],
        required: true,
        where: { id: boundary.StigLibrary.id },
        through: { attributes: [] },
      },
    ],
  });
}

function describeStig(stig: Stig): ComparedStig {
  return {
    id: stig.id,
    stigid: stig.stigid,
    title: stig.title,
    version: stig.version,
    release: stig.stigRelease,
    date: stig.stigDate,
  };
}

async function findAliasIdentifiers(stigs: Stig[]) {
  const aliases = await StigAlias.findAll({
    attributes: ["alias", "identifier"],
    where: { alias: [...new Set(stigs.map((stig) => stig.stigid))] },
  });
  const identifiers = new Map<string, string[]>();
  for (const { alias, identifier } of aliases) {
    identifiers.set(alias, [...(identifiers.get(alias) ?? []), identifier]);
  }
  return identifiers;
}

async function matchStigs(referenceStigs: Stig[], targetStigs: Stig[]) {
  const identifiers = await findAliasIdentifiers([...referenceStigs, ...targetStigs]);
  const isAliasOf = (a: Stig, b: Stig) => identifiers.get(a.stigid)?.includes(b.stigid) ?? false;
  const sameBenchmark = (a: Stig, b: Stig) => a.stigid === b.stigid;
  const throughAlias = (a: Stig, b: Stig) => isAliasOf(a, b) || isAliasOf(b, a);

  const unmatchedReference = new Map(referenceStigs.map((stig) => [stig.id, stig]));
  const unmatchedTarget = new Map(targetStigs.map((stig) => [stig.id, stig]));
  const both: UncountedPair[] = [];

  for (const matches of [sameBenchmark, throughAlias]) {
    const onlyMatch = (stig: Stig, others: Map<number, Stig>) => {
      const found = [...others.values()].filter((other) => matches(stig, other));
      return found.length === 1 ? found[0] : undefined;
    };
    const unambiguousPairs = [...unmatchedReference.values()].flatMap((referenceStig) => {
      const targetStig = onlyMatch(referenceStig, unmatchedTarget);
      if (!targetStig || onlyMatch(targetStig, unmatchedReference) !== referenceStig) return [];
      return [{ referenceStig, targetStig }];
    });
    for (const { referenceStig, targetStig } of unambiguousPairs) {
      both.push({ reference: describeStig(referenceStig), target: describeStig(targetStig) });
      unmatchedReference.delete(referenceStig.id);
      unmatchedTarget.delete(targetStig.id);
    }
  }

  const byTitle = (a: ComparedStig, b: ComparedStig) => a.title.localeCompare(b.title);
  return {
    onlyReference: [...unmatchedReference.values()].map(describeStig).sort(byTitle),
    onlyTarget: [...unmatchedTarget.values()].map(describeStig).sort(byTitle),
    both: both.sort((a, b) => byTitle(a.reference, b.reference)),
  };
}

async function countPairFindings(
  pairs: UncountedPair[],
  boundaries: Record<Side, SummaryBoundary>,
): Promise<StigPair[]> {
  const results = await findPairResults(pairs, boundaries);
  const rulesOf = await findRulesOfStigs(
    pairs.flatMap((pair) => [pair.reference.id, pair.target.id]),
  );
  return pairs.map((pair) => {
    const sides = pairSides(pair, rulesOf, results);
    const { compared } = compareRules(sides.rules, sides.results);
    return {
      ...withFindings(pair, sides.results),
      deviations: findDeviations(compared).length,
    };
  });
}

async function findPairResults(
  pairs: UncountedPair[],
  boundaries: Record<Side, SummaryBoundary>,
): Promise<Record<Side, Map<number, RuleResults>>> {
  const resultsOf = (side: Side) =>
    findRuleResults(
      boundaries[side],
      pairs.map((pair) => pair[side].id),
    );
  return { reference: await resultsOf("reference"), target: await resultsOf("target") };
}

function pairSides(
  pair: UncountedPair,
  rulesOf: Map<number, StigRule[]>,
  results: Record<Side, Map<number, RuleResults>>,
) {
  const rulesOn = (side: Side) => rulesOf.get(pair[side].id) ?? [];
  const resultsOn = (side: Side): RuleResults => results[side].get(pair[side].id) ?? new Map();
  return {
    rules: { reference: rulesOn("reference"), target: rulesOn("target") },
    results: { reference: resultsOn("reference"), target: resultsOn("target") },
  };
}

function withFindings(
  pair: UncountedPair,
  results: Record<Side, RuleResults>,
): Record<Side, PairedStig> {
  return {
    reference: { ...pair.reference, findings: countStatuses(results.reference) },
    target: { ...pair.target, findings: countStatuses(results.target) },
  };
}

async function findRulesOfStigs(stigIds: number[], details: ("rule_title" | "severity")[] = []) {
  const rulesOf = new Map<number, StigRule[]>();
  if (stigIds.length === 0) return rulesOf;
  const rows = (await StigData.findAll({
    attributes: ["rule_id", "vuln_num", ...details],
    include: [
      {
        model: Stig,
        attributes: ["id"],
        required: true,
        where: { id: [...new Set(stigIds)] },
        through: { attributes: [] },
      },
    ],
    order: [
      ["vuln_num", "ASC"],
      ["rule_id", "ASC"],
    ],
    raw: true,
  })) as unknown as RuleOfStig[];
  for (const row of rows) {
    const rules = rulesOf.get(row["Stigs.id"]) ?? [];
    rules.push({
      ruleId: row.rule_id,
      groupId: row.vuln_num,
      title: row.rule_title ?? "",
      severity: row.severity ?? "",
    });
    rulesOf.set(row["Stigs.id"], rules);
  }
  return rulesOf;
}

async function findAssessedItems(boundary: SummaryBoundary, stigIds: number[]) {
  const items = await AssessmentItem.findAll({
    attributes: ["id", "status", "statusOverride", "severityOverride"],
    include: [
      {
        model: Assessment,
        attributes: ["StigId"],
        required: true,
        where: { succeededByAssessmentId: { [Op.is]: null } },
        include: [
          { model: System, attributes: [], required: true, where: { BoundaryId: boundary.id } },
        ],
      },
      {
        model: StigData,
        attributes: ["id", "rule_id"],
        required: true,
        include: [
          {
            model: Stig,
            attributes: [],
            required: true,
            where: { id: stigIds },
            through: { attributes: [] },
            include: [
              {
                model: StigLibrary,
                attributes: [],
                required: true,
                where: { id: boundary.StigLibrary.id },
                through: { attributes: [] },
              },
            ],
          },
        ],
      },
    ],
    raw: true,
  });
  return items as unknown as AssessedItem[];
}

async function findStigsOfEachRule(boundary: SummaryBoundary, stigDataIds: number[]) {
  const stigsOf = new Map<number, number[]>();
  for (let start = 0; start < stigDataIds.length; start += RULE_ID_CHUNK) {
    const rows = (await StigData.findAll({
      attributes: ["id"],
      where: { id: stigDataIds.slice(start, start + RULE_ID_CHUNK) },
      include: [
        {
          model: Stig,
          attributes: ["id"],
          required: true,
          through: { attributes: [] },
          include: [
            {
              model: StigLibrary,
              attributes: [],
              required: true,
              where: { id: boundary.StigLibrary.id },
              through: { attributes: [] },
            },
          ],
        },
      ],
      raw: true,
    })) as unknown as RuleInLibrary[];
    for (const row of rows) {
      const stigIds = stigsOf.get(row.id) ?? [];
      stigIds.push(row["Stigs.id"]);
      stigsOf.set(row.id, stigIds);
    }
  }
  return stigsOf;
}

async function findRuleResults(boundary: SummaryBoundary, stigIds: number[]) {
  const byStig = new Map<number, RuleResults>();
  if (stigIds.length === 0) return byStig;
  const items = new Map<number, AssessedItem>();
  for (const item of await findAssessedItems(boundary, stigIds)) items.set(item.id, item);
  const itemsOfRule = new Map<number, AssessedItem[]>();
  for (const item of items.values()) {
    const ruleItems = itemsOfRule.get(item["StigDatum.id"]) ?? [];
    ruleItems.push(item);
    itemsOfRule.set(item["StigDatum.id"], ruleItems);
  }
  const stigsOf = await findStigsOfEachRule(boundary, [...itemsOfRule.keys()]);
  const requested = new Set(stigIds);
  for (const [stigDataId, ruleItems] of itemsOfRule) {
    const status = collapseStatus(ruleItems.map((item) => item.statusOverride || item.status));
    if (!status) continue;
    const statusOverride =
      collapseStatus(ruleItems.flatMap((item) => item.statusOverride || [])) ?? null;
    const severityOverride =
      getHighestStigSeverity(
        ruleItems.flatMap((item) => item.severityOverride || []),
        "",
      ) || null;
    const stigsOfRule = stigsOf.get(stigDataId) ?? [];
    const countingStig = stigCountingRule(stigsOfRule);
    for (const stigId of stigsOfRule) {
      if (!requested.has(stigId)) continue;
      const results: RuleResults = byStig.get(stigId) ?? new Map();
      results.set(ruleItems[0]["StigDatum.rule_id"], {
        status,
        statusOverride,
        severityOverride,
        assessedInStig: ruleItems.some((item) => item["Assessment.StigId"] === stigId),
        countsInStig: stigId === countingStig,
      });
      byStig.set(stigId, results);
    }
  }
  return byStig;
}

function collapseStatus(statuses: string[]) {
  const counts = initializeCounts();
  for (const status of statuses) addFindings(counts, countsForStatus(status));
  const collapsed = uniqueTransformCounts(counts);
  return (Object.keys(collapsed) as FindingStatus[]).find((status) => collapsed[status]);
}

function countStatuses(results: RuleResults): FindingCounts {
  const counts = initializeCounts();
  for (const { status, countsInStig } of results.values()) {
    if (countsInStig) counts[status]++;
  }
  return counts;
}
