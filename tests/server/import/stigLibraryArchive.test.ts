import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { UniqueConstraintError } from "sequelize";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { processLibrary } from "~/server/utils/stigLibrary";

const library = vi.hoisted(() => ({
  id: 1,
  dataValues: { id: 1 },
  filename: "original.zip",
  importedDate: null as string | null,
  save: vi.fn(),
}));
vi.mock("~/db/models", () => ({
  StigLibrary: { build: () => library, findOne: () => library },
}));
vi.mock("~/server/utils/assessments", () => ({ createBlankAssessment: vi.fn() }));
vi.mock("~/server/utils/libraryRevisions", () => ({ recomputeAndSummarize: () => null }));

let root: string;
let workDir: string;
const readBenchmark = vi.fn((file: string) => {
  return { newStig: true, errorCheckCount: 0, content: fs.readFileSync(file, "utf8") };
});

beforeEach(() => {
  library.importedDate = null;
  root = fs.mkdtempSync(join(tmpdir(), "stig-library-test-"));
  workDir = join(root, "job-work");
  vi.stubGlobal("useRuntimeConfig", () => ({ temp_folder: root }));
  vi.stubGlobal("parseXmlStig", readBenchmark);
  vi.stubGlobal("logger", { error: vi.fn() });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

async function runImport() {
  const outer = new JSZip();
  for (const [index, date] of ["2026-10-23", "2026-09-23"].entries()) {
    const inner = new JSZip();
    inner.file("benchmarks/shared.xml", `<Benchmark><status date="${date}"/></Benchmark>`);
    outer.file(`U_package-${index}.zip`, await inner.generateAsync({ type: "nodebuffer" }));
  }
  const source = join(root, "library.zip");
  fs.writeFileSync(source, await outer.generateAsync({ type: "nodebuffer" }));
  return processLibrary(source, "job", "library.zip", {
    status: vi.fn(),
    saved: vi.fn(),
    progress: vi.fn(),
  } as never);
}

test("derives the date and imports both benchmarks when marked packages use the same basename", async () => {
  await expect(runImport()).resolves.toMatchObject({
    xmlsExtracted: 2,
    newStigCount: 2,
    libraryDate: "2026-10-23",
  });
  expect(library.importedDate).toEqual(expect.any(String));
  expect(library.save).toHaveBeenCalledTimes(2);
  expect(readBenchmark.mock.results.map(({ value }) => value.content)).toEqual([
    '<Benchmark><status date="2026-10-23"/></Benchmark>',
    '<Benchmark><status date="2026-09-23"/></Benchmark>',
  ]);
  expect(fs.existsSync(join(workDir, "tempExtraction"))).toBe(false);
});

test("directs the user to delete an incomplete library before retrying the same file", async () => {
  library.save.mockRejectedValueOnce(new UniqueConstraintError({}));
  await expect(runImport()).rejects.toThrow(
    "The previous import of this file did not finish. Review incomplete library 1 (original.zip) on the Libraries page. If it is no longer in use, delete it before uploading the file again.",
  );
  expect(readBenchmark).not.toHaveBeenCalled();
});

test("keeps the existing duplicate message for a completed library", async () => {
  library.importedDate = "2026-10-23";
  library.save.mockRejectedValueOnce(new UniqueConstraintError({}));
  await expect(runImport()).rejects.toThrow(
    "This exact file was already imported as library 1 (original.zip).",
  );
  expect(readBenchmark).not.toHaveBeenCalled();
});

test("rejects and cleans up when the output directory cannot be created", async () => {
  fs.mkdirSync(workDir);
  fs.writeFileSync(join(workDir, "package-0"), "blocks directory creation");
  await expect(runImport()).rejects.toMatchObject({ code: "ENOTDIR" });
  expect(readBenchmark).not.toHaveBeenCalled();
  expect(fs.existsSync(join(workDir, "tempExtraction"))).toBe(false);
});
