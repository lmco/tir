import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const {
  findAll,
  update,
  importChecklist,
  importChecklistV3,
  importXccdf,
  validateXml,
  parseUpload,
  warning,
  error,
  MalformedXmlError,
  XmlTooLargeError,
} = vi.hoisted(() => ({
  findAll: vi.fn(),
  update: vi.fn(),
  importChecklist: vi.fn(),
  importChecklistV3: vi.fn(),
  importXccdf: vi.fn(),
  validateXml: vi.fn(),
  parseUpload: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  MalformedXmlError: class extends Error {},
  XmlTooLargeError: class extends Error {},
}));
vi.mock("~/db/models", () => ({ System: { findAll, update } }));
vi.mock("~/server/utils/checklist", () => ({ importChecklist, importChecklistV3 }));
vi.mock("~/server/utils/xccdf", () => ({ importXccdf }));
vi.mock("~/server/utils/nessus", () => ({ importNessus: vi.fn() }));
vi.mock("~/server/utils/validateXml", () => ({
  validateXml,
  MalformedXmlError,
  XmlTooLargeError,
}));
vi.mock("formidable", () => ({
  default: (options: unknown) => ({ parse: parseUpload.bind(null, options) }),
}));

let root: string;
let userId: number;
const event = { node: { req: {} } };

beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "result-import-test-"));
  userId = 42;
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("logger", { warning, error });
  vi.stubGlobal("useRuntimeConfig", () => ({ temp_folder: root }));
  vi.stubGlobal("userCheck", async () => ({ BoundaryRoleId: 1, user: { id: userId } }));
  vi.stubGlobal("readBody", async (request: { body: unknown }) => request.body);
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
  findAll.mockResolvedValue([{ id: 7 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

test("folder labels may repeat without merging assignments or Nessus groups", async () => {
  const relativePaths = [
    "batch-a/Server/first.xml",
    "batch-a/Server/second.xml",
    "batch-b/Server/third.xml",
    "batch-a/scan.nessus - Nessus/fourth.xml",
    "scan.nessus",
  ];
  parseUpload.mockImplementation(({ uploadDir }, _request, callback) => {
    const files = relativePaths.map((relativePath, index) => {
      const filepath = join(uploadDir, `temp-${index}`);
      fs.writeFileSync(
        filepath,
        '<NessusClientData_v2><Report><ReportHost name="host"><HostProperties>' +
          '<tag name="Credentialed_Scan">true</tag></HostProperties></ReportHost></Report></NessusClientData_v2>',
      );
      return { filepath, originalFilename: relativePath.split("/").at(-1) };
    });
    callback(null, { BoundaryId: ["1"], relativePaths }, { files });
  });

  const { default: analyze } = await import("~/server/api/import/analyze.post");
  const result = await analyze(event as never);
  expect(
    result.needsInput.map(({ folder, files }) => [folder, files.map((file) => file.itemType)]),
  ).toEqual([
    ["Server", ["xml", "xml"]],
    ["Server", ["xml"]],
    ["scan.nessus - Nessus", ["xml"]],
    ["scan.nessus - Nessus", ["nessus"]],
  ]);
});

function makeSession(...names: string[]) {
  const analysisId = "f63364eb-8dbd-4b3b-a4e7-605c2645da80";
  const sessionDir = join(root, "imports", analysisId);
  const uploadsDir = join(sessionDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });

  const analyzableFiles = names.map((originalName) => {
    const path = join(uploadsDir, originalName);
    fs.writeFileSync(path, "{}");
    return {
      originalName,
      path,
      fileId: originalName,
      ext: extname(originalName),
    };
  });
  fs.writeFileSync(
    join(sessionDir, "analysis.json"),
    JSON.stringify({
      uploadedByUserId: userId,
      boundaryId: 1,
      analyzableFiles,
      autoMatched: names.map((fileId) => ({ fileId, systemId: 7 })),
    }),
  );
  return { analysisId, uploadsDir };
}

test("reports both failed checklist types and can recover the result without committing again", async () => {
  const { analysisId, uploadsDir } = makeSession("failed.ckl", "failed.cklb", "good.ckl");
  importChecklist.mockResolvedValueOnce({ error: true }).mockResolvedValueOnce({ error: false });
  importChecklistV3.mockResolvedValue({ error: true });
  const { default: commit } = await import("~/server/api/import/results/commit.post");
  const request = (body: Record<string, unknown>) =>
    commit({ body: { analysisId, ...body } } as never);

  await expect(request({ assignments: "invalid" })).rejects.toMatchObject({
    statusCode: 400,
    data: { noWrites: true },
  });
  await expect(request({ statusOnly: true })).resolves.toEqual({ status: "unconfirmed" });
  expect(importChecklist).not.toHaveBeenCalled();

  const outcome = {
    status: "complete",
    success: true,
    filesWritten: 1,
    filesSkipped: 2,
    skippedFiles: ["failed.ckl", "failed.cklb"],
  };
  await expect(request({})).resolves.toEqual(outcome);
  expect(update).toHaveBeenCalledTimes(1);
  expect(fs.existsSync(uploadsDir)).toBe(false);
  await expect(request({ statusOnly: true })).resolves.toEqual(outcome);
  await expect(request({})).rejects.toMatchObject({ statusCode: 409 });
  expect(importChecklist).toHaveBeenCalledTimes(2);

  userId++;
  await expect(request({ statusOnly: true })).rejects.toMatchObject({ statusCode: 403 });
});

test("skips an XCCDF result whose STIG is not in the library and still fails on other errors", async () => {
  const { analysisId } = makeSession("missing.xml", "good.xml", "broken.xml");
  validateXml.mockReturnValue({ valid: true, errors: [] });
  const failure = new Error("database unavailable");
  importXccdf
    .mockRejectedValueOnce(Object.assign(new Error("no matching STIG"), { statusCode: 415 }))
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(failure);
  const { default: commit } = await import("~/server/api/import/results/commit.post");
  const assignments = ["missing.xml", "good.xml", "broken.xml"].map((fileId) => ({
    fileId,
    systemId: 7,
  }));
  const request = (body: Record<string, unknown>) =>
    commit({ body: { analysisId, ...body } } as never);

  await expect(request({ assignments })).rejects.toBe(failure);
  expect(importXccdf).toHaveBeenCalledTimes(3);
  await expect(request({ statusOnly: true })).resolves.toMatchObject({
    status: "failed",
    filesWritten: 1,
    skippedFiles: ["missing.xml"],
  });
});

test("skips an XCCDF result that is malformed or too large to validate", async () => {
  const { analysisId } = makeSession("malformed.xml", "huge.xml", "good.xml");
  validateXml
    .mockImplementationOnce(() => {
      throw new MalformedXmlError();
    })
    .mockImplementationOnce(() => {
      throw new XmlTooLargeError("The XML file is too large to validate.");
    })
    .mockReturnValueOnce({ valid: true, errors: [] });
  const { default: commit } = await import("~/server/api/import/results/commit.post");
  const assignments = ["malformed.xml", "huge.xml", "good.xml"].map((fileId) => ({
    fileId,
    systemId: 7,
  }));

  await expect(commit({ body: { analysisId, assignments } } as never)).resolves.toMatchObject({
    status: "complete",
    filesWritten: 1,
    skippedFiles: ["malformed.xml", "huge.xml"],
  });
  expect(importXccdf).toHaveBeenCalledTimes(1);
});

test("imports every checklist the same way whatever the CKL v2 schema check finds", async () => {
  const files = ["invalid.ckl", "malformed.ckl", "huge.ckl", "valid.ckl"];
  const { analysisId } = makeSession(...files);
  validateXml
    .mockReturnValueOnce({ valid: false, errors: ["line 3: bad STATUS"] })
    .mockImplementationOnce(() => {
      throw new MalformedXmlError();
    })
    .mockImplementationOnce(() => {
      throw new XmlTooLargeError("The XML file is too large to validate.");
    })
    .mockReturnValueOnce({ valid: true, errors: [] });
  importChecklist.mockResolvedValue({ error: false });
  const { default: commit } = await import("~/server/api/import/results/commit.post");
  const assignments = files.map((fileId) => ({ fileId, systemId: 7 }));

  await expect(commit({ body: { analysisId, assignments } } as never)).resolves.toMatchObject({
    status: "complete",
    filesWritten: 4,
    skippedFiles: [],
  });
  expect(importChecklist).toHaveBeenCalledTimes(4);
  expect(validateXml).toHaveBeenCalledWith(expect.any(Buffer), "U_Checklist_Schema_V2.xsd");
  expect(warning.mock.calls.map(([entry]) => [entry.fileName, entry.reason])).toEqual([
    ["invalid.ckl", "invalid"],
    ["malformed.ckl", "malformed"],
    ["huge.ckl", "too-large"],
  ]);
});

const unexpectedValidationError = () => {
  throw new Error("Schema validation failed with status -2 and no error.");
};

test("commit skips an XCCDF result whose validation fails unexpectedly and imports the rest", async () => {
  const files = ["broken.xml", "good.xml"];
  const { analysisId } = makeSession(...files);
  validateXml
    .mockImplementationOnce(unexpectedValidationError)
    .mockReturnValueOnce({ valid: true, errors: [] });
  const { default: commit } = await import("~/server/api/import/results/commit.post");
  const assignments = files.map((fileId) => ({ fileId, systemId: 7 }));

  await expect(commit({ body: { analysisId, assignments } } as never)).resolves.toMatchObject({
    status: "complete",
    filesWritten: 1,
    skippedFiles: ["broken.xml"],
  });
  expect(importXccdf).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledWith({
    service: "SchemaValidation",
    message: expect.stringMatching(/^Unable to validate broken\.xml: .*status -2/),
  });
});

test("results upload skips an XCCDF result whose validation fails unexpectedly and imports the rest", async () => {
  parseUpload.mockImplementation((_options, _request, callback) => {
    const files = ["broken.xml", "good.xml"].map((name) => {
      const filepath = join(root, `upload-${name}`);
      fs.writeFileSync(filepath, "<Benchmark/>");
      return { filepath, originalFilename: name };
    });
    callback(null, { BoundaryId: ["1"], SystemId: ["7"] }, { files });
  });
  validateXml
    .mockImplementationOnce(unexpectedValidationError)
    .mockReturnValueOnce({ valid: true, errors: [] });
  const { default: upload } = await import("~/server/api/import/results.post");

  await expect(upload(event as never)).resolves.toEqual({ success: true });
  expect(importXccdf).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledWith({
    service: "SchemaValidation",
    message: expect.stringMatching(/^Unable to validate broken\.xml: /),
  });
});

test("distinguishes an active commit from one that failed after writing may have begun", async () => {
  const { analysisId, uploadsDir } = makeSession("scan.ckl");
  const { default: commit } = await import("~/server/api/import/results/commit.post");
  const request = (statusOnly: boolean) => commit({ body: { analysisId, statusOnly } } as never);
  const failure = new Error("import failed");
  const { promise, resolve } = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  importChecklist.mockImplementation(async () => {
    started.resolve();
    await promise;
    throw failure;
  });

  const result = request(false).catch((error) => error);
  await started.promise;
  const status = await request(true);
  resolve();
  expect(await result).toBe(failure);
  expect(status).toEqual({ status: "processing" });
  await expect(request(true)).resolves.toMatchObject({ status: "failed", success: false });
  expect(update).not.toHaveBeenCalled();
  expect(fs.existsSync(uploadsDir)).toBe(false);
});
