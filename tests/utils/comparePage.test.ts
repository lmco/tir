import { describe, expect, test } from "vitest";
import {
  compareProblem,
  compareQuery,
  countDifferences,
  deviationCount,
  differingStatuses,
  familyRows,
  hasAssessedRules,
  hasRetitledMatch,
  isComparable,
  isSameBoundary,
  overrideLabels,
  readCompareQuery,
  ruleInBoundaryView,
  selectLinkedRule,
  severityLabel,
  statusLabel,
  stigPairRows,
  stigVersion,
  swapSides,
} from "../../utils/comparePage";
import type {
  ComparedRule,
  ControlFamilyPosture,
  ControlPosture,
  PairedStig,
  StigPair,
} from "../../types/boundaryCompare";
import type { ControlStatus } from "../../types/controlFindings";

const counts = { Compliant: 0, Non_Compliant: 0, Not_Applicable: 0, Not_Reviewed: 0 };

const control = (
  number: string,
  reference: ControlStatus | null,
  target: ControlStatus | null,
): ControlPosture => ({
  ControlId: 1,
  ControlEnhancementId: null,
  number,
  title: `Title of ${number}`,
  reference,
  target,
});

const family = (name: string, controls: ControlPosture[]): ControlFamilyPosture => ({
  controlFamilyId: 1,
  name,
  reference: counts,
  target: counts,
  controls,
});

const families = [
  family("ACCESS CONTROL", [
    control("AC-1", "Compliant", "Compliant"),
    control("AC-2", "Compliant", "Non_Compliant"),
  ]),
  family("AUDIT AND ACCOUNTABILITY", [control("AU-1", "Not_Reviewed", "Not_Reviewed")]),
  family("PLANNING", [control("PL-1", null, "Not_Applicable")]),
];

describe("the compare URL", () => {
  test("reads both ids and the differences filter", () => {
    expect(readCompareQuery({ reference: "4", target: "17", differences: "1" })).toEqual({
      reference: 4,
      target: 17,
      differencesOnly: true,
    });
  });

  test.each([
    ["missing", undefined],
    ["empty", ""],
    ["zero", "0"],
    ["negative", "-3"],
    ["not a number", "abc"],
    ["a decimal", "1.5"],
    ["a leading zero", "07"],
    ["beyond a safe integer", "9007199254740993"],
  ])("treats a %s id as not picked", (_label, value) => {
    expect(readCompareQuery({ reference: value, target: value })).toEqual({
      reference: null,
      target: null,
      differencesOnly: false,
    });
  });

  test("takes the first value of a repeated parameter", () => {
    expect(readCompareQuery({ reference: ["2", "3"], target: [null, "5"] })).toMatchObject({
      reference: 2,
      target: null,
    });
  });

  test("writes only what is picked, and reads back the same selection", () => {
    const selection = { reference: 4, target: null, differencesOnly: false };

    expect(compareQuery(selection)).toEqual({ reference: "4" });
    expect(readCompareQuery(compareQuery(selection))).toEqual(selection);
    expect(compareQuery({ reference: 4, target: 9, differencesOnly: true })).toEqual({
      reference: "4",
      target: "9",
      differences: "1",
    });
  });

  test("swapping exchanges the sides and keeps the filter", () => {
    expect(swapSides({ reference: 4, target: null, differencesOnly: true })).toEqual({
      reference: null,
      target: 4,
      differencesOnly: true,
    });
  });
});

test.each([
  [4, 4, true],
  [4, 5, false],
  [null, null, false],
  [4, null, false],
])("reference %s and target %s are the same boundary: %s", (reference, target, same) => {
  expect(isSameBoundary({ reference, target, differencesOnly: false })).toBe(same);
});

test.each([
  [4, 5, true],
  [4, 4, false],
  [4, null, false],
  [null, 5, false],
  [null, null, false],
])("reference %s and target %s can be compared: %s", (reference, target, comparable) => {
  expect(isComparable({ reference, target, differencesOnly: false })).toBe(comparable);
});

describe("the control posture rows", () => {
  test("keep every family and control and count the differences in each", () => {
    const rows = familyRows(families, false);

    expect(rows.map((row) => [row.name, row.controls.length, row.differences])).toEqual([
      ["ACCESS CONTROL", 2, 1],
      ["AUDIT AND ACCOUNTABILITY", 1, 0],
      ["PLANNING", 1, 1],
    ]);
  });

  test("differences only hides same-status controls and families left empty", () => {
    const rows = familyRows(families, true);

    expect(rows.map((row) => row.name)).toEqual(["ACCESS CONTROL", "PLANNING"]);
    expect(rows.flatMap((row) => row.controls.map((item) => item.number))).toEqual([
      "AC-2",
      "PL-1",
    ]);
  });

  test("a control with a record on one side only is a difference", () => {
    expect(countDifferences(families)).toBe(2);
    expect(countDifferences([])).toBe(0);
  });
});

const pairedStig = (
  title: string,
  version: string,
  findings: Partial<PairedStig["findings"]> = {},
): PairedStig => ({
  id: 1,
  stigid: title,
  title,
  version,
  release: 1,
  date: "01 Dec 2026",
  findings: { Open: 0, NotAFinding: 0, Not_Reviewed: 0, Not_Applicable: 0, ...findings },
});

const pair = (reference: PairedStig, target: PairedStig, deviations = 0): StigPair => ({
  reference,
  target,
  deviations,
});

