import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DateTime } from "luxon";

const {
  findByPk,
  hasStig,
  addStig,
  assessmentFindOne,
  stigDataFindAll,
  assessmentItemFindOne,
  findStigByStigId,
  setDataValue,
  saveAssessmentItem,
} = vi.hoisted(() => ({
  findByPk: vi.fn(),
  hasStig: vi.fn(),
  addStig: vi.fn(),
  assessmentFindOne: vi.fn(),
  stigDataFindAll: vi.fn(),
  assessmentItemFindOne: vi.fn(),
  findStigByStigId: vi.fn(),
  setDataValue: vi.fn(),
  saveAssessmentItem: vi.fn(),
}));

vi.mock("~/db/models", () => ({
  Assessment: { findOne: assessmentFindOne },
  AssessmentItem: { findOne: assessmentItemFindOne },
  Boundary: {},
  Stig: {},
  StigData: { findAll: stigDataFindAll },
  System: { findByPk },
}));
vi.mock("~/server/utils/stigLibrary", () => ({ findStigByStigId }));

const { asResultArray, importXccdf } = await import("~/server/utils/xccdf");

const system = {
  dataValues: { Boundary: { id: 3, StigLibraryId: 5 } },
  hasStig,
  addStig,
};
const assessment = { dataValues: { id: 13 } };
const check = { dataValues: { id: 17, rule_id: "SV-1_rule" } };
const assessmentItem = { setDataValue, save: saveAssessmentItem };

const benchmark = (contents: string) =>
  `<Benchmark id="xccdf_mil.disa.stig_benchmark_Test_STIG">${contents}</Benchmark>`;

beforeEach(() => {
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
  vi.stubGlobal("logger", { error: vi.fn() });
  findByPk.mockResolvedValue(system);
  hasStig.mockResolvedValue(true);
  addStig.mockResolvedValue(undefined);
  assessmentFindOne.mockResolvedValue(assessment);
  stigDataFindAll.mockResolvedValue([check]);
  assessmentItemFindOne.mockResolvedValue(assessmentItem);
  findStigByStigId.mockResolvedValue({ dataValues: { id: 11 } });
  saveAssessmentItem.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("wraps a single rule-result object in an array", () => {
  const single = ruleResult("xccdf_mil.disa.stig_rule_SV-1_rule");
  expect(asResultArray(single)).toEqual([single]);
});

test("leaves multiple rule-results untouched", () => {
  const many = [
    ruleResult("xccdf_mil.disa.stig_rule_SV-1_rule"),
    ruleResult("xccdf_mil.disa.stig_rule_SV-2_rule"),
  ];
  expect(asResultArray(many)).toBe(many);
});

test("returns an empty array when the file has no rule-results", () => {
  expect(asResultArray(undefined)).toEqual([]);
});

test("imports one rule-result and sets lastUpdate before saving", async () => {
  const now = new Date("2026-12-14T12:00:00.000Z");
  vi.useFakeTimers();
  vi.setSystemTime(now);

  const xml = benchmark(
    '<TestResult><rule-result idref="xccdf_mil.disa.stig_rule_SV-1_rule">' +
      "<result>pass</result></rule-result></TestResult>",
  );

  await expect(importXccdf(xml, 7)).resolves.toBeUndefined();

  expect(setDataValue).toHaveBeenCalledWith("status", "NotAFinding");
  expect(setDataValue).toHaveBeenCalledWith("lastUpdate", DateTime.fromJSDate(now).toISO());
  expect(saveAssessmentItem).toHaveBeenCalledTimes(1);

  const lastUpdateCall = setDataValue.mock.calls.findIndex(([field]) => field === "lastUpdate");
  expect(setDataValue.mock.invocationCallOrder[lastUpdateCall]).toBeLessThan(
    saveAssessmentItem.mock.invocationCallOrder[0],
  );
});

test("rejects a missing TestResult before reading or writing import data", async () => {
  await expect(importXccdf(benchmark(""), 7)).rejects.toMatchObject({
    statusCode: 400,
    statusMessage: "XCCDF results must contain a TestResult element.",
  });

  expect(findByPk).not.toHaveBeenCalled();
  expect(addStig).not.toHaveBeenCalled();
  expect(assessmentFindOne).not.toHaveBeenCalled();
  expect(saveAssessmentItem).not.toHaveBeenCalled();
});

test("allows a TestResult with no rule-results", async () => {
  const xml = benchmark('<TestResult><target id="target" /></TestResult>');

  await expect(importXccdf(xml, 7)).resolves.toBeUndefined();

  expect(assessmentFindOne).toHaveBeenCalledTimes(1);
  expect(saveAssessmentItem).not.toHaveBeenCalled();
});

function ruleResult(idref: string) {
  return {
    $: { idref, role: "", severity: "", time: "", version: "", weight: "" },
    result: "pass",
  };
}
