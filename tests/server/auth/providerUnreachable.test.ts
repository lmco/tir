import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { loginRefusalOf, ProviderUnreachableError } from "../../../server/auth/loginRefusal";
import { OAuthAuthProvider } from "../../../server/auth/oauthAuthProvider";
import { OIDCAuthProvider } from "../../../server/auth/oidcAuthProvider";
import { audit } from "../../../server/audit/audit";

const generalLog = vi.hoisted(() => {
  const logger = { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warning: vi.fn() };
  Object.assign(globalThis, { logger });
  return logger;
});

vi.mock("~/server/audit/audit", () => ({
  audit: vi.fn(() => Promise.resolve()),
  SYSTEM: Symbol("system"),
}));
vi.mock("../../../server/utils/logger", () => ({ logger: generalLog }));
vi.mock("../../../db/models", () => ({ User: {}, Session: {}, UserRole: {} }));
vi.mock("~/server/utils/config/authConfig", () => ({ loadAuthConfig: vi.fn() }));

let issuer: Server;
let issuerUrl: string;
let closedUrl: string;

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  const closed = createServer();
  closedUrl = await listen(closed);
  await new Promise((resolve) => closed.close(resolve));

  issuer = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const [, tenant, rest] = /^\/(\w+)(.*)$/.exec(req.url ?? "") ?? [];
    if (tenant === "slow" && rest === "/token") return;
    if (rest === "/token") {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "invalid_grant" }));
      return;
    }
    const base = `${issuerUrl}/${tenant}`;
    res.end(
      JSON.stringify({
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: tenant === "down" ? `${closedUrl}/token` : `${base}/token`,
        jwks_uri: `${base}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
      }),
    );
  });
  issuerUrl = await listen(issuer);
});

afterAll(() => {
  issuer.closeAllConnections();
  return new Promise((resolve) => issuer.close(resolve));
});

const event = () =>
  ({
    node: { req: { headers: {}, url: "/api/auth/callback?code=c&state=S" } },
    path: "/api/auth/callback?code=c&state=S",
    query: { code: "c", state: "S" },
    context: { auth: { state: "S", nonce: "n", codeVerifier: "v" } },
  }) as any;

const reasons = () => vi.mocked(audit).mock.calls.map(([, entry]: any[]) => entry.detail.reason);

const refusalOf = (work: Promise<unknown>) => work.catch((error: unknown) => error);

beforeEach(() => vi.mocked(audit).mockClear());
afterEach(() => vi.unstubAllGlobals());

describe("an OIDC sign-in after discovery", () => {
  const oidc = async (tenant: string, sslInsecure = false) => {
    const provider = new OIDCAuthProvider({
      id: "oidc-1",
      label: "Corporate SSO",
      url: `${issuerUrl}/${tenant}`,
      clientId: "tir",
      callback: "https://tir.example.com/api/auth/callback",
      groupMappings: "",
      groupClaimType: "claim",
      groupClaimPath: "groups",
      sslInsecure,
    } as any);
    await provider.init();
    return provider;
  };

  test.each([false, true])(
    "whose token endpoint cannot be reached is refused as unreachable (SSL verification off: %s)",
    async (sslInsecure) => {
      const refused = await refusalOf((await oidc("down", sslInsecure)).handleCallback(event()));

      expect(refused).toBeInstanceOf(ProviderUnreachableError);
      expect(refused).toMatchObject({ message: "Token exchange failed." });
      expect(loginRefusalOf(refused)).toBe("unreachable");
      expect(reasons()).toEqual(["callback rejected"]);
    },
  );

  test("whose token endpoint does not answer in time is refused as unreachable", async () => {
    const provider = await oidc("slow");
    const metadata = await (provider as any).discover();
    metadata.timeout = 1;

    const refused = await refusalOf(provider.handleCallback(event()));

    expect(refused).toBeInstanceOf(ProviderUnreachableError);
    expect(refused).toMatchObject({ cause: { code: "OAUTH_TIMEOUT" } });
    expect(loginRefusalOf(refused)).toBe("unreachable");
  });

  test("whose token endpoint answers with an error is refused as generic", async () => {
    const refused = await refusalOf((await oidc("answers")).handleCallback(event()));

    expect(refused).toMatchObject({ message: "Token exchange failed." });
    expect(loginRefusalOf(refused)).toBe("failed");
  });
});

describe("an OAuth sign-in", () => {
  const oauth = async (overrides: Record<string, unknown>) => {
    const provider = new OAuthAuthProvider({
      id: "oauth-1",
      label: "Code host",
      providerType: "custom",
      baseUrl: "",
      clientId: "tir",
      callback: "https://tir.example.com/api/auth/callback",
      groupMappings: "",
      ...overrides,
    } as any);
    await provider.init();
    return provider;
  };

  const expectUnreachable = (refused: unknown) => {
    expect(refused).toBeInstanceOf(ProviderUnreachableError);
    expect(loginRefusalOf(refused)).toBe("unreachable");
  };

  test("whose token endpoint cannot be reached is refused as unreachable", async () => {
    const provider = await oauth({
      tokenUrl: `${closedUrl}/token`,
      userInfoUrl: `${closedUrl}/me`,
    });

    const refused = await refusalOf(provider.handleCallback(event()));

    expectUnreachable(refused);
    expect(refused).toMatchObject({ message: "fetch failed" });
    expect(reasons()).toEqual(["callback rejected"]);
  });

  const githubAnswers = (rejected: string) =>
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const path = new URL(url).pathname;
        if (path === rejected) {
          return Promise.reject(
            new TypeError("fetch failed", {
              cause: Object.assign(new Error("connect ECONNREFUSED"), {
                code: "ECONNREFUSED",
                syscall: "connect",
              }),
            }),
          );
        }
        const body: Record<string, unknown> = {
          "/login/oauth/access_token": { access_token: "t" },
          "/user": { id: 1, login: "fry" },
          "/user/emails": [],
          "/user/teams": [],
        };
        return Promise.resolve(new Response(JSON.stringify(body[path] ?? {}), { status: 200 }));
      }),
    );

  test.each(["/user", "/user/emails", "/user/teams"])(
    "whose GitHub %s lookup cannot be reached is refused as unreachable",
    async (rejected) => {
      githubAnswers(rejected);
      const provider = await oauth({ providerType: "github", groupMappings: "planet/crew:2" });

      expectUnreachable(await refusalOf(provider.handleCallback(event())));
    },
  );
});
