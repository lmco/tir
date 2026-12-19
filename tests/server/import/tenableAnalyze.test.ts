import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import {
  ACCESS_KEY,
  SECRET_KEY,
  credentialedNessus,
  scanRow,
  startTenableSc,
  zipOf,
} from "../helpers/tenableScServer";

const { findAll, parseUpload, userCheck } = vi.hoisted(() => ({
  findAll: vi.fn(),
  parseUpload: vi.fn(),
  userCheck: vi.fn(),
}));
vi.mock("~/db/models", () => ({ System: { findAll } }));
vi.mock("formidable", () => ({
  default: (options: unknown) => ({ parse: parseUpload.bind(null, options) }),
  errors: {},
}));

const NESSUS = credentialedNessus(["matched-host", "new-host"]);
let sc: Awaited<ReturnType<typeof startTenableSc>>;
let root: string;

const importSessions = () => {
  const imports = join(root, "imports");
  return fs.existsSync(imports) ? fs.readdirSync(imports) : [];
};

const request = (body: unknown, query: Record<string, unknown> = {}) =>
  ({ body, query, node: { req: {} } }) as never;

beforeAll(async () => {
  sc = await startTenableSc({
    scans: {
      121: scanRow("121", "scan"),
      123: scanRow("123", "Running", { status: "Running", downloadAvailable: "false" }),
    },
    downloads: {
      121: async () => ({ status: 200, body: await zipOf({ "121.nessus": NESSUS }) }),
    },
  });
});

afterAll(async () => {
  await sc.close();
});

beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "tenable-analyze-test-"));
  sc.seen.length = 0;
  process.env.TENABLE_SC_URL = sc.url;
  process.env.TENABLE_SC_ACCESS_KEY = ACCESS_KEY;
  process.env.TENABLE_SC_SECRET_KEY = SECRET_KEY;
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("logger", { info: vi.fn(), warning: vi.fn(), error: vi.fn() });
  vi.stubGlobal("useRuntimeConfig", () => ({ temp_folder: root }));
  vi.stubGlobal("userCheck", userCheck);
  vi.stubGlobal("readBody", (event: { body: unknown }) => Promise.resolve(event.body));
  vi.stubGlobal("getQuery", (event: { query: unknown }) => event.query);
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
  userCheck.mockResolvedValue({ BoundaryRoleId: 1, user: { id: 42 } });
  findAll.mockResolvedValue([{ id: 7, hostName: "matched-host" }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
  for (const name of ["URL", "ACCESS_KEY", "SECRET_KEY"]) {
    delete process.env[`TENABLE_SC_${name}`];
  }
});

const routes = async () => ({
  analyze: (await import("~/server/api/tenable/analyze.post")).default,
  list: (await import("~/server/api/tenable/scanResults.get")).default,
  status: (await import("~/server/api/tenable/status.get")).default,
});

test.each([
  ["a Reviewer", { BoundaryRoleId: 4, user: { id: 42 } }, 403],
  ["a non-member", { BoundaryRoleId: null, user: { id: 42 } }, 403],
])("%s is refused by every route before Tenable.sc is called", async (_who, check, code) => {
  userCheck.mockResolvedValue(check);
  const { analyze, list, status } = await routes();
  const query = { boundaryId: "1" };

  await expect(analyze(request({ boundaryId: 1, scanResultId: "121" }))).rejects.toMatchObject({
    statusCode: code,
  });
  await expect(list(request(undefined, query))).rejects.toMatchObject({ statusCode: code });
  await expect(status(request(undefined, query))).rejects.toMatchObject({ statusCode: code });
  expect(userCheck).toHaveBeenCalledWith(expect.anything(), undefined, "1", undefined);
  expect(sc.seen).toEqual([]);
  expect(importSessions()).toEqual([]);
});

