import { afterEach, beforeEach, expect, test, vi } from "vitest";

const {
  findByPk,
  hasStig,
  assessmentFindOne,
  stigDataFindAll,
  assessmentItemFindOrBuild,
  findStigByStigId,
  setDataValue,
  saveAssessmentItem,
} = vi.hoisted(() => ({
  findByPk: vi.fn(),
  hasStig: vi.fn(),
  assessmentFindOne: vi.fn(),
  stigDataFindAll: vi.fn(),
  assessmentItemFindOrBuild: vi.fn(),
  findStigByStigId: vi.fn(),
  setDataValue: vi.fn(),
  saveAssessmentItem: vi.fn(),
}));

vi.mock("~/db/models", () => ({
  Assessment: { findOne: assessmentFindOne },
  AssessmentItem: { findOrBuild: assessmentItemFindOrBuild },
  Boundary: {},
  Classification: {},
  Stig: {},
  StigData: { findAll: stigDataFindAll },
  StigIdent: {},
  StigReference: {},
  StigResponsibility: {},
  System: { findByPk },
}));
vi.mock("~/server/utils/assessments", () => ({ findOrCreateAssessment: vi.fn() }));
vi.mock("~/server/utils/stigLibrary", () => ({ findStigByStigId }));

const { asCklArray, importChecklist, importChecklistV3 } = await import("~/server/utils/checklist");

const system = {
  dataValues: { Boundary: { id: 3, StigLibraryId: 5 } },
  getDataValue: vi.fn(),
  setDataValue: vi.fn(),
  save: vi.fn(),
  hasStig,
};

const stigData = (attribute: string, data: string) =>
  `<STIG_DATA><VULN_ATTRIBUTE>${attribute}</VULN_ATTRIBUTE><ATTRIBUTE_DATA>${data}</ATTRIBUTE_DATA></STIG_DATA>`;

const vuln = (stigDataXml: string, status: string, comments: string) =>
  `<VULN>${stigDataXml}<STATUS>${status}</STATUS><FINDING_DETAILS></FINDING_DETAILS>` +
  `<COMMENTS>${comments}</COMMENTS><SEVERITY_OVERRIDE></SEVERITY_OVERRIDE>` +
  `<SEVERITY_JUSTIFICATION></SEVERITY_JUSTIFICATION></VULN>`;

const checklist = (vulns: string) =>
  `<CHECKLIST><ASSET><HOST_NAME>single-vuln</HOST_NAME></ASSET><STIGS><iSTIG>` +
  `<STIG_INFO><SI_DATA><SID_NAME>stigid</SID_NAME><SID_DATA>Test_STIG</SID_DATA></SI_DATA></STIG_INFO>` +
  `${vulns}</iSTIG></STIGS></CHECKLIST>`;

const savedValues = () => Object.fromEntries(setDataValue.mock.calls);

