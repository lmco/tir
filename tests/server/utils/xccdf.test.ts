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
