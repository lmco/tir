import { expect, test } from "vitest";
import { currentResultFilter, isEvaluateStigLog, systemFolder } from "~/server/utils/importLayout";

const currentResults = (paths: string[], pathsInSameUpload: string[]) =>
  paths.filter(currentResultFilter(pathsInSameUpload));

test("recognises the Evaluate-STIG log by file name, in any folder and any case", () => {
  expect(isEvaluateStigLog("Evaluate-STIG.log")).toBe(true);
  expect(isEvaluateStigLog("run/HOST1/evaluate-stig.LOG")).toBe(true);
  expect(isEvaluateStigLog("run\\HOST1\\Evaluate-STIG.log")).toBe(true);
  expect(isEvaluateStigLog("run/Evaluate-STIG.log/result.ckl")).toBe(false);
});

test("a folder holding an Evaluate-STIG log keeps its checklists outside Previous and nothing else", () => {
  const paths = [
    "run/HOST1/Checklist/current.ckl",
    "run/HOST1/SummaryReport.xml",
    "run/HOST1/Previous/2026-01-01/Checklist/old.ckl",
    "run\\HOST2\\checklist\\current.cklb",
  ];
  const logs = ["run/HOST1/Evaluate-STIG.log", "run\\HOST2\\Evaluate-STIG.log"];

  expect(currentResults(paths, logs)).toEqual([
    "run/HOST1/Checklist/current.ckl",
    "run\\HOST2\\checklist\\current.cklb",
  ]);
});

test("a log above the host folders covers every host below it", () => {
  const paths = ["run/HOST1/Checklist/current.ckl", "run/HOST1/SummaryReport.xml"];

  expect(currentResults(paths, ["run/Evaluate-STIG.log"])).toEqual([paths[0]]);
  expect(currentResults(paths, ["Evaluate-STIG.log"])).toEqual([paths[0]]);
});

test("a folder beside an Evaluate-STIG run keeps every file", () => {
  const paths = ["run/Web/a.ckl", "run/Web/Previous/old.ckl", "run/HOST10/b.ckl"];

  expect(currentResults(paths, ["run/HOST1/Evaluate-STIG.log", ...paths])).toEqual(paths);
});

test("only folders below the log decide what is a checklist or a previous run", () => {
  const logs = ["Previous/HOST1/Evaluate-STIG.log", "Checklist/HOST2/Evaluate-STIG.log"];
  const paths = [
    "Previous/HOST1/Checklist/current.ckl",
    "Previous/HOST1/Previous/2026-01-01/Checklist/old.ckl",
    "Checklist/HOST2/SummaryReport.xml",
    "Checklist/HOST2/Checklist/current.ckl",
  ];

  expect(currentResults(paths, logs)).toEqual([paths[0], paths[3]]);
});

test("a previous run that kept its own log is still skipped", () => {
  const logs = ["run/HOST1/Evaluate-STIG.log", "run/HOST1/Previous/2026-01-01/Evaluate-STIG.log"];
  const paths = [
    "run/HOST1/Checklist/current.ckl",
    "run/HOST1/Previous/2026-01-01/Checklist/old.ckl",
  ];

  expect(currentResults(paths, logs)).toEqual([paths[0]]);
});

test("a checklist named after a folder rule is still judged by its folders", () => {
  expect(currentResults(["run/HOST1/Checklist/previous"], ["run/HOST1/Evaluate-STIG.log"])).toEqual(
    ["run/HOST1/Checklist/previous"],
  );
  expect(currentResults(["run/HOST1/checklist"], ["run/HOST1/Evaluate-STIG.log"])).toEqual([]);
});

test("an upload with no Evaluate-STIG log keeps every file", () => {
  const paths = ["run/Previous/old.ckl", "run/HOST1/result.xml"];

  expect(currentResults(paths, paths)).toEqual(paths);
});

test("thousands of hosts are filtered without rescanning the logs for each file", () => {
  const hosts = Array.from({ length: 5000 }, (_, index) => `run/HOST${index}`);
  const isCurrent = currentResultFilter(hosts.map((host) => `${host}/Evaluate-STIG.log`));
  const started = performance.now();

  expect(hosts.filter((host) => isCurrent(`${host}/Checklist/win.ckl`))).toHaveLength(5000);
  expect(performance.now() - started).toBeLessThan(5000);
});

test.each([
  ["run/HOST1/Checklist/result.ckl", "HOST1", "run/HOST1"],
  ["HOST1/Checklist/result.ckl", "HOST1", "HOST1"],
  ["run/site/HOST1/Checklist/result.ckl", "HOST1", "run/site/HOST1"],
  ["Checklist/HOST1/Checklist/result.ckl", "HOST1", "Checklist/HOST1"],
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

test.each(["Checklist/result.ckl", "Checklist/OS/result.ckl"])(
  "%s sits under a Checklist folder with nothing above it, which names no system",
  (relativePath) => {
    expect(systemFolder(relativePath)).toEqual({ name: undefined, logicalPath: "Checklist" });
  },
);
