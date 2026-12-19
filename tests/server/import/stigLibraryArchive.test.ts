import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseXmlStig } from "~/server/utils/importStig";
import { processLibrary } from "~/server/utils/stigLibrary";

vi.mock("~/db/models", () => {
  const library = { save: vi.fn(), dataValues: { id: 1 }, importedDate: null };
  return {
    StigLibrary: { build: () => library, findOne: () => library },
  };
});
vi.mock("~/server/utils/assessments", () => ({ createBlankAssessment: vi.fn() }));
vi.mock("~/server/utils/libraryRevisions", () => ({ recomputeAndSummarize: () => null }));

let root: string;
let workDir: string;
const readBenchmark = vi.fn((file: string) => {
  return { newStig: true, errorCheckCount: 0, content: fs.readFileSync(file, "utf8") };
});

beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "stig-library-test-"));
  workDir = join(root, "job-work");
  vi.stubGlobal("useRuntimeConfig", () => ({ temp_folder: root }));
  vi.stubGlobal("parseXmlStig", readBenchmark);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

async function runImport(
  packages: Record<string, string>[] = ["2026-10-23", "2026-09-23"].map((date) => ({
    "benchmarks/shared.xml": `<Benchmark><status date="${date}"/></Benchmark>`,
  })),
) {
  const outer = new JSZip();
  for (const [index, files] of packages.entries()) {
    const inner = new JSZip();
    for (const [name, content] of Object.entries(files)) {
      inner.file(name, content);
    }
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
  expect(readBenchmark.mock.results.map(({ value }) => value.content)).toEqual([
    '<Benchmark><status date="2026-10-23"/></Benchmark>',
    '<Benchmark><status date="2026-09-23"/></Benchmark>',
  ]);
  expect(fs.existsSync(join(workDir, "tempExtraction"))).toBe(false);
});

test("counts new, updated, and unchanged STIGs without counting skipped or failed XML", async () => {
  const benchmark = '<Benchmark><status date="2026-10-23"/></Benchmark>';
  const parsed = new Map([
    ["new.xml", { newStig: true, newCheckCount: 1, errorCheckCount: 0 }],
    ["updated.xml", { newStig: false, newCheckCount: 1, errorCheckCount: 0 }],
    ["unchanged.xml", { newStig: false, newCheckCount: 0, errorCheckCount: 0 }],
  ]);
  vi.stubGlobal("logger", { debug: vi.fn(), error: vi.fn() });
  vi.stubGlobal(
    "parseXmlStig",
    (...args: Parameters<typeof parseXmlStig>) =>
      parsed.get(basename(args[0])) ?? parseXmlStig(...args),
  );

  await expect(
    runImport([
      {
        "new.xml": benchmark,
        "updated.xml": benchmark,
        "unchanged.xml": benchmark,
        "notes.xml": "<Notes/>",
        "malformed.xml": "<Benchmark>",
      },
    ]),
  ).resolves.toMatchObject({
    xmlsExtracted: 5,
    stigProcessed: 3,
    newStigCount: 1,
    updatedStigCount: 1,
    unchangedStigCount: 1,
    failedStigs: ["malformed.xml"],
  });
});

test("rejects and cleans up when the output directory cannot be created", async () => {
  fs.mkdirSync(workDir);
  fs.writeFileSync(join(workDir, "package-0"), "blocks directory creation");
  await expect(runImport()).rejects.toMatchObject({ code: "ENOTDIR" });
  expect(readBenchmark).not.toHaveBeenCalled();
  expect(fs.existsSync(join(workDir, "tempExtraction"))).toBe(false);
});
