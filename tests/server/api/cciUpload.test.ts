import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, defineEventHandler, toNodeListener } from "h3";
import { expect, test, vi } from "vitest";

vi.mock("~/server/utils/permissionCheck", () => ({ requireAdmin: () => Promise.resolve({}) }));
vi.mock("~/server/utils/cci", () => ({
  verifyCciList: (bytes: Buffer) => ({ error: bytes.toString() !== "<cci_list/>" }),
  importCciList: () => Promise.resolve({ success: true }),
}));

test("CCI uploads end the HTTP stream and clean up on success and refusal", async () => {
  const folder = mkdtempSync(join(tmpdir(), "tir-cci-test-"));
  vi.stubEnv(process.platform === "win32" ? "TEMP" : "TMPDIR", folder);
  vi.stubGlobal("defineEventHandler", defineEventHandler);
  vi.stubGlobal("useRuntimeConfig", () => ({}));
  const app = createApp();
  const server = createServer(toNodeListener(app));
  try {
    const route = (await import("../../../server/api/import/cci.post")).default;
    app.use(route);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    for (const [name, content, expected] of [
      ["sample.xml", "<cci_list/>", "complete"],
      ["invalid.xml", "<invalid/>", "error"],
      ["wrong.txt", "not XML", "error"],
    ]) {
      const body = new FormData();
      body.append("file", new Blob([content]), name);
      const response = await fetch(`http://127.0.0.1:${address.port}/`, {
        method: "POST",
        body,
        signal: AbortSignal.timeout(4000),
      });
      const messages = (await response.text()).trim().split("\n");
      expect(JSON.parse(messages.at(-1)!)).toMatchObject({ type: expected });
      await vi.waitFor(() => expect(readdirSync(folder)).toEqual([]));
    }
  } finally {
    server.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  }
});
