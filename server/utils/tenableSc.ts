import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as yauzl from "yauzl";
import { MAX_IMPORT_FILE_BYTES } from "./constants";

export type TenableScErrorKind =
  | "not-configured"
  | "unreachable"
  | "timeout"
  | "tls"
  | "refused"
  | "not-downloadable"
  | "too-large"
  | "bad-response";

export class TenableScError extends Error {
  constructor(
    readonly kind: TenableScErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "TenableScError";
  }
}

export type TenableScResult = {
  id: string;
  name: string;
  status: string;
  importStatus: string | null;
  downloadable: boolean;
  finishTime: string | null;
  repository: string | null;
  owner: string | null;
  scannedIPs: number | null;
  totalIPs: number | null;
};

type Settings = {
  base: URL;
  apiKey: string;
  secrets: string[];
  ca?: Buffer;
  insecure: boolean;
};

type CallOptions = {
  method?: "GET" | "POST";
  body?: unknown;
  timeoutMs?: number;
};

const JSON_LIMIT_BYTES = 20 * 1024 * 1024;
const CHECK_TIMEOUT_MS = 15_000;
const LIST_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const RESULT_FIELDS = [
  "id",
  "name",
  "description",
  "status",
  "importStatus",
  "downloadAvailable",
  "downloadFormat",
  "repository",
  "owner",
  "createdTime",
  "startTime",
  "finishTime",
  "totalIPs",
  "scannedIPs",
];
const TLS_ERROR_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_UNTRUSTED",
  "CERT_REJECTED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "EPROTO",
]);

export function tenableScConfigured(): boolean {
  const { TENABLE_SC_URL, TENABLE_SC_ACCESS_KEY, TENABLE_SC_SECRET_KEY } = process.env;
  return Boolean(TENABLE_SC_URL && TENABLE_SC_ACCESS_KEY && TENABLE_SC_SECRET_KEY);
}

export async function checkTenableSc(): Promise<{ version: string }> {
  const settings = readSettings();
  const info = await callJson(settings, "system", { timeoutMs: CHECK_TIMEOUT_MS });
  if (typeof info?.version !== "string" || !info.version) {
    throw new TenableScError(
      "refused",
      "Tenable.sc answered without a version, so it did not accept the API keys.",
    );
  }
  return { version: info.version };
}

export async function listTenableScResults(days = 30): Promise<TenableScResult[]> {
  const settings = readSettings();
  const endTime = Math.floor(Date.now() / 1000);
  const startTime = endTime - Math.round(days * 86400);
  const query = `fields=${RESULT_FIELDS.join(",")}&startTime=${startTime}&endTime=${endTime}`;
  const response = await callJson(settings, `scanResult?${query}`, { timeoutMs: LIST_TIMEOUT_MS });
  if (!Array.isArray(response?.usable)) {
    throw new TenableScError("bad-response", "Tenable.sc answered without a list of scan results.");
  }
  return response.usable.map(normaliseResult);
}

export async function getTenableScResult(id: string): Promise<TenableScResult> {
  const settings = readSettings();
  const query = `fields=${RESULT_FIELDS.join(",")}`;
  const response = await callJson(settings, `scanResult/${scanResultPath(id)}?${query}`, {
    timeoutMs: CHECK_TIMEOUT_MS,
  });
  if (!response || typeof response !== "object") {
    throw new TenableScError("bad-response", `Tenable.sc answered without scan result ${id}.`);
  }
  return normaliseResult(response);
}

export async function downloadTenableScResult(id: string, filePath: string): Promise<void> {
  const settings = readSettings();
  const partPath = `${filePath}.download`;
  try {
    const response = await send(settings, `scanResult/${scanResultPath(id)}/download`, {
      method: "POST",
      body: { downloadType: "v2" },
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    });
    if (!isSuccess(response.statusCode)) {
      const reply = await readLimited(response, JSON_LIMIT_BYTES).catch(() => Buffer.alloc(0));
      throw statusError(settings, response.statusCode, reply, "not-downloadable");
    }
    await saveLimited(response, partPath, MAX_IMPORT_FILE_BYTES, "The download from Tenable.sc");
    await unpackNessus(settings, partPath, filePath);
  } finally {
    fs.rmSync(partPath, { force: true });
  }
}

