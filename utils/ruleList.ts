import type { ComparedRule } from "~/types/boundaryCompare";

export const RULE_LIST_CAP = 25;

const SEVERITY_ORDER = ["high", "medium", "low"];

const byNumber = new Intl.Collator("en", { numeric: true });

function deviationRank({ reference, target }: ComparedRule) {
  if (reference.status === target.status) return 2;
  return target.status === "Open" ? 0 : 1;
}

function severityRank({ severity }: ComparedRule) {
  const rank = SEVERITY_ORDER.indexOf(severity);
  return rank === -1 ? SEVERITY_ORDER.length : rank;
}

export function worstFirst(rules: ComparedRule[]) {
  return [...rules].sort(
    (a, b) =>
      deviationRank(a) - deviationRank(b) ||
      severityRank(a) - severityRank(b) ||
      byNumber.compare(a.groupId, b.groupId) ||
      byNumber.compare(a.ruleId, b.ruleId),
  );
}

export function capRules<T>(rules: T[], showAll: boolean) {
  const overCap = rules.length > RULE_LIST_CAP;
  const visible = overCap && !showAll ? rules.slice(0, RULE_LIST_CAP) : rules;
  return {
    visible,
    overCap,
    summary: `Showing ${visible.length} of ${rules.length}`,
    action: showAll ? "Show fewer" : `Show all ${rules.length}`,
  };
}
