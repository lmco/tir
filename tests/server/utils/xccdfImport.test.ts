import { beforeEach, expect, test, vi } from "vitest";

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
vi.mock("~/server/utils/assessments", () => ({ findOrCreateAssessment: vi.fn() }));
vi.mock("~/server/utils/evaluations", () => ({ createEvaluation: vi.fn() }));

const { importXccdf } = await import("~/server/utils/xccdf");

const system = {
  dataValues: { Boundary: { id: 2, StigLibraryId: 2 } },
  hasStig,
  addStig,
};

const resultsXml = (
  ruleId: string,
  result: string,
  idPrefix = "xccdf_mil.disa.stig_rule_",
) => `<?xml version="1.0" encoding="UTF-8"?>
<Benchmark xmlns="http://checklists.nist.gov/xccdf/1.2" id="xccdf_mil.disa.stig_benchmark_RHEL_9_STIG">
  <TestResult id="xccdf_mil.disa.stig_testresult_scan">
    <rule-result idref="${idPrefix}${ruleId}">
      <result>${result}</result>
    </rule-result>
    <rule-result idref="xccdf_mil.disa.stig_rule_SV-999999r1_rule">
      <result>pass</result>
    </rule-result>
  </TestResult>
</Benchmark>`;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
  vi.stubGlobal("logger", { error: vi.fn(), info: vi.fn() });
  findByPk.mockResolvedValue(system);
  hasStig.mockResolvedValue(true);
  assessmentFindOne.mockResolvedValue({ dataValues: { id: 3 } });
  findStigByStigId.mockResolvedValue({ dataValues: { id: 5 } });
  stigDataFindAll.mockResolvedValue([
    { dataValues: { id: 17, rule_id: "SV-257777r1268251_rule" } },
  ]);
  assessmentItemFindOne.mockResolvedValue({ setDataValue, save: saveAssessmentItem });
  saveAssessmentItem.mockResolvedValue(undefined);
});

test("imports a failing result when the scan rule revision differs from the library", async () => {
  await importXccdf(resultsXml("SV-257777r1155676_rule", "fail"), 2);

  expect(setDataValue).toHaveBeenCalledWith("status", "Open");
  expect(saveAssessmentItem).toHaveBeenCalledTimes(1);
});

test("imports a passing result when the scan rule id matches the library exactly", async () => {
  await importXccdf(resultsXml("SV-257777r1268251_rule", "pass"), 2);

  expect(setDataValue).toHaveBeenCalledWith("status", "NotAFinding");
  expect(saveAssessmentItem).toHaveBeenCalledTimes(1);
});

test("leaves the assessment item unchanged when the scan rule belongs to a different SV", async () => {
  await importXccdf(resultsXml("SV-257778r1155676_rule", "fail"), 2);

  expect(setDataValue).not.toHaveBeenCalled();
  expect(saveAssessmentItem).not.toHaveBeenCalled();
});

test("leaves the assessment item unchanged when a non-DISA rule id carries the same SV number", async () => {
  await importXccdf(resultsXml("SV-257777r1155676_rule", "fail", "xccdf_other_rule_"), 2);

  expect(setDataValue).not.toHaveBeenCalled();
  expect(saveAssessmentItem).not.toHaveBeenCalled();
});
