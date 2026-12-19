import { expect, test } from "vitest";
import { currentResultFiles, isEvaluateStigLog, systemFolder } from "~/server/utils/importLayout";

const asFiles = (...relativePaths: string[]) =>
  relativePaths.map((relativePath) => ({ relativePath }));

test("recognises the Evaluate-STIG log by file name, in any folder and any case", () => {
  expect(isEvaluateStigLog("Evaluate-STIG.log")).toBe(true);
  expect(isEvaluateStigLog("run/HOST1/evaluate-stig.LOG")).toBe(true);
  expect(isEvaluateStigLog("run\\HOST1\\Evaluate-STIG.log")).toBe(true);
  expect(isEvaluateStigLog("run/Evaluate-STIG.log/result.ckl")).toBe(false);
});

test("an Evaluate-STIG run keeps the checklists outside Previous and nothing else", () => {
  const files = asFiles(
    "run/HOST1/Checklist/current.ckl",
    "run/HOST1/SummaryReport.xml",
    "run/HOST1/Previous/2026-01-01/Checklist/old.ckl",
    "run\\HOST2\\checklist\\current.cklb",
  );

  expect(currentResultFiles(files, true)).toEqual(
    asFiles("run/HOST1/Checklist/current.ckl", "run\\HOST2\\checklist\\current.cklb"),
  );
});

test("an upload that is not an Evaluate-STIG run keeps every file", () => {
  const files = asFiles("run/Previous/old.ckl", "run/HOST1/result.xml");

  expect(currentResultFiles(files, false)).toEqual(files);
});

test.each([
  ["run/HOST1/Checklist/result.ckl", "HOST1", "run/HOST1"],
  ["HOST1/Checklist/result.ckl", "HOST1", "HOST1"],
  ["run/site/HOST1/Checklist/result.ckl", "HOST1", "run/site/HOST1"],
  ["run/System A/result.ckl", "System A", "run/System A"],
  ["run/System A/nested/result.ckl", "System A", "run/System A"],
  ["System A/result.ckl", "System A", "System A"],
  ["./System A/../result.ckl", "System A", "System A"],
])("%s belongs to the system folder %s", (relativePath, name, logicalPath) => {
  expect(systemFolder(relativePath)).toEqual({ name, logicalPath });
});

test("a file with no folder has no system folder", () => {
  expect(systemFolder("result.ckl")).toEqual({ name: undefined, logicalPath: "result.ckl" });
});

test("a Checklist folder with nothing above it does not name a system", () => {
  expect(systemFolder("Checklist/result.ckl")).toEqual({
    name: undefined,
    logicalPath: "Checklist",
  });
});
