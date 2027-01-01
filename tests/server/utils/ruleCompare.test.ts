import { describe, expect, test } from "vitest";
import {
  compareRules,
  findDeviations,
  isDeviation,
  type RuleResults,
  type StigRule,
} from "../../../server/utils/ruleCompare";
import type { FindingStatus, RuleResult } from "../../../types/boundaryCompare";

const rule = (groupId: string, ruleId: string, title = ruleId): StigRule => ({
  groupId,
  ruleId,
  title,
  severity: "medium",
});
const openResults = (rules: StigRule[], countsInStig = true): RuleResults =>
  new Map(
    rules.map(({ ruleId }) => [
      ruleId,
      {
        status: "Open",
        statusOverride: null,
        severityOverride: null,
        assessedInStig: true,
        countsInStig,
      },
    ]),
  );
const compare = (reference: StigRule[], target: StigRule[]) =>
  compareRules(
    { reference, target },
    { reference: openResults(reference), target: openResults(target) },
  );

describe("compareRules matches rules", () => {
  test("by rule id, with no group match on the row", () => {
    const { compared, onlyReference, onlyTarget } = compare(
      [rule("V-1", "SV-1r1")],
      [rule("V-1", "SV-1r1")],
    );
    expect(compared).toMatchObject([{ ruleId: "SV-1r1", groupMatch: null }]);
    expect([onlyReference, onlyTarget]).toEqual([[], []]);
  });

  test("by group id when the rule id changed, naming the rule of the target", () => {
    const { compared } = compare(
      [rule("V-1", "SV-1r1", "No rsh-server")],
      [rule("V-1", "SV-1r2", "No EPEL packages")],
    );
    expect(compared).toMatchObject([
      {
        groupId: "V-1",
        ruleId: "SV-1r1",
        title: "No rsh-server",
        groupMatch: { ruleId: "SV-1r2", title: "No EPEL packages", severity: "medium" },
      },
    ]);
  });

  test("by rule id before group id when one group holds several rules", () => {
    const { compared, onlyReference } = compare(
      [rule("V-1", "SV-1r1"), rule("V-1", "SV-2r1")],
      [rule("V-1", "SV-2r1")],
    );
    expect(compared.map(({ ruleId }) => ruleId)).toEqual(["SV-2r1"]);
    expect(onlyReference.map(({ ruleId }) => ruleId)).toEqual(["SV-1r1"]);
  });

  test("and lists them in group id order however they matched", () => {
    const { compared } = compare(
      [rule("V-9", "SV-9r1"), rule("V-10", "SV-10r1"), rule("V-11", "SV-11r1")],
      [rule("V-11", "SV-11r1"), rule("V-10", "SV-10r2"), rule("V-9", "SV-9r1")],
    );
    expect(compared.map(({ groupId }) => groupId)).toEqual(["V-9", "V-10", "V-11"]);
  });

  test("leaves a group unmatched when a side has several changed rules in it", () => {
    const { compared, onlyReference, onlyTarget } = compare(
      [rule("V-1", "SV-1r1"), rule("V-1", "SV-2r1")],
      [rule("V-1", "SV-3r1")],
    );
    expect(compared).toEqual([]);
    expect(onlyReference).toHaveLength(2);
    expect(onlyTarget).toHaveLength(1);
  });

  test("leaves rules without a group id unmatched", () => {
    expect(compare([rule("", "SV-1r1")], [rule("", "SV-1r2")]).compared).toEqual([]);
  });
});

describe("compareRules with a rule another STIG counts", () => {
  const shared = [rule("V-1", "SV-1r1")];

  test("leaves it out when neither side counts it here, matched or not", () => {
    const results = { reference: openResults(shared, false), target: openResults(shared, false) };
    expect(compareRules({ reference: shared, target: shared }, results).compared).toEqual([]);
    expect(compareRules({ reference: shared, target: [] }, results).onlyReference).toEqual([]);
    expect(compareRules({ reference: [], target: shared }, results).onlyTarget).toEqual([]);
  });

  test("leaves it out when only the target counts it here", () => {
    const results = { reference: openResults(shared, false), target: openResults(shared) };
    expect(compareRules({ reference: shared, target: shared }, results).compared).toEqual([]);
  });

  test("follows the target when the reference has no result", () => {
    const rules = { reference: shared, target: shared };
    const compared = (countsInStig: boolean) =>
      compareRules(rules, { reference: new Map(), target: openResults(shared, countsInStig) })
        .compared;
    expect(compared(true)).toMatchObject([{ reference: null, target: { status: "Open" } }]);
    expect(compared(false)).toEqual([]);
  });

  test("keeps both results when the reference counts it here", () => {
    const results = { reference: openResults(shared), target: openResults(shared, false) };
    expect(compareRules({ reference: shared, target: shared }, results).compared).toMatchObject([
      { reference: { status: "Open" }, target: { status: "Open" } },
    ]);
  });
});

describe("a rule without a result on one side", () => {
  const rules = [rule("V-1", "SV-1r1")];
  const results = { reference: openResults(rules), target: new Map() };

  test("is not a deviation", () => {
    const { compared } = compareRules({ reference: rules, target: rules }, results);
    expect(compared).toMatchObject([{ reference: { status: "Open" }, target: null }]);
    expect(findDeviations(compared)).toEqual([]);
  });

  test("is not listed when only the release without the result has it", () => {
    expect(compareRules({ reference: [], target: rules }, results).onlyTarget).toEqual([]);
  });
});

describe("isDeviation", () => {
  const result = (fields: Partial<RuleResult> = {}): RuleResult => ({
    status: "Open",
    statusOverride: null,
    severityOverride: null,
    assessedInStig: true,
    ...fields,
  });
  const severity = (severityOverride: string) => result({ severityOverride });
  const status = (statusOverride: FindingStatus) => result({ statusOverride });

  test.each([
    ["equal results", result(), result(), false],
    ["another status", result(), result({ status: "NotAFinding" }), true],
    ["a status override on one side", status("Open"), result(), true],
    ["a severity override on one side", severity("high"), result(), true],
    ["the same severity override", severity("low"), severity("low"), false],
    ["another severity override", severity("low"), severity("high"), true],
    ["the same status override", status("Open"), status("Open"), false],
    ["another status override", status("NotAFinding"), status("Not_Applicable"), true],
    [
      "only the STIG the rule was assessed under",
      result(),
      result({ assessedInStig: false }),
      false,
    ],
    ["another kind of override on each side", status("Open"), severity("high"), true],
  ])("%s", (_, reference, target, expected) => {
    expect(isDeviation({ reference, target })).toBe(expected);
    expect(isDeviation({ reference: target, target: reference })).toBe(expected);
  });
});
