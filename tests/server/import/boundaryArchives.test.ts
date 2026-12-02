import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import JSZip from "jszip";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { buildCklString, openZip, findOne } = vi.hoisted(() => ({
  buildCklString: vi.fn(),
  openZip: vi.fn(),
  findOne: vi.fn(),
}));

vi.mock("~/db/models", () => ({ Boundary: { findOne }, Boundary_User: {}, System: {} }));
vi.mock("~/db/models/system", () => ({ System: {} }));
vi.mock("~/db/models/stig", () => ({ Stig: {} }));
vi.mock("~/db/models/stigData", () => ({ StigData: {} }));
vi.mock("~/db/models/stigOverride", () => ({ StigOverride: {} }));
vi.mock("~/server/utils/checklist", () => ({ buildCklString }));
vi.mock("yauzl", () => ({ open: openZip }));
vi.mock("formidable", () => ({
  default: ({ uploadDir }: { uploadDir: string }) => ({
    parse: (_req: unknown, callback: Function) => {
      const filepath = join(uploadDir, "upload");
      fs.writeFileSync(filepath, "staged zip");
      callback(null, {}, { files: [{ filepath, originalFilename: "same.zip" }] });
    },
  }),
}));

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "boundary-archive-test-"));
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("useRuntimeConfig", () => ({ temp_folder: root }));
  vi.stubGlobal("userCheck", async () => ({ BoundaryRoleId: 1 }));
  vi.stubGlobal("getQuery", (event: { query: unknown }) => event.query);
  vi.stubGlobal("setResponseHeader", vi.fn());
  vi.stubGlobal(
    "createError",
    ({ statusMessage }: { statusMessage: string }) => new Error(statusMessage),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

test("concurrent exports preserve both same-name systems and remove their request directories", async () => {
  findOne.mockResolvedValue({
    name: "boundary",
    Systems: [
      { id: 1, name: "../same" },
      { id: 2, name: "../same" },
    ],
  });
  buildCklString.mockImplementation(async (id) => String(id));
  const bothResponses = Promise.withResolvers<void>();
  let responseCount = 0;
  const holdUntilBothRespond = async () => {
    if (++responseCount === 2) bothResponses.resolve();
    await bothResponses.promise;
    expect(fs.readdirSync(root)).toHaveLength(2);
  };

  const { default: exportArchive } = await import("~/server/api/boundaries/ckl2.get");
  const request = async (groupValue: string) => {
    const chunks: Buffer[] = [];
    let held: Promise<void> | undefined;
    const res = new Writable({
      write(chunk, _encoding, done) {
        held ??= holdUntilBothRespond();
        held.then(() => {
          chunks.push(chunk);
          done();
        }, done);
      },
    });
    await exportArchive({ query: { BoundaryId: "1", groupValue }, node: { res } } as never);
    return JSZip.loadAsync(Buffer.concat(chunks));
  };
  for (const result of await Promise.all([request("system"), request("host")])) {
    const files = Object.values(result.files).filter((file) => !file.dir);
    expect(files.map(({ name }) => name).sort()).toEqual([
      "__same-1/__same.ckl",
      "__same-2/__same.ckl",
    ]);
    expect(await Promise.all(files.map((file) => file.async("string")))).toEqual(["1", "2"]);
  }
  expect(fs.readdirSync(root)).toEqual([]);
});

test("concurrent boundary imports close failed archives and preserve the pipeline error", async () => {
  const close = vi.fn(() => {
    throw new Error("close error");
  });
  const directories: string[] = [];
  openZip.mockImplementation((source: string, _options: unknown, callback: Function) => {
    directories.push(dirname(source));
    const zip = Object.assign(new EventEmitter(), {
      close,
      readEntry: () => zip.emit("entry", { fileName: "boundary.json" }),
      openReadStream: (_entry: unknown, done: Function) => {
        const stream = new Readable({
          read() {
            this.destroy(new Error("pipeline error"));
          },
        });
        done(null, stream);
      },
    });
    callback(null, zip);
  });

  const { default: importArchive } = await import("~/server/api/boundaries/import.post");
  const request = { query: { id: "1" }, node: { req: {} } } as never;
  const outcomes = await Promise.allSettled([importArchive(request), importArchive(request)]);
  for (const outcome of outcomes) {
    expect(outcome).toMatchObject({
      status: "rejected",
      reason: { message: expect.stringContaining("pipeline error") },
    });
  }
  expect(new Set(directories).size).toBe(2);
  expect(close).toHaveBeenCalledTimes(2);
  expect(fs.readdirSync(root)).toEqual([]);
});
