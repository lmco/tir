import type {
  ComparedRule,
  ComparedStig,
  ControlFamilyPosture,
  ControlPosture,
  FindingStatus,
  PairedStig,
  RuleResult,
  StigPair,
} from "~/types/boundaryCompare";
import type { ControlStatus } from "~/types/controlFindings";
import { stigSeverityToCat } from "~/utils/stig";

export type CompareSelection = {
  reference: number | null;
  target: number | null;
  differencesOnly: boolean;
};

export type FamilyRow = ControlFamilyPosture & { differences: number };

type QueryValue = string | null | undefined | (string | null)[];

const POSITIVE_ID = /^[1-9]\d*$/;

function firstOf(value: QueryValue) {
  return Array.isArray(value) ? value[0] : value;
}

function readId(value: QueryValue) {
  const text = firstOf(value);
  if (!text || !POSITIVE_ID.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) ? id : null;
}

export function readCompareQuery(query: Record<string, QueryValue>): CompareSelection {
  return {
    reference: readId(query.reference),
    target: readId(query.target),
    differencesOnly: firstOf(query.differences) === "1",
  };
}

export function compareQuery(selection: CompareSelection): Record<string, string> {
  const query: Record<string, string> = {};
  if (selection.reference) query.reference = String(selection.reference);
  if (selection.target) query.target = String(selection.target);
  if (selection.differencesOnly) query.differences = "1";
  return query;
}

export function isSameBoundary({ reference, target }: CompareSelection) {
  return reference !== null && reference === target;
}

export function isComparable({ reference, target }: CompareSelection) {
  return reference !== null && target !== null && reference !== target;
}

export function swapSides(selection: CompareSelection): CompareSelection {
  return { ...selection, reference: selection.target, target: selection.reference };
}

export function isDifference(control: ControlPosture) {
  return control.reference !== control.target;
}

export function familyRows(families: ControlFamilyPosture[], differencesOnly: boolean) {
  return families.flatMap((family): FamilyRow[] => {
    const differing = family.controls.filter(isDifference);
    if (differencesOnly && differing.length === 0) return [];
    return [
      {
        ...family,
        controls: differencesOnly ? differing : family.controls,
        differences: differing.length,
      },
    ];
  });
}

export function countDifferences(families: ControlFamilyPosture[]) {
  return families.reduce((sum, family) => sum + family.controls.filter(isDifference).length, 0);
}

export const FINDING_STATUSES: FindingStatus[] = [
  "Open",
  "NotAFinding",
  "Not_Reviewed",
  "Not_Applicable",
];

export type StigPairRow = StigPair & {
  differingStatuses: FindingStatus[];
  versionsDiffer: boolean;
};

export function stigVersion(stig: ComparedStig) {
  return `V${stig.version}R${stig.release}`;
}

export function differingStatuses(pair: Pick<StigPair, "reference" | "target">) {
  return FINDING_STATUSES.filter(
    (status) => pair.reference.findings[status] !== pair.target.findings[status],
  );
}

export function stigPairRows(pairs: StigPair[], differencesOnly: boolean) {
  return pairs.flatMap((pair): StigPairRow[] => {
    const differing = differingStatuses(pair);
    const versionsDiffer = stigVersion(pair.reference) !== stigVersion(pair.target);
    const differs = differing.length > 0 || versionsDiffer || pair.deviations > 0;
    if (differencesOnly && !differs) return [];
    return [{ ...pair, differingStatuses: differing, versionsDiffer }];
  });
}

export function hasAssessedRules(stig: PairedStig) {
  return FINDING_STATUSES.some((status) => stig.findings[status] > 0);
}

export function deviationCount(count: number) {
  return `${count} rule ${count === 1 ? "deviation" : "deviations"}`;
}

export function severityLabel(severity: string) {
  return stigSeverityToCat(severity) || "Unknown severity";
}

export function overrideLabels({ statusOverride, severityOverride }: RuleResult) {
  return [
    ...(statusOverride ? [`Status override: ${statusLabel(statusOverride)}`] : []),
    ...(severityOverride ? [`Severity override: ${severityLabel(severityOverride)}`] : []),
  ];
}

export function hasRetitledMatch({ title, groupMatch }: ComparedRule) {
  return groupMatch !== null && groupMatch.title.trim() !== title.trim();
}

export function ruleInBoundaryView(boundaryId: number, stigId: number, ruleId: string) {
  return {
    path: `/company-boundary/${boundaryId}/BoundaryView/${stigId}`,
    query: { rule: ruleId },
  };
}

export const LINKED_RULE_NOT_FOUND =
  "The linked rule was not found in this STIG for this boundary, so the first rule is shown.";

export function selectLinkedRule(rules: { rule_id: string }[], ruleId: unknown) {
  const index = rules.findIndex((rule) => rule.rule_id === ruleId);
  return { index: Math.max(index, 0), found: index !== -1 };
}

const STATUS_LABELS: Record<ControlStatus | FindingStatus, string> = {
  Compliant: "Compliant",
  Non_Compliant: "Non-Compliant",
  Not_Applicable: "Not Applicable",
  Not_Reviewed: "Not Reviewed",
  Open: "Open",
  NotAFinding: "Not a Finding",
};

export function statusLabel(status: ControlStatus | FindingStatus | null) {
  return status ? STATUS_LABELS[status] : "No record";
}

export type CompareProblem = "access" | "refused" | "unavailable";

export function compareProblem(statusCode: number | undefined): CompareProblem {
  if (statusCode === 401 || statusCode === 403 || statusCode === 404) return "access";
  if (statusCode === 400 || statusCode === 422) return "refused";
  return "unavailable";
}