test("a signed-out request is refused before Tenable.sc is called", async () => {
  userCheck.mockRejectedValue(Object.assign(new Error("No Session"), { statusCode: 401 }));
  const { analyze } = await routes();

  await expect(analyze(request({ boundaryId: "x", scanResultId: "121" }))).rejects.toMatchObject({
    statusCode: 401,
  });
  expect(sc.seen).toEqual([]);
});

test("unset settings are refused without an outbound call", async () => {
  delete process.env.TENABLE_SC_URL;
  const { analyze, list, status } = await routes();
  const query = { boundaryId: "1" };

  await expect(status(request(undefined, query))).resolves.toEqual({ configured: false });
  await expect(list(request(undefined, query))).rejects.toMatchObject({ statusCode: 503 });
  await expect(analyze(request({ boundaryId: 1, scanResultId: "121" }))).rejects.toMatchObject({
    statusCode: 503,
  });
});

test("status reports the version and the list is normalised", async () => {
  const { list, status } = await routes();
  const query = { boundaryId: "1" };

  await expect(status(request(undefined, query))).resolves.toEqual({
    configured: true,
    reachable: true,
    version: "6.4.0",
  });
  await expect(list(request(undefined, query))).resolves.toEqual([
    expect.objectContaining({ id: "121", downloadable: true, repository: "Repo A" }),
    expect.objectContaining({ id: "123", downloadable: false }),
  ]);
});

test("a scan result that is not downloadable is refused and leaves no import session", async () => {
  const { analyze } = await routes();

  await expect(analyze(request({ boundaryId: 1, scanResultId: "123" }))).rejects.toMatchObject({
    statusCode: 409,
    data: { kind: "not-downloadable" },
  });
  expect(sc.seen.map(({ method }) => method)).toEqual(["GET"]);
  expect(importSessions()).toEqual([]);
});

const storedAnalysis = (analysisId: string) => {
  const analysis = JSON.parse(
    fs.readFileSync(join(root, "imports", analysisId, "analysis.json"), "utf8"),
  );
  const fileIds = new Map(
    analysis.analyzableFiles.map((file: { fileId: string }, index: number) => [file.fileId, index]),
  );
  return JSON.parse(
    JSON.stringify(analysis, (key, value) => {
      if (["analysisId", "createdAt", "path"].includes(key)) return undefined;
      if (key === "fileId") return `file-${fileIds.get(value)}`;
      return value;
    }),
  );
};

test("a Tenable.sc download yields the same analysis as uploading the same .nessus", async () => {
  parseUpload.mockImplementation(({ uploadDir }, _request, callback) => {
    const filepath = join(uploadDir, "upload-temp");
    fs.writeFileSync(filepath, NESSUS);
    callback(
      null,
      { BoundaryId: ["1"] },
      { files: [{ filepath, originalFilename: "scan.nessus" }] },
    );
  });
  const { default: upload } = await import("~/server/api/import/analyze.post");
  const { analyze } = await routes();

  const uploaded = await upload(request(undefined));
  const fetched = await analyze(request({ boundaryId: "1", scanResultId: "121" }));

  const withoutIds = (result: Record<string, unknown>) =>
    JSON.parse(JSON.stringify(result).replace(/"fileId":"[^"]+"/g, '"fileId":"x"'));
  expect(withoutIds({ ...fetched, analysisId: "x" })).toEqual(
    withoutIds({ ...uploaded, analysisId: "x" }),
  );
  expect(fetched).toMatchObject({
    filesDiscovered: 1,
    autoMatched: [expect.objectContaining({ systemId: 7, hostName: "matched-host" })],
    needsInput: [
      { folder: "scan.nessus - Nessus", files: [expect.objectContaining({ name: "new-host" })] },
    ],
  });
  expect(storedAnalysis(fetched.analysisId)).toEqual(storedAnalysis(uploaded.analysisId));
  expect(storedAnalysis(fetched.analysisId)).toMatchObject({
    boundaryId: "1",
    uploadedByUserId: 42,
  });
});
