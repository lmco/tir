import { describe, expect, test } from "vitest";
import type { ComparedRule, FindingStatus } from "../../types/boundaryCompare";
import { capRules, worstFirst } from "../../utils/ruleList";

const deviation = (
  groupId: string,
  reference: FindingStatus,
  target: FindingStatus,
  severity = "medium",
): ComparedRule => ({
  groupId,
  ruleId: `S${groupId}r1_rule`,
  title: groupId,
  severity,
  groupMatch: null,
  reference: {
    status: reference,
    statusOverride: null,
    severityOverride: null,
    assessedInStig: true,
  },
  target: {
    status: target,
    statusOverride: null,
    severityOverride: "low",
    assessedInStig: true,
  },
});

const groupIds = (rules: ComparedRule[]) => rules.map(({ groupId }) => groupId);

describe("the order of the deviations", () => {
  test("puts newly open rules first and override-only differences last", () => {
    const rules = [
      deviation("V-1", "Open", "Open", "high"),
      deviation("V-2", "Open", "NotAFinding", "high"),
      deviation("V-3", "NotAFinding", "Not_Reviewed", "high"),
      deviation("V-4", "Not_Reviewed", "Open", "low"),
      deviation("V-5", "NotAFinding", "Open", "low"),
    ];
    expect(groupIds(worstFirst(rules))).toEqual(["V-4", "V-5", "V-2", "V-3", "V-1"]);
  });

  test("puts CAT I first and an unknown severity last within each kind of difference", () => {
    const rules = ["unknown", "low", "", "high", "medium"].flatMap((severity, index) => [
      deviation(`V-${index}`, "Open", "Open", severity),
      deviation(`V-1${index}`, "NotAFinding", "Open", severity),
    ]);
    expect(groupIds(worstFirst(rules))).toEqual([
      ...["V-13", "V-14", "V-11", "V-10", "V-12"],
      ...["V-3", "V-4", "V-1", "V-0", "V-2"],
    ]);
  });

  test("orders equal rules by the number in the group id and keeps the input as it was", () => {
    const rules = ["V-100", "V-20", "V-3"].map((id) => deviation(id, "NotAFinding", "Open"));
    expect(groupIds(worstFirst(rules))).toEqual(["V-3", "V-20", "V-100"]);
    expect(groupIds(rules)).toEqual(["V-100", "V-20", "V-3"]);
  });
});

describe("the cap of a rule list", () => {
  const list = (length: number) => Array.from({ length }, (_, index) => index);

  test.each([0, 1, 25])("shows all of %i rules without a button", (length) => {
    expect(capRules(list(length), false)).toMatchObject({ visible: list(length), overCap: false });
  });

  test.each([26, 307])("shows the first 25 of %i rules", (length) => {
    expect(capRules(list(length), false)).toEqual({
      visible: list(25),
      overCap: true,
      summary: `Showing 25 of ${length}`,
      action: `Show all ${length}`,
    });
  });

  test.each([26, 307])("shows all %i rules when expanded", (length) => {
    expect(capRules(list(length), true)).toEqual({
      visible: list(length),
      overCap: true,
      summary: `Showing ${length} of ${length}`,
      action: "Show fewer",
    });
  });
});
