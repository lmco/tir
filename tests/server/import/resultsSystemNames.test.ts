import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ZipFile } from "yazl";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { findAll, findOrBuild, setSystemField, saveSystem, importChecklist, parseUpload, logError } =
  vi.hoisted(() => ({
    findAll: vi.fn(),
    findOrBuild: vi.fn(),
    setSystemField: vi.fn(),
    saveSystem: vi.fn(),
    importChecklist: vi.fn(),
    parseUpload: vi.fn(),
    logError: vi.fn(),
  }));
vi.mock("~/db/models", () => ({ System: { findAll, findOrBuild, update: vi.fn() } }));
vi.mock("~/server/utils/checklist", () => ({ importChecklist, importChecklistV3: vi.fn() }));
vi.mock("~/server/utils/cklSchema", () => ({ logCklSchemaFindings: vi.fn() }));
vi.mock("~/server/utils/xccdf", () => ({ importXccdf: vi.fn() }));
vi.mock("~/server/utils/nessus", () => ({ importNessus: vi.fn() }));
vi.mock("~/server/utils/validateXml", () => ({
  validateXml: vi.fn(),
  MalformedXmlError: class extends Error {},
  XmlTooLargeError: class extends Error {},
}));
vi.mock("~/utils/checklist", () => ({
  processChecklist: () => Promise.resolve({ systemMatch: false }),
}));
vi.mock("formidable", () => ({
  default: (options: unknown) => ({ parse: parseUpload.bind(null, options) }),
  errors: {},
}));

let root: string;
let systemNames: string[];
const event = { node: { req: {} } };

beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "result-system-names-test-"));
  systemNames = [];
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("logger", { warning: vi.fn(), error: logError });
  vi.stubGlobal("useRuntimeConfig", () => ({ temp_folder: root }));
  vi.stubGlobal("userCheck", () => Promise.resolve({ BoundaryRoleId: 1, user: { id: 42 } }));
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  findAll.mockResolvedValue([]);
  findOrBuild.mockImplementation(({ where }: { where: { name: string } }) => {
    if (!systemNames.includes(where.name)) systemNames.push(where.name);
    return Promise.resolve([
      { dataValues: { id: where.name }, set: setSystemField, save: saveSystem },
    ]);
  });
  importChecklist.mockResolvedValue({ error: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const evaluateStigRun = [
  "run/HOST1/Evaluate-STIG.log",
  "run/HOST1/Checklist/win.ckl",
  "run/HOST1/Checklist/iis.ckl",
  "run/HOST1/Previous/2026-01-01/Checklist/win.ckl",
  "run/HOST2/Evaluate-STIG.log",
  "run/HOST2/Checklist/win.ckl",
  "run/HOST2/Previous/2026-01-01/Checklist/win.ckl",
];
const evaluateStigSystems = {
  HOST1: ["run/HOST1/Checklist/iis.ckl", "run/HOST1/Checklist/win.ckl"],
  HOST2: ["run/HOST2/Checklist/win.ckl"],
};

function uploadFolder(relativePaths: string[], fields: Record<string, string[]> = {}) {
  parseUpload.mockImplementation(({ uploadDir = root }, _request, callback) => {
    const files = relativePaths.map((relativePath, index) => {
      const filepath = join(uploadDir, `upload-${index}`);
      fs.writeFileSync(filepath, relativePath);
      return { filepath, originalFilename: relativePath };
    });
    callback(null, { BoundaryId: ["1"], ...fields }, { files: files.reverse() });
  });
}

async function uploadZip(zipName: string, entries: string[]) {
  const filepath = join(root, "upload-zip");
  const zip = new ZipFile();
  for (const entry of entries) zip.addBuffer(Buffer.from(entry), entry);
  zip.end();
  await new Promise((resolve, reject) =>
    zip.outputStream.pipe(fs.createWriteStream(filepath)).on("close", resolve).on("error", reject),
  );
  parseUpload.mockImplementation((_options, _request, callback) => {
    callback(null, { BoundaryId: ["1"] }, { files: [{ filepath, originalFilename: zipName }] });
  });
}

async function uploadFolderWithZip(relativePaths: string[], zipName: string, entries: string[]) {
  await uploadZip(zipName, entries);
  const zipPath = join(root, "upload-zip");
  parseUpload.mockImplementation((_options, _request, callback) => {
    const files = relativePaths.map((relativePath, index) => {
      const filepath = join(root, `upload-${index}`);
      fs.writeFileSync(filepath, relativePath);
      return { filepath, originalFilename: relativePath };
    });
    files.push({ filepath: zipPath, originalFilename: zipName });
    callback(null, { BoundaryId: ["1"] }, { files });
  });
}

async function addSystems() {
  const { default: upload } = await import("~/server/api/import/results.post");
  await expect(upload(event as never)).resolves.toEqual({ success: true });

  const imported: Record<string, string[]> = {};
  for (const [content, systemId] of importChecklist.mock.calls) {
    (imported[systemId] ??= []).push(content);
  }
  for (const files of Object.values(imported)) files.sort();
  expect(Object.keys(imported).sort()).toEqual([...systemNames].sort());
  return imported;
}

test("an Evaluate-STIG folder becomes one system per host with only its current checklists", async () => {
  uploadFolder(evaluateStigRun);

  expect(await addSystems()).toEqual(evaluateStigSystems);
});

test("an Evaluate-STIG zip gives the same systems as the folder", async () => {
  await uploadZip("run.zip", evaluateStigRun);

  expect(await addSystems()).toEqual(evaluateStigSystems);
});

test("a folder of system folders becomes one system per folder", async () => {
  uploadFolder(["run/Web/a.ckl", "run/Web/b.ckl", "run/Database/c.ckl"]);

  expect(await addSystems()).toEqual({
    Web: ["run/Web/a.ckl", "run/Web/b.ckl"],
    Database: ["run/Database/c.ckl"],
  });
});

test("a flat folder becomes one system named after the folder", async () => {
  uploadFolder(["Web/a.ckl", "Web/b.ckl"]);

  expect(await addSystems()).toEqual({ Web: ["Web/a.ckl", "Web/b.ckl"] });
});

test("a system that is created or reused gets its lastUpdate set through the model and saved", async () => {
  uploadFolder(["Web/a.ckl"]);
  await addSystems();

  expect(setSystemField).toHaveBeenCalledWith("lastUpdate", expect.any(String));
  expect(saveSystem).toHaveBeenCalledAfter(setSystemField);
});

test("a zip of loose checklists becomes one system named after the zip", async () => {
  await uploadZip("Web.zip", ["a.ckl", "b.ckl"]);

  expect(await addSystems()).toEqual({ Web: ["a.ckl", "b.ckl"] });
});

test("a zip of one host's own contents becomes a system named after the zip", async () => {
  await uploadZip("HOST1.zip", [
    "Evaluate-STIG.log",
    "Checklist/win.ckl",
    "Previous/2026-01-01/Checklist/win.ckl",
  ]);

  expect(await addSystems()).toEqual({ HOST1: ["Checklist/win.ckl"] });
});

test("a host zip inside a folder becomes a system named after the zip", async () => {
  await uploadZip("Zips/HOST1.zip", ["Evaluate-STIG.log", "Checklist/win.ckl"]);

  expect(await addSystems()).toEqual({ HOST1: ["Checklist/win.ckl"] });
});

test("a host zip with folders below Checklist becomes a system named after the zip", async () => {
  await uploadZip("HOST1.zip", ["Evaluate-STIG.log", "Checklist/OS/win.ckl"]);

  expect(await addSystems()).toEqual({ HOST1: ["Checklist/OS/win.ckl"] });
});

test("a chosen Checklist folder with folders below it is refused", async () => {
  uploadFolder(["Checklist/OS/win.ckl"]);
  const { default: upload } = await import("~/server/api/import/results.post");

  await expect(upload(event as never)).rejects.toMatchObject({ statusCode: 400 });
  expect(findOrBuild).not.toHaveBeenCalled();
});

test("checklists with upper-case extensions are imported, from a folder and from a zip", async () => {
  uploadFolder(["Web/SITE1.CKL"]);
  expect(await addSystems()).toEqual({ Web: ["Web/SITE1.CKL"] });

  importChecklist.mockClear();
  systemNames = [];
  await uploadZip("Mail.zip", ["SITE2.CKL"]);
  expect(await addSystems()).toEqual({ Mail: ["SITE2.CKL"] });
});

test("a previous run that kept its own log adds no checklist, from a folder and from a zip", async () => {
  const run = [
    "run/HOST1/Evaluate-STIG.log",
    "run/HOST1/Checklist/win.ckl",
    "run/HOST1/Previous/2026-01-01/Evaluate-STIG.log",
    "run/HOST1/Previous/2026-01-01/Checklist/win.ckl",
  ];
  uploadFolder(run);
  expect(await addSystems()).toEqual({ HOST1: ["run/HOST1/Checklist/win.ckl"] });

  importChecklist.mockClear();
  systemNames = [];
  await uploadZip("run.zip", run);
  expect(await addSystems()).toEqual({ HOST1: ["run/HOST1/Checklist/win.ckl"] });
});

test("a system folder next to an Evaluate-STIG run still becomes its own system", async () => {
  uploadFolder([...evaluateStigRun, "run/Web/a.ckl", "run/Web/Previous/b.ckl"]);

  expect(await addSystems()).toEqual({
    ...evaluateStigSystems,
    Web: ["run/Web/Previous/b.ckl", "run/Web/a.ckl"],
  });
});

test("a zip of loose checklists next to an Evaluate-STIG run still becomes its own system", async () => {
  await uploadFolderWithZip(
    ["run/HOST1/Evaluate-STIG.log", "run/HOST1/Checklist/win.ckl"],
    "run/Web.zip",
    ["a.ckl"],
  );

  expect(await addSystems()).toEqual({ HOST1: ["run/HOST1/Checklist/win.ckl"], Web: ["a.ckl"] });
});

test("an Evaluate-STIG run with only previous results is refused", async () => {
  uploadFolder(["run/HOST1/Evaluate-STIG.log", "run/HOST1/Previous/2026-01-01/Checklist/win.ckl"]);
  const { default: upload } = await import("~/server/api/import/results.post");

  await expect(upload(event as never)).rejects.toMatchObject({
    statusCode: 400,
    statusMessage: "No result files found in the upload.",
  });
  expect(findOrBuild).not.toHaveBeenCalled();
});

test("a checklist that fails to import does not stop the other systems", async () => {
  const failure = new Error("import failed");
  importChecklist.mockImplementation((content: string) =>
    content.includes("Database") ? Promise.reject(failure) : Promise.resolve({ error: false }),
  );
  uploadFolder(["run/Database/a.ckl", "run/Web/b.ckl", "run/Mail/c.ckl"].reverse());
  const { default: upload } = await import("~/server/api/import/results.post");

  await expect(upload(event as never)).rejects.toMatchObject({
    statusCode: 500,
    statusMessage: "Checklist import failed",
    message: expect.stringContaining("Imported:\nrun/Web/b.ckl\nrun/Mail/c.ckl"),
    data: { refreshRequired: true },
  });
  expect(importChecklist.mock.calls.map(([content]) => content)).toEqual([
    "run/Database/a.ckl",
    "run/Web/b.ckl",
    "run/Mail/c.ckl",
  ]);
  expect(logError).toHaveBeenCalledWith(failure);
  expect(logError).toHaveBeenCalledWith({
    service: "ResultImport",
    message: "Unable to import run/Database/a.ckl: Checklist import failed",
  });
});

test("a folder upload failure reports the files imported and rejected after it", async () => {
  importChecklist.mockImplementation((content: string) => {
    if (content.includes("Database")) return Promise.reject(new Error("import failed"));
    if (content.includes("Web")) return Promise.resolve({ error: true, reason: "No STIG found." });
    return Promise.resolve({ error: false });
  });
  uploadFolder(["run/Database/a.ckl", "run/Web/b.ckl", "run/Mail/c.ckl"].reverse());
  const { default: upload } = await import("~/server/api/import/results.post");

  await expect(upload(event as never)).rejects.toMatchObject({
    statusCode: 500,
    message: [
      "An unexpected error occurred while importing run/Database/a.ckl.",
      "Imported:\nrun/Mail/c.ckl",
      "Rejected:\nrun/Web/b.ckl: No STIG found.",
      "Some changes may have been saved. Review the system before retrying.",
    ].join("\n\n"),
    data: { refreshRequired: true },
  });
});

test("a later folder failure that may have saved changes sets the refresh flag", async () => {
  importChecklist.mockImplementation((content: string) =>
    content.includes("Web") ? Promise.reject(new Error("import failed")) : Promise.resolve({}),
  );
  uploadFolder(["a.ckl", "run/Web/b.ckl"].reverse());
  const { default: upload } = await import("~/server/api/import/results.post");

  await expect(upload(event as never)).rejects.toMatchObject({
    statusCode: 400,
    message: [
      "A system is required to import a.ckl.",
      "Some changes may have been saved. Review the system before retrying.",
    ].join("\n\n"),
    data: { refreshRequired: true },
  });
});

test("a CKLB that is not JSON is rejected by name and the other files still import", async () => {
  uploadFolder(["run/Web/b.cklb", "run/Mail/c.ckl"]);
  const { default: upload } = await import("~/server/api/import/results.post");

  await expect(upload(event as never)).rejects.toMatchObject({
    statusCode: 415,
    statusMessage: "Checklist import partially completed",
    message: "Imported:\nrun/Mail/c.ckl\n\nRejected:\nrun/Web/b.cklb: The file is not valid JSON.",
    data: { refreshRequired: true },
  });
});

test("a loose checklist with no folder and no system is refused", async () => {
  uploadFolder(["a.ckl"]);
  const { default: upload } = await import("~/server/api/import/results.post");

  await expect(upload(event as never)).rejects.toMatchObject({ statusCode: 400 });
  expect(findOrBuild).not.toHaveBeenCalled();
});

test("an upload into a chosen system keeps every file, Previous included", async () => {
  findAll.mockResolvedValue([{ id: 7 }]);
  uploadFolder(evaluateStigRun, { SystemId: ["7"] });
  const { default: upload } = await import("~/server/api/import/results.post");

  await expect(upload(event as never)).resolves.toEqual({ success: true });
  expect(importChecklist.mock.calls.map(([, systemId]) => systemId)).toEqual([7, 7, 7, 7, 7]);
  expect(findOrBuild).not.toHaveBeenCalled();
});

test("import results groups an Evaluate-STIG folder under the names add system creates", async () => {
  parseUpload.mockImplementation(({ uploadDir }, _request, callback) => {
    const files = evaluateStigRun.map((relativePath, index) => {
      const filepath = join(uploadDir, `upload-${index}`);
      fs.writeFileSync(filepath, relativePath);
      return { filepath, originalFilename: relativePath.split("/").at(-1) };
    });
    callback(null, { BoundaryId: ["1"], relativePaths: evaluateStigRun }, { files });
  });
  const { default: analyze } = await import("~/server/api/import/analyze.post");
  const analysis = await analyze(event as never);
  const groups = Object.fromEntries(
    analysis.needsInput.map(({ folder, files }) => [folder, files.length]),
  );

  uploadFolder(evaluateStigRun);
  const systems = await addSystems();

  expect(groups).toEqual({ HOST1: 2, HOST2: 1 });
  expect(Object.keys(systems).sort()).toEqual(Object.keys(groups).sort());
});

test("import results keeps a system folder and a loose zip that sit next to an Evaluate-STIG run", async () => {
  const folderPaths = [
    "run/HOST1/Evaluate-STIG.log",
    "run/HOST1/Checklist/win.ckl",
    "run/Db/c.ckl",
  ];
  await uploadFolderWithZip(folderPaths, "run/Web.zip", ["a.ckl"]);
  const zipPath = join(root, "upload-zip");
  parseUpload.mockImplementation(({ uploadDir }, _request, callback) => {
    const files = folderPaths.map((relativePath, index) => {
      const filepath = join(uploadDir, `upload-${index}`);
      fs.writeFileSync(filepath, relativePath);
      return { filepath, originalFilename: relativePath.split("/").at(-1) };
    });
    const zipCopy = join(uploadDir, "upload-zip");
    fs.copyFileSync(zipPath, zipCopy);
    files.push({ filepath: zipCopy, originalFilename: "Web.zip" });
    callback(
      null,
      { BoundaryId: ["1"], relativePaths: [...folderPaths, "run/Web.zip"] },
      { files },
    );
  });
  const { default: analyze } = await import("~/server/api/import/analyze.post");
  const analysis = await analyze(event as never);
  const analyzed = analysis.needsInput.flatMap(({ files }) => files.map(({ name }) => name));

  await uploadFolderWithZip(folderPaths, "run/Web.zip", ["a.ckl"]);
  const systems = await addSystems();

  expect(analyzed.sort()).toEqual(["a.ckl", "c.ckl", "win.ckl"]);
  expect(systems).toEqual({
    HOST1: ["run/HOST1/Checklist/win.ckl"],
    Db: ["run/Db/c.ckl"],
    Web: ["a.ckl"],
  });
});
