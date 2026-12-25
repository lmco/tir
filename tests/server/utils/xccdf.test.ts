import { expect, test, vi } from "vitest";
import { importXccdf } from "../../../server/utils/xccdf";

const item = vi.hoisted(() => ({ setDataValue: vi.fn(), save: vi.fn() }));
vi.mock("../../../db/models", () => ({
  System: { findByPk: () => Promise.resolve({ dataValues: { Boundary: { StigLibraryId: 1 } }, hasStig: () => true }) },
  Boundary: {},
  Stig: {},
  Assessment: { findOne: () => Promise.resolve({ dataValues: { id: 2 } }) },
  StigData: { findAll: () => Promise.resolve([{ dataValues: { id: 3, rule_id: "SV-1" } }]) },
  AssessmentItem: { findOne: () => Promise.resolve(item) },
}));
vi.mock("../../../server/utils/stigLibrary", () => ({
  findStigByStigId: () => Promise.resolve({ dataValues: { id: 4 } }),
}));

vi.stubGlobal("createError", (error: { statusMessage: string }) => Object.assign(new Error(error.statusMessage), error));

test("refuses a result file without rule results before touching the system", async () => {
  vi.clearAllMocks();
  await expect(
    importXccdf(
      `<Benchmark id="xccdf_mil.disa.stig_benchmark_Test"><TestResult></TestResult></Benchmark>`,
      1,
    ),
  ).rejects.toMatchObject({ statusCode: 415 });
  expect(item.save).not.toHaveBeenCalled();
});

test.each(["", "cdf:"])("saves a single %srule-result", async (ns) => {
  vi.clearAllMocks();
  await importXccdf(
    `<${ns}Benchmark xmlns:cdf="http://checklists.nist.gov/xccdf/1.2" id="xccdf_mil.disa.stig_benchmark_Test">
      <${ns}TestResult>
        <${ns}rule-result idref="xccdf_mil.disa.stig_rule_SV-1">
          <${ns}result>pass</${ns}result>
        </${ns}rule-result>
      </${ns}TestResult>
    </${ns}Benchmark>`,
    1,
  );
  expect(item.setDataValue).toHaveBeenCalledWith("status", "NotAFinding");
  expect(item.save).toHaveBeenCalledOnce();
});

test("maps notapplicable and joins every message of the matching rule-result", async () => {
  vi.clearAllMocks();
  await importXccdf(
    `<Benchmark id="xccdf_mil.disa.stig_benchmark_Test">
      <TestResult>
        <rule-result idref="xccdf_mil.disa.stig_rule_SV-1">
          <result>notapplicable</result>
          <message severity="info">first</message>
          <message severity="info">second</message>
        </rule-result>
      </TestResult>
    </Benchmark>`,
    1,
  );
  expect(item.setDataValue).toHaveBeenCalledWith("status", "Not_Applicable");
  expect(item.setDataValue).toHaveBeenCalledWith("finding_details", "first\nsecond");
  expect(item.save).toHaveBeenCalledOnce();
});
