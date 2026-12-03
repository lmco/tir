import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { open } from "yauzl";
import { ZipFile } from "yazl";
import { zipDirectoryContents } from "~/server/utils/zip";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zip-export-test-"));
  await mkdir(join(root, "source", "host"), { recursive: true });
  await writeFile(join(root, "source", "host", "result.ckl"), "example");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

test("resolves once the archive can be reopened with its expected entry", async () => {
  const archive = join(root, "export.zip");
  await zipDirectoryContents(join(root, "source"), archive);
  const entries = await new Promise<string[]>((resolve, reject) => {
    open(archive, (error, zip) => {
      if (error) return reject(error);
      const names: string[] = [];
      zip.on("entry", (entry) => names.push(entry.fileName));
      zip.on("error", reject);
      zip.on("end", () => resolve(names));
    });
  });
  expect(entries).toEqual(["host/result.ckl"]);
});

test("rejects errors emitted by the ZipFile itself", async () => {
  const error = new Error("ZIP entry failure");
  vi.spyOn(ZipFile.prototype, "addFile").mockImplementation(function (this: ZipFile) {
    queueMicrotask(() => this.emit("error", error));
  });
  await expect(zipDirectoryContents(join(root, "source"), join(root, "export.zip"))).rejects.toBe(
    error,
  );
});
