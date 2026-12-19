import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import {
  ACCESS_KEY,
  SECRET_KEY,
  credentialedNessus,
  scanRow,
  startTenableSc,
  zipOf,
} from "../helpers/tenableScServer";
import {
  checkTenableSc,
  downloadTenableScResult,
  getTenableScResult,
  listTenableScResults,
  tenableScConfigured,
  TenableScError,
} from "~/server/utils/tenableSc";

const NESSUS = credentialedNessus(["host-a", "host-b"]);
let sc: Awaited<ReturnType<typeof startTenableSc>>;
let dir: string;
const thrown: unknown[] = [];

const configure = (url: string, access = ACCESS_KEY, secret = SECRET_KEY) => {
  process.env.TENABLE_SC_URL = url;
  process.env.TENABLE_SC_ACCESS_KEY = access;
  process.env.TENABLE_SC_SECRET_KEY = secret;
};

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (caught) => caught,
  );
  thrown.push(error);
  expect(error).toBeInstanceOf(TenableScError);
  return error as TenableScError;
};

beforeAll(async () => {
  sc = await startTenableSc({
    scans: {
      121: scanRow("121", "Zipped"),
      122: scanRow("122", "Bare"),
      123: scanRow("123", "Running", {
        status: "Running",
        importStatus: "No Results",
        downloadAvailable: "false",
        finishTime: "-1",
        scannedIPs: "0",
      }),
    },
    downloads: {
      121: async () => ({
        status: 200,
        body: await zipOf({ "notes.txt": "x", "dir/121.nessus": NESSUS }),
        headers: { "content-type": "application/zip" },
      }),
      122: () => ({
        status: 200,
        body: NESSUS,
        headers: { "content-type": "application/octet-stream" },
      }),
      125: async () => ({
        status: 200,
        body: await zipOf({ "a.nessus": NESSUS, "b.nessus": NESSUS }),
      }),
      126: () => ({ status: 302, body: "", headers: { location: "https://elsewhere.example/x" } }),
    },
  });
});

afterAll(async () => {
  await sc.close();
});

beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), "tenable-sc-test-"));
  configure(sc.url);
  sc.seen.length = 0;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const name of ["URL", "ACCESS_KEY", "SECRET_KEY", "CA_FILE", "INSECURE"]) {
    delete process.env[`TENABLE_SC_${name}`];
  }
});

test("reports whether all three settings are present and refuses calls without them", async () => {
  expect(tenableScConfigured()).toBe(true);
  delete process.env.TENABLE_SC_SECRET_KEY;
  expect(tenableScConfigured()).toBe(false);

  const error = await failure(listTenableScResults());
  expect(error.kind).toBe("not-configured");
  expect(sc.seen).toEqual([]);
});

test("the connection check sends the API key header and returns the version", async () => {
  await expect(checkTenableSc()).resolves.toEqual({ version: "6.4.0" });
  expect(sc.seen).toEqual([
    expect.objectContaining({
      method: "GET",
      url: "/rest/system",
      apiKey: `accesskey=${ACCESS_KEY}; secretkey=${SECRET_KEY};`,
    }),
  ]);
});

test("a refused key is reported as refused by both the check and the list", async () => {
  configure(sc.url, "wrongaccess", "wrongsecret");

  expect((await failure(checkTenableSc())).kind).toBe("refused");
  const listError = await failure(listTenableScResults());
  expect(listError.kind).toBe("refused");
  expect(listError.message).toMatch(/HTTP 400: Invalid API Key/);
});

test("lists the usable scan results normalised", async () => {
  const results = await listTenableScResults(7);

  const query = new URLSearchParams(sc.seen[0].url.split("?")[1]);
  expect(Number(query.get("endTime")) - Number(query.get("startTime"))).toBe(7 * 86400);
  expect(query.get("fields")?.split(",")).toEqual(
    expect.arrayContaining(["downloadAvailable", "finishTime", "repository", "owner"]),
  );
  expect(results).toEqual([
    {
      id: "121",
      name: "Zipped",
      status: "Completed",
      importStatus: "Finished",
      downloadable: true,
      finishTime: "2023-11-14T23:13:20.000Z",
      repository: "Repo A",
      owner: "scanner",
      scannedIPs: 2,
      totalIPs: 3,
    },
    expect.objectContaining({ id: "122", downloadable: true }),
    expect.objectContaining({
      id: "123",
      status: "Running",
      downloadable: false,
      finishTime: null,
      scannedIPs: 0,
    }),
  ]);
});