function readSettings(): Settings {
  const url = process.env.TENABLE_SC_URL?.trim();
  const accessKey = process.env.TENABLE_SC_ACCESS_KEY?.trim();
  const secretKey = process.env.TENABLE_SC_SECRET_KEY?.trim();
  if (!url || !accessKey || !secretKey) {
    throw new TenableScError("not-configured", "Tenable.sc is not configured.");
  }
  if (/[;\s]/.test(accessKey + secretKey)) {
    throw new TenableScError(
      "not-configured",
      "TENABLE_SC_ACCESS_KEY and TENABLE_SC_SECRET_KEY must not contain spaces or semicolons.",
    );
  }

  let base: URL;
  try {
    base = new URL(url.endsWith("/") ? url : `${url}/`);
  } catch {
    throw new TenableScError("not-configured", "TENABLE_SC_URL is not a valid address.");
  }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) {
    throw new TenableScError(
      "not-configured",
      "TENABLE_SC_URL must be an http or https address without a user name or password.",
    );
  }

  const caFile = process.env.TENABLE_SC_CA_FILE?.trim();
  let ca: Buffer | undefined;
  if (caFile) {
    try {
      ca = fs.readFileSync(caFile);
    } catch {
      throw new TenableScError("not-configured", "The file in TENABLE_SC_CA_FILE cannot be read.");
    }
  }

  return {
    base,
    apiKey: `accesskey=${accessKey}; secretkey=${secretKey};`,
    secrets: [accessKey, secretKey],
    ca,
    insecure: process.env.TENABLE_SC_INSECURE === "true",
  };
}

function scanResultPath(id: string): string {
  if (!/^\d+$/.test(id)) {
    throw new TenableScError("bad-response", "A scan result id is a number.");
  }
  return id;
}

function send(
  settings: Settings,
  resource: string,
  { method = "GET", body, timeoutMs = CHECK_TIMEOUT_MS }: CallOptions,
): Promise<http.IncomingMessage> {
  const target = new URL(`rest/${resource}`, settings.base);
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const headers: Record<string, string | number> = {
    "x-apikey": settings.apiKey,
    accept: "application/json, application/octet-stream, application/zip, */*",
  };
  if (payload) {
    headers["content-type"] = "application/json";
    headers["content-length"] = payload.length;
  }
  const transport = target.protocol === "https:" ? https : http;
  const tlsOptions =
    target.protocol === "https:" ? { ca: settings.ca, rejectUnauthorized: !settings.insecure } : {};

  return new Promise((resolve, reject) => {
    const request = transport.request(target, { method, headers, ...tlsOptions });
    let answer: http.IncomingMessage | undefined;
    const timer = setTimeout(() => {
      const seconds = Math.round(timeoutMs / 1000);
      const error = new TenableScError(
        "timeout",
        `Tenable.sc at ${target.host} did not answer within ${seconds} seconds.`,
      );
      (answer ?? request).destroy(error);
    }, timeoutMs);
    request.on("error", (error) => {
      clearTimeout(timer);
      reject(connectionError(error, target.host));
    });
    request.on("response", (response) => {
      answer = response;
      response.on("close", () => clearTimeout(timer));
      if (isRedirect(response.statusCode)) {
        response.resume();
        reject(redirectError(response, target));
        return;
      }
      resolve(response);
    });
    request.end(payload);
  });
}

async function callJson(settings: Settings, resource: string, options: CallOptions) {
  const response = await send(settings, resource, options);
  const reply = await readLimited(response, JSON_LIMIT_BYTES);
  if (!isSuccess(response.statusCode)) {
    throw statusError(settings, response.statusCode, reply, "bad-response");
  }
  const envelope = parseEnvelope(reply);
  if (!envelope) {
    throw new TenableScError(
      "bad-response",
      "Tenable.sc answered with something other than JSON. Check that TENABLE_SC_URL is the Tenable.sc address.",
    );
  }
  if (envelope.error_code && envelope.error_code !== 0) {
    throw new TenableScError(
      "bad-response",
      `Tenable.sc reported an error: ${scrub(settings, String(envelope.error_msg ?? ""))}`,
    );
  }
  return envelope.response;
}

function statusError(
  settings: Settings,
  status = 0,
  reply: Buffer,
  otherwise: "not-downloadable" | "bad-response",
) {
  const envelope = parseEnvelope(reply);
  const detail = envelope?.error_msg ? `: ${scrub(settings, String(envelope.error_msg))}` : "";
  if (status === 400 || status === 401) {
    return new TenableScError(
      "refused",
      `Tenable.sc refused the request (HTTP ${status}${detail}). Check the API keys and the permissions of their user.`,
    );
  }
  if (otherwise === "not-downloadable") {
    return new TenableScError(
      "not-downloadable",
      `Tenable.sc did not hand out the file (HTTP ${status}${detail}).`,
    );
  }
  return new TenableScError("bad-response", `Tenable.sc answered HTTP ${status}${detail}.`);
}

function connectionError(error: Error & { code?: string }, host: string) {
  if (error instanceof TenableScError) {
    return error;
  }
  const code = error.code ?? "";
  if (TLS_ERROR_CODES.has(code) || code.startsWith("ERR_SSL") || code.startsWith("ERR_TLS")) {
    return new TenableScError(
      "tls",
      `The TLS connection to Tenable.sc at ${host} failed (${code}). Set TENABLE_SC_CA_FILE to the CA that signed its certificate.`,
    );
  }
  return new TenableScError(
    "unreachable",
    `Tenable.sc at ${host} cannot be reached (${code || error.message}).`,
  );
}

