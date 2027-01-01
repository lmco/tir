import type { ComparedRule, RuleResult, UnmatchedRule } from "../../types/boundaryCompare";

export type StigRule = { ruleId: string; groupId: string; title: string; severity: string };

export type CountedResult = RuleResult & { countsInStig: boolean };

export type RuleResults = Map<string, CountedResult>;

type Sided<T> = { reference: T; target: T };

type RulePair = Sided<StigRule>;

type PairedRule = Omit<ComparedRule, "reference" | "target"> & Sided<RuleResult | null>;

const byNumber = new Intl.Collator("en", { numeric: true });

export function compareRules(rules: Sided<StigRule[]>, results: Sided<RuleResults>) {
  const pairs = pairRules(rules);
  const pairedReference = new Set(pairs.map((pair) => pair.reference));
  const pairedTarget = new Set(pairs.map((pair) => pair.target));
  return {
    compared: pairs.flatMap((pair) => compareRulePair(pair, results)),
    onlyReference: rules.reference
      .filter((rule) => !pairedReference.has(rule))
      .flatMap((rule) => unmatchedRule(rule, results.reference)),
    onlyTarget: rules.target
      .filter((rule) => !pairedTarget.has(rule))
      .flatMap((rule) => unmatchedRule(rule, results.target)),
  };
}

export function findDeviations(compared: PairedRule[]): ComparedRule[] {
  return compared.filter(hasBothResults).filter(isDeviation);
}

function hasBothResults(rule: PairedRule): rule is ComparedRule {
  return rule.reference !== null && rule.target !== null;
}

export function isDeviation({ reference, target }: Sided<RuleResult>) {
  return (
    reference.status !== target.status ||
    reference.statusOverride !== target.statusOverride ||
    reference.severityOverride !== target.severityOverride
  );
}

function pairRules(rules: Sided<StigRule[]>): RulePair[] {
  const targetByRuleId = new Map(rules.target.map((rule) => [rule.ruleId, rule]));
  const byRuleId = rules.reference.flatMap((reference): RulePair[] => {
    const target = targetByRuleId.get(reference.ruleId);
    return target ? [{ reference, target }] : [];
  });
  const pairedRuleIds = new Set(byRuleId.map((pair) => pair.reference.ruleId));
  const unpaired = (side: StigRule[]) => side.filter((rule) => !pairedRuleIds.has(rule.ruleId));
  const byGroupId = pairByGroupId(unpaired(rules.reference), unpaired(rules.target));
  return [...byRuleId, ...byGroupId].sort((a, b) =>
    byNumber.compare(a.reference.groupId, b.reference.groupId),
  );
}

function pairByGroupId(reference: StigRule[], target: StigRule[]): RulePair[] {
  const targetByGroup = onlyRuleOfEachGroup(target);
  return [...onlyRuleOfEachGroup(reference)].flatMap(([groupId, rule]): RulePair[] => {
    const match = targetByGroup.get(groupId);
    return match ? [{ reference: rule, target: match }] : [];
  });
}

function onlyRuleOfEachGroup(rules: StigRule[]) {
  const groups = new Map<string, StigRule[]>();
  for (const rule of rules) {
    if (rule.groupId) groups.set(rule.groupId, [...(groups.get(rule.groupId) ?? []), rule]);
  }
  return new Map(
    [...groups].flatMap(([groupId, grouped]): [string, StigRule][] =>
      grouped.length === 1 ? [[groupId, grouped[0]]] : [],
    ),
  );
}

function compareRulePair(pair: RulePair, results: Sided<RuleResults>): PairedRule[] {
  const reference = results.reference.get(pair.reference.ruleId);
  const target = results.target.get(pair.target.ruleId);
  if (!reference?.countsInStig && !target?.countsInStig) return [];
  const { ruleId, title, severity } = pair.target;
  return [
    {
      ...pair.reference,
      groupMatch: ruleId === pair.reference.ruleId ? null : { ruleId, title, severity },
      reference: reference ? ruleResult(reference) : null,
      target: target ? ruleResult(target) : null,
    },
  ];
}

function unmatchedRule(rule: StigRule, results: RuleResults): UnmatchedRule[] {
  const result = results.get(rule.ruleId);
  if (!result?.countsInStig) return [];
  return [{ ...rule, result: ruleResult(result) }];
}

function ruleResult({
  status,
  statusOverride,
  severityOverride,
  assessedInStig,
}: CountedResult): RuleResult {
  return { status, statusOverride, severityOverride, assessedInStig };
}