beforeEach(() => {
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
  vi.stubGlobal("logger", { error: vi.fn() });
  vi.spyOn(console, "log").mockImplementation(() => {});
  findByPk.mockResolvedValue(system);
  hasStig.mockResolvedValue(true);
  assessmentFindOne.mockResolvedValue({ dataValues: { id: 13 } });
  stigDataFindAll.mockResolvedValue([
    { id: 17, vuln_num: "V-1" },
    { id: 18, vuln_num: "V-2" },
  ]);
  assessmentItemFindOrBuild.mockResolvedValue([{ setDataValue, save: saveAssessmentItem }]);
  findStigByStigId.mockResolvedValue({ dataValues: { id: 11 } });
  saveAssessmentItem.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

test("asCklArray wraps a single element, keeps a list and turns a missing one into an empty list", () => {
  expect(asCklArray({ a: 1 })).toEqual([{ a: 1 }]);
  expect(asCklArray([{ a: 1 }, { a: 2 }])).toEqual([{ a: 1 }, { a: 2 }]);
  expect(asCklArray(undefined)).toEqual([]);
});

test("imports the result of a STIG that has exactly one rule", async () => {
  const xml = checklist(
    vuln(
      stigData("Vuln_Num", "V-1") + stigData("Severity", "medium"),
      "NotAFinding",
      "checked by hand",
    ),
  );

  expect(await importChecklist(xml, 7)).toEqual({ error: false, new: true });

  expect(assessmentItemFindOrBuild).toHaveBeenCalledTimes(1);
  expect(assessmentItemFindOrBuild).toHaveBeenCalledWith({
    where: { AssessmentId: 13, StigDatumId: 17 },
  });
  expect(savedValues()).toMatchObject({ status: "NotAFinding", comments: "checked by hand" });
  expect(saveAssessmentItem).toHaveBeenCalledTimes(1);
});

test("imports a rule that has a single STIG_DATA entry", async () => {
  const xml = checklist(
    vuln(stigData("Vuln_Num", "V-1"), "Open", "one") +
      vuln(stigData("Vuln_Num", "V-2"), "NotAFinding", "two"),
  );

  expect(await importChecklist(xml, 7)).toEqual({ error: false, new: true });

  expect(assessmentItemFindOrBuild.mock.calls.map(([arg]) => arg.where.StigDatumId)).toEqual([
    17, 18,
  ]);
  expect(saveAssessmentItem).toHaveBeenCalledTimes(2);
});

test("still imports a STIG with several rules", async () => {
  const xml = checklist(
    vuln(stigData("Vuln_Num", "V-1") + stigData("Severity", "medium"), "Open", "one") +
      vuln(stigData("Vuln_Num", "V-2") + stigData("Severity", "low"), "NotAFinding", "two"),
  );

  expect(await importChecklist(xml, 7)).toEqual({ error: false, new: true });
  expect(saveAssessmentItem).toHaveBeenCalledTimes(2);
});

test("rejects a file that is not XML before reading the system", async () => {
  expect(await importChecklist("<CHECKLIST><ASSET>", 7)).toEqual({
    error: true,
    new: false,
    reason: "The file is not valid XML.",
  });
  expect(findByPk).not.toHaveBeenCalled();
});

test("rejects a checklist with no STIG entries without saving the system", async () => {
  const xml = "<CHECKLIST><ASSET><HOST_NAME>empty</HOST_NAME></ASSET><STIGS></STIGS></CHECKLIST>";

  expect(await importChecklist(xml, 7)).toEqual({
    error: true,
    new: false,
    reason: "No STIG entries found in the checklist.",
  });
  expect(system.save).not.toHaveBeenCalled();
});

test("rejects a STIG entry with no STIG_INFO without saving the system", async () => {
  const xml = "<CHECKLIST><ASSET></ASSET><STIGS><iSTIG><VULN></VULN></iSTIG></STIGS></CHECKLIST>";

  expect(await importChecklist(xml, 7)).toEqual({
    error: true,
    new: false,
    reason: "No STIG ID found in the checklist.",
  });
  expect(system.save).not.toHaveBeenCalled();
});

test("rejects a STIG entry whose STIG_INFO is empty without saving the system", async () => {
  const xml =
    "<CHECKLIST><ASSET></ASSET><STIGS><iSTIG><STIG_INFO></STIG_INFO></iSTIG></STIGS></CHECKLIST>";

  expect(await importChecklist(xml, 7)).toEqual({
    error: true,
    new: false,
    reason: "No STIG ID found in the checklist.",
  });
  expect(system.save).not.toHaveBeenCalled();
});

test("rejects a CKL when the boundary has no STIG library", async () => {
  findByPk.mockResolvedValue({ ...system, dataValues: { Boundary: { id: 3 } } });

  expect(await importChecklist(checklist(""), 7)).toEqual({
    error: true,
    new: false,
    reason: "The boundary has no STIG library assigned.",
  });
  expect(findStigByStigId).not.toHaveBeenCalled();
});

test.each([
  ["an empty stigs list", { stigs: [] }],
  ["no stigs list", {}],
  ["a JSON null", null],
])("rejects a CKLB with %s without saving the system", async (_case, cklb) => {
  findByPk.mockResolvedValue({ ...system, Boundary: { StigLibraryId: 5 } });

  expect(await importChecklistV3(cklb as never, 7)).toEqual({
    error: true,
    new: false,
    reason: "No STIG entries found in the checklist.",
  });
  expect(system.save).not.toHaveBeenCalled();
});

test("imports a STIG without rules as an empty result", async () => {
  expect(await importChecklist(checklist(""), 7)).toEqual({ error: false, new: true });
  expect(assessmentItemFindOrBuild).not.toHaveBeenCalled();
});