const pairs = [
  pair(pairedStig("Apache", "2", { Open: 2 }), pairedStig("Apache", "2", { Open: 2 })),
  pair(
    pairedStig("RHEL", "1", { Open: 3, NotAFinding: 5 }),
    pairedStig("RHEL", "2", { Open: 1, NotAFinding: 5, Not_Applicable: 1 }),
  ),
  pair(pairedStig("Firefox", "6"), pairedStig("Firefox", "6", { Not_Reviewed: 4 })),
  pair(pairedStig("Chrome", "2", { Open: 1 }), pairedStig("Chrome", "3", { Open: 1 })),
];

describe("the STIGs on both sides", () => {
  test("name each status whose count differs", () => {
    expect(pairs.map(differingStatuses)).toEqual([
      [],
      ["Open", "Not_Applicable"],
      ["Not_Reviewed"],
      [],
    ]);
  });

  test("keep every pair and flag the ones on different versions", () => {
    const rows = stigPairRows(pairs, false);

    expect(rows.map((row) => [row.reference.title, row.versionsDiffer])).toEqual([
      ["Apache", false],
      ["RHEL", true],
      ["Firefox", false],
      ["Chrome", true],
    ]);
  });

  test("differences only hides pairs with the same release and counts", () => {
    expect(stigPairRows(pairs, true).map((row) => row.reference.title)).toEqual([
      "RHEL",
      "Firefox",
      "Chrome",
    ]);
  });

  test("differences only keeps a pair with equal counts and a rule deviation", () => {
    const equalCounts = pair(pairedStig("Nginx", "1"), pairedStig("Nginx", "1"), 2);
    expect(stigPairRows([equalCounts], true)).toHaveLength(1);
  });

  test("a side with every count at zero has no assessed rules", () => {
    expect(hasAssessedRules(pairs[2].reference)).toBe(false);
    expect(hasAssessedRules(pairs[2].target)).toBe(true);
  });

  test("write the version and release as V and R", () => {
    expect(stigVersion(pairs[1].target)).toBe("V2R1");
  });
});

describe("a rule in the deviation list", () => {
  const result = {
    status: "Open" as const,
    statusOverride: null,
    severityOverride: null,
    assessedInStig: true,
  };
  const rule: ComparedRule = {
    groupId: "V-1",
    ruleId: "SV-1r1_rule",
    title: "No rsh-server",
    severity: "high",
    groupMatch: null,
    reference: result,
    target: result,
  };

  test("counts one deviation and several", () => {
    expect([0, 1, 2].map(deviationCount)).toEqual([
      "0 rule deviations",
      "1 rule deviation",
      "2 rule deviations",
    ]);
  });

  test("names each override of a side with its value", () => {
    expect(overrideLabels(result)).toEqual([]);
    expect(
      overrideLabels({ ...result, statusOverride: "NotAFinding", severityOverride: "low" }),
    ).toEqual(["Status override: Not a Finding", "Severity override: CAT III"]);
  });

  test("names the severity of a rule as its category", () => {
    expect(["high", "medium", "low", "unknown", ""].map(severityLabel)).toEqual([
      "CAT I",
      "CAT II",
      "CAT III",
      "Unknown severity",
      "Unknown severity",
    ]);
  });

  test("is retitled only when a group id match has another title", () => {
    const matchedTo = (title: string) => ({
      ...rule,
      groupMatch: { ruleId: "SV-1r2_rule", title, severity: "high" },
    });
    expect(hasRetitledMatch(rule)).toBe(false);
    expect(hasRetitledMatch(matchedTo("No rsh-server "))).toBe(false);
    expect(hasRetitledMatch(matchedTo("No EPEL packages"))).toBe(true);
  });

  test("links to the rule in the boundary view", () => {
    expect(ruleInBoundaryView(4, 9, "SV-1r1_rule")).toEqual({
      path: "/company-boundary/4/BoundaryView/9",
      query: { rule: "SV-1r1_rule" },
    });
  });

  test("selects the linked rule, and falls back to the first rule when it is not listed", () => {
    const rules = [{ rule_id: "SV-1r1_rule" }, { rule_id: "SV-2r1_rule" }];
    expect(selectLinkedRule(rules, "SV-2r1_rule")).toEqual({ index: 1, found: true });
    expect(selectLinkedRule(rules, "SV-1r1_rule")).toEqual({ index: 0, found: true });
    expect(selectLinkedRule(rules, "SV-1r2_rule")).toEqual({ index: 0, found: false });
    expect(selectLinkedRule([], "SV-1r1_rule")).toEqual({ index: 0, found: false });
  });
});

test.each([
  ["Compliant", "Compliant"],
  ["Non_Compliant", "Non-Compliant"],
  ["Not_Applicable", "Not Applicable"],
  ["Not_Reviewed", "Not Reviewed"],
  ["Open", "Open"],
  ["NotAFinding", "Not a Finding"],
  [null, "No record"],
] as const)("labels the status %s as %s", (status, label) => {
  expect(statusLabel(status)).toBe(label);
});

test.each([
  [401, "access"],
  [403, "access"],
  [404, "access"],
  [400, "refused"],
  [422, "refused"],
  [500, "unavailable"],
  [undefined, "unavailable"],
] as const)("an answer of %s is a %s problem", (statusCode, problem) => {
  expect(compareProblem(statusCode)).toBe(problem);
});
