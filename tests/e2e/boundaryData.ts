import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { expect, type Page } from "@playwright/test";
import { pageRequest } from "./pageRequest";

const BENCHMARK_FOLDER = fileURLToPath(new URL("./fixtures/stig-library", import.meta.url));
const LIBRARY_FILENAME_STEM = "tir-e2e-fixture-library";
const LIBRARY_LABEL = "TEST FIXTURE - not for real use";
// TIR reuses a stored STIG by its XML filename, so a DISA name would be shared with a real library.
const STORED_NAME_PREFIX = "TIR_E2E_";
const FIRST_START_WAIT_MS = 9 * 60 * 1000;
const LIBRARY_IMPORT_WAIT_MS = 2 * 60 * 1000;

type Request = ReturnType<typeof pageRequest>;
type RmfVersion = { id: number; version: string };
type StigLibrary = { id: number; filename: string; revisionLabel: string | null };
type ImportJob = {
  status: string;
  error: string | null;
  result: { failedStigs: string[] } | null;
  stigLibraryId: number | null;
};

async function json<T>(request: Request, url: string): Promise<T> {
  const response = await request(url);
  expect(response.status, `GET ${url}`).toBe(200);
  return response.body as T;
}

const benchmarkFiles = () =>
  readdirSync(BENCHMARK_FOLDER)
    .filter((name) => name.endsWith(".xml"))
    .sort();

function libraryFilename() {
  const hash = createHash("sha256");
  for (const benchmark of benchmarkFiles()) {
    hash.update(benchmark).update(readFileSync(path.join(BENCHMARK_FOLDER, benchmark)));
  }
  return `${LIBRARY_FILENAME_STEM}-${hash.digest("hex").slice(0, 12)}.zip`;
}

export async function fixtureLibraryZip() {
  const library = new JSZip();
  for (const benchmark of benchmarkFiles()) {
    const stig = new JSZip();
    stig.file(
      `${STORED_NAME_PREFIX}${benchmark}`,
      readFileSync(path.join(BENCHMARK_FOLDER, benchmark)),
    );
    library.file(
      benchmark.replace("_Manual-xccdf.xml", ".zip"),
      await stig.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
    );
  }
  return library.generateAsync({ type: "nodebuffer" });
}

const tusMetadata = (fields: Record<string, string>) =>
  Object.entries(fields)
    .map(([key, value]) => `${key} ${Buffer.from(value).toString("base64")}`)
    .join(",");

const isFixtureLibrary = ({ filename }: StigLibrary) => filename.startsWith(LIBRARY_FILENAME_STEM);

const importedCleanly = ({ filename, revisionLabel }: StigLibrary) =>
  filename === libraryFilename() && revisionLabel === LIBRARY_LABEL;

const findFixtureLibrary = async (admin: Request) =>
  (await json<StigLibrary[]>(admin, "/api/stigLibrary")).find(importedCleanly);

async function createImportJob(admin: Request, deadline: number) {
  for (;;) {
    if (await findFixtureLibrary(admin)) return undefined;
    const job = await admin("/api/stigLibrary/jobs", {
      method: "POST",
      json: { filename: libraryFilename() },
    });
    if (job.status === 200) return job.body.jobId as string;

    const busy = job.status >= 500 || job.status === 409;
    expect(
      busy && Date.now() < deadline,
      `create the library import job: ${job.status} ${JSON.stringify(job.body)}`,
    ).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
}

async function uploadFixtureLibrary(admin: Request, firstStartDeadline: number) {
  const jobId = await createImportJob(admin, firstStartDeadline);
  if (!jobId) return undefined;
  const zip = await fixtureLibraryZip();

  const created = await admin("/api/uploads", {
    method: "POST",
    headers: {
      "Tus-Resumable": "1.0.0",
      "Upload-Length": String(zip.length),
      "Upload-Metadata": tusMetadata({ filename: libraryFilename(), jobId }),
    },
  });
  expect(created.status, "start the upload").toBe(201);
  const patched = await admin(created.location!, {
    method: "PATCH",
    headers: {
      "Tus-Resumable": "1.0.0",
      "Upload-Offset": "0",
      "Content-Type": "application/offset+octet-stream",
    },
    base64Body: zip.toString("base64"),
  });
  expect(patched.status, "send the upload").toBe(204);

  const jobUrl = `/api/stigLibrary/jobs/${jobId}`;
  await expect
    .poll(
      async () => {
        const { status, error } = await json<ImportJob>(admin, jobUrl);
        expect(status, `the library import: ${error}`).not.toBe("error");
        return status;
      },
      { timeout: LIBRARY_IMPORT_WAIT_MS, intervals: [2_000] },
    )
    .toBe("done");
  const { result, stigLibraryId } = await json<ImportJob>(admin, jobUrl);
  if (result?.failedStigs.length) {
    const deleted = await admin(`/api/stigLibrary/${stigLibraryId}`, { method: "DELETE" });
    expect.soft(deleted.status, "delete the library that failed to import").toBe(200);
  }
  expect(result?.failedStigs, "benchmarks that failed to import").toEqual([]);

  const labelled = await admin(`/api/stigLibrary/${stigLibraryId}/label`, {
    method: "PUT",
    json: { label: LIBRARY_LABEL },
  });
  expect(labelled.status, "label the fixture STIG library").toBe(200);
}

async function removeUnusableFixtureLibraries(admin: Request) {
  const libraries = await json<StigLibrary[]>(admin, "/api/stigLibrary");
  const unusable = libraries.filter(
    (library) => isFixtureLibrary(library) && !importedCleanly(library),
  );
  for (const { id, filename } of unusable) {
    const deleted = await admin(`/api/stigLibrary/${id}`, { method: "DELETE" });
    expect(
      deleted.status,
      `delete the unusable fixture library ${filename}: ${JSON.stringify(deleted.body)}`,
    ).toBe(200);
  }
}

async function ensureFixtureLibrary(admin: Request, firstStartDeadline: number) {
  await removeUnusableFixtureLibraries(admin);
  if (!(await findFixtureLibrary(admin))) await uploadFixtureLibrary(admin, firstStartDeadline);

  const library = await findFixtureLibrary(admin);
  expect(library, "the fixture STIG library").toBeDefined();
  return library!;
}

async function waitForRmfVersion(admin: Request, version: string, deadline: number) {
  let found: RmfVersion | undefined;
  await expect
    .poll(
      async () => {
        const versions = await json<RmfVersion[]>(admin, "/api/boundaries/listRMFVersions");
        found = versions.find((candidate) => candidate.version === version);
        return Boolean(found);
      },
      {
        message: `the instance offers RMF version ${version}`,
        timeout: deadline - Date.now(),
        intervals: [5_000],
      },
    )
    .toBe(true);
  return found!;
}

export async function ensureBoundaryPrerequisites(adminPage: Page) {
  const admin = pageRequest(adminPage);
  const firstStartDeadline = Date.now() + FIRST_START_WAIT_MS;
  const policyDocument = await waitForRmfVersion(admin, "5", firstStartDeadline);
  const library = await ensureFixtureLibrary(admin, firstStartDeadline);
  return { PolicyDocumentId: policyDocument.id, StigLibraryId: library.id };
}