function redirectError(response: http.IncomingMessage, target: URL) {
  const next = URL.canParse(response.headers.location ?? "", target)
    ? new URL(response.headers.location ?? "", target)
    : null;
  const location = !next ? "another address" : `${next.protocol}//${next.host}`;
  return new TenableScError(
    "bad-response",
    `Tenable.sc redirected to ${location}. Redirects are not followed, set TENABLE_SC_URL to the final address.`,
  );
}

function isSuccess(status = 0) {
  return status >= 200 && status < 300;
}

function isRedirect(status = 0) {
  return status >= 300 && status < 400;
}

function parseEnvelope(reply: Buffer): Record<string, any> | null {
  try {
    const parsed = JSON.parse(reply.toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function scrub(settings: Settings, text: string) {
  return settings.secrets.reduce((clean, secret) => clean.split(secret).join("[hidden]"), text);
}

function sizeLimit(maxBytes: number, label: string) {
  let total = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      total += chunk.length;
      if (total > maxBytes) {
        callback(
          new TenableScError(
            "too-large",
            `${label} is larger than the ${maxBytes / 1024 / 1024} MB limit.`,
          ),
        );
        return;
      }
      callback(null, chunk);
    },
  });
}

async function readLimited(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  await pipeline(stream, sizeLimit(maxBytes, "The answer from Tenable.sc"), async (source) => {
    for await (const chunk of source) {
      chunks.push(chunk);
    }
  });
  return Buffer.concat(chunks);
}

function saveLimited(stream: Readable, filePath: string, maxBytes: number, label: string) {
  return pipeline(stream, sizeLimit(maxBytes, label), fs.createWriteStream(filePath));
}

async function unpackNessus(settings: Settings, downloadPath: string, filePath: string) {
  const head = Buffer.alloc(64);
  const fd = fs.openSync(downloadPath, "r");
  const length = fs.readSync(fd, head, 0, head.length, 0);
  fs.closeSync(fd);

  if (length >= 4 && head.readUInt32LE(0) === 0x04034b50) {
    await extractSingleNessus(downloadPath, filePath);
    return;
  }
  if (head.subarray(0, length).toString("utf8").trimStart().startsWith("{")) {
    const envelope = parseEnvelope(fs.readFileSync(downloadPath));
    const detail = envelope?.error_msg ? `: ${scrub(settings, String(envelope.error_msg))}` : "";
    throw new TenableScError("not-downloadable", `Tenable.sc did not hand out the file${detail}.`);
  }
  fs.renameSync(downloadPath, filePath);
}

async function extractSingleNessus(zipPath: string, filePath: string) {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(
      zipPath,
      { lazyEntries: true, autoClose: false },
      (error: Error | null, zipfile?: yauzl.ZipFile) =>
        error || !zipfile ? reject(error) : resolve(zipfile),
    );
  }).catch(() => {
    throw new TenableScError("bad-response", "The zip from Tenable.sc cannot be opened.");
  });

  try {
    const entries = await new Promise<yauzl.Entry[]>((resolve, reject) => {
      const found: yauzl.Entry[] = [];
      zip.on("entry", (entry: yauzl.Entry) => {
        if (path.extname(entry.fileName).toLowerCase() === ".nessus") {
          found.push(entry);
        }
        zip.readEntry();
      });
      zip.on("end", () => resolve(found));
      zip.on("error", reject);
      zip.readEntry();
    });
    if (entries.length !== 1) {
      throw new TenableScError(
        "bad-response",
        `The zip from Tenable.sc holds ${entries.length} .nessus files, one was expected.`,
      );
    }
    const [entry] = entries;
    const label = "The .nessus file in the download";
    if (entry.uncompressedSize > MAX_IMPORT_FILE_BYTES) {
      throw new TenableScError(
        "too-large",
        `${label} is larger than the ${MAX_IMPORT_FILE_BYTES / 1024 / 1024} MB limit.`,
      );
    }
    const stream = await new Promise<Readable>((resolve, reject) => {
      zip.openReadStream(entry, (error: Error | null, readStream?: Readable) =>
        error || !readStream ? reject(error) : resolve(readStream),
      );
    });
    await saveLimited(stream, filePath, MAX_IMPORT_FILE_BYTES, label);
  } finally {
    zip.close();
  }
}

function normaliseResult(row: Record<string, any>): TenableScResult {
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    status: String(row.status ?? ""),
    importStatus: row.importStatus ? String(row.importStatus) : null,
    downloadable: String(row.downloadAvailable) === "true",
    finishTime: epochToIso(row.finishTime),
    repository: row.repository?.name ? String(row.repository.name) : null,
    owner: row.owner?.username ? String(row.owner.username) : null,
    scannedIPs: toCount(row.scannedIPs),
    totalIPs: toCount(row.totalIPs),
  };
}

function epochToIso(value: unknown): string | null {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  return new Date(seconds * 1000).toISOString();
}

function toCount(value: unknown): number | null {
  const count = Number(value);
  return value === undefined || value === null || value === "" || !Number.isFinite(count)
    ? null
    : count;
}
