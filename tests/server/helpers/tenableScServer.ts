import * as http from "node:http";
import type { AddressInfo } from "node:net";
import JSZip from "jszip";

export const ACCESS_KEY = "access0123456789abcdef";
export const SECRET_KEY = "secret0123456789abcdef";

export type SeenRequest = { method: string; url: string; apiKey: string; body: string };

type Reply = { status: number; body: Buffer | string | object; headers?: Record<string, string> };

const envelope = (response: unknown, errorCode = 0, errorMsg = "") => ({
  type: "regular",
  response,
  error_code: errorCode,
  error_msg: errorMsg,
  warnings: [],
  timestamp: 1407249641,
});

export const scanRow = (id: string, name: string, changes: Record<string, unknown> = {}) => ({
  id,
  name,
  description: "",
  status: "Completed",
  importStatus: "Finished",
  downloadAvailable: "true",
  downloadFormat: "v2",
  repository: { id: "38", name: "Repo A", description: "", type: "Local", dataFormat: "IPv4" },
  owner: { id: "1", username: "scanner", firstname: "S", lastname: "U" },
  createdTime: "1700000000",
  startTime: "1700000000",
  finishTime: "1700003600",
  totalIPs: "3",
  scannedIPs: "2",
  ...changes,
});

export const zipOf = (files: Record<string, string>) => {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) {
    zip.file(name, content);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
};

export async function startTenableSc(options: {
  scans: Record<string, Record<string, unknown>>;
  downloads: Record<string, () => Promise<Reply> | Reply>;
}) {
  const seen: SeenRequest[] = [];
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const apiKey = String(request.headers["x-apikey"] ?? "");
    const url = request.url ?? "";
    seen.push({
      method: request.method ?? "",
      url,
      apiKey,
      body: Buffer.concat(chunks).toString(),
    });

    const reply = await route(request.method ?? "", url, apiKey, options);
    const body =
      Buffer.isBuffer(reply.body) || typeof reply.body === "string"
        ? reply.body
        : JSON.stringify(reply.body);
    response.writeHead(reply.status, reply.headers ?? { "content-type": "application/json" });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function route(
  method: string,
  url: string,
  apiKey: string,
  { scans, downloads }: Parameters<typeof startTenableSc>[0],
): Promise<Reply> | Reply {
  const path = url.split("?")[0];
  const authorized = apiKey === `accesskey=${ACCESS_KEY}; secretkey=${SECRET_KEY};`;
  if (method === "GET" && path === "/rest/system") {
    return { status: 200, body: envelope(authorized ? { version: "6.4.0" } : { buildID: "x" }) };
  }
  if (!authorized) {
    return { status: 400, body: envelope("", 74, `Invalid API Key. ${apiKey}`) };
  }
  if (method === "GET" && path === "/rest/scanResult") {
    const rows = Object.values(scans);
    return { status: 200, body: envelope({ usable: rows, manageable: rows }) };
  }
  const one = path.match(/^\/rest\/scanResult\/(\d+)$/);
  if (method === "GET" && one && scans[one[1]]) {
    return { status: 200, body: envelope(scans[one[1]]) };
  }
  const download = path.match(/^\/rest\/scanResult\/(\d+)\/download$/);
  if (method === "POST" && download && downloads[download[1]]) {
    return downloads[download[1]]();
  }
  return { status: 403, body: envelope("", 143, "Scan Result does not exist.") };
}

export const credentialedNessus = (hosts: string[]) =>
  "<NessusClientData_v2><Report>" +
  hosts
    .map(
      (host) =>
        `<ReportHost name="${host}"><HostProperties>` +
        `<tag name="Credentialed_Scan">true</tag><tag name="hostname">${host}</tag>` +
        "</HostProperties></ReportHost>",
    )
    .join("") +
  "</Report></NessusClientData_v2>";