test("reads one scan result", async () => {
  await expect(getTenableScResult("123")).resolves.toMatchObject({
    id: "123",
    downloadable: false,
    importStatus: "No Results",
  });
});

test("downloads a zip and keeps the one .nessus inside it", async () => {
  const target = join(dir, "scan.nessus");
  await downloadTenableScResult("121", target);

  expect(fs.readFileSync(target, "utf8")).toBe(NESSUS);
  expect(fs.readdirSync(dir)).toEqual(["scan.nessus"]);
  expect(sc.seen[0]).toMatchObject({
    method: "POST",
    url: "/rest/scanResult/121/download",
    body: JSON.stringify({ downloadType: "v2" }),
  });
});

test("downloads a bare .nessus file", async () => {
  const target = join(dir, "scan.nessus");
  await downloadTenableScResult("122", target);

  expect(fs.readFileSync(target, "utf8")).toBe(NESSUS);
  expect(fs.readdirSync(dir)).toEqual(["scan.nessus"]);
});

test("a result that is not handed out is not downloadable and leaves no file", async () => {
  const error = await failure(downloadTenableScResult("123", join(dir, "scan.nessus")));

  expect(error.kind).toBe("not-downloadable");
  expect(error.message).toMatch(/HTTP 403: Scan Result does not exist/);
  expect(fs.readdirSync(dir)).toEqual([]);
});

test("a zip with more than one .nessus file is refused", async () => {
  const error = await failure(downloadTenableScResult("125", join(dir, "scan.nessus")));

  expect(error.message).toMatch(/holds 2 \.nessus files/);
  expect(fs.readdirSync(dir)).toEqual([]);
});

test("a redirect is not followed", async () => {
  const error = await failure(downloadTenableScResult("126", join(dir, "scan.nessus")));

  expect(error.message).toMatch(/redirected to https:\/\/elsewhere\.example/);
  expect(sc.seen).toHaveLength(1);
});

test("an address where nothing listens is reported as unreachable", async () => {
  const closed = http.createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address() as AddressInfo;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  configure(`http://127.0.0.1:${port}`);

  const error = await failure(checkTenableSc());
  expect(error.kind).toBe("unreachable");
  expect(error.message).toContain(`127.0.0.1:${port}`);
  expect(error.message).toContain("ECONNREFUSED");
});

test("a download larger than the limit is stopped", async () => {
  const big = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/octet-stream" });
    const chunk = Buffer.alloc(1024 * 1024, 0x20);
    let sent = 0;
    const pump = () => {
      while (sent < 101) {
        sent++;
        if (!response.write(chunk)) {
          response.once("drain", pump);
          return;
        }
      }
      response.end();
    };
    pump();
  });
  await new Promise<void>((resolve) => big.listen(0, "127.0.0.1", resolve));
  configure(`http://127.0.0.1:${(big.address() as AddressInfo).port}`);

  const error = await failure(downloadTenableScResult("1", join(dir, "scan.nessus")));
  big.closeAllConnections();
  await new Promise<void>((resolve) => big.close(() => resolve()));

  expect(error.kind).toBe("too-large");
  expect(fs.readdirSync(dir)).toEqual([]);
});

test("the keys never appear in an error message", async () => {
  configure(sc.url, "wrongaccess", "wrongsecret");
  await failure(downloadTenableScResult("121", join(dir, "scan.nessus")));

  expect(thrown.length).toBeGreaterThan(5);
  for (const error of thrown) {
    const text = `${(error as Error).message} ${(error as Error).stack}`;
    for (const key of [ACCESS_KEY, SECRET_KEY, "wrongaccess", "wrongsecret"]) {
      expect(text).not.toContain(key);
    }
  }
});
