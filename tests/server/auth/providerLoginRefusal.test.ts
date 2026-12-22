import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { ClientError } from "openid-client";
import { loginRefusalOf, ProviderUnreachableError } from "../../../server/auth/loginRefusal";
import { OAuthAuthProvider } from "../../../server/auth/oauthAuthProvider";
import { OIDCAuthProvider } from "../../../server/auth/oidcAuthProvider";
import { audit } from "../../../server/audit/audit";

const idp = vi.hoisted(() => ({
  claims: {} as Record<string, unknown>,
  grant: vi.fn(),
}));
const generalLog = vi.hoisted(() => {
  const logger = { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warning: vi.fn() };
  Object.assign(globalThis, { logger });
  return logger;
});

vi.mock("openid-client", async (original) => ({
  ...(await original<typeof import("openid-client")>()),
  authorizationCodeGrant: () => idp.grant(),
}));
vi.mock("~/server/audit/audit", () => ({
  audit: vi.fn(() => Promise.resolve()),
  SYSTEM: Symbol("system"),
}));
vi.mock("../../../server/utils/logger", () => ({ logger: generalLog }));
vi.mock("../../../db/models", () => ({ User: {}, Session: {}, UserRole: {} }));
vi.mock("~/server/utils/config/authConfig", () => ({ loadAuthConfig: vi.fn() }));

const event = () =>
  ({
    node: { req: { headers: {}, url: "/api/auth/callback?code=c&state=S" } },
    path: "/api/auth/callback?code=c&state=S",
    query: { code: "c", state: "S" },
    context: { auth: { state: "S", nonce: "n", codeVerifier: "v" } },
  }) as any;

const reasons = () => vi.mocked(audit).mock.calls.map(([, entry]: any[]) => entry.detail.reason);

beforeEach(() => {
  idp.grant.mockReset();
  idp.grant.mockImplementation(() => Promise.resolve({ claims: () => idp.claims }));
  vi.mocked(audit).mockClear();
  idp.claims = { sub: "sub-1", email: "fry@planetexpress.com" };
});

afterEach(() => vi.unstubAllGlobals());

let missing: Server;
let missingUrl: string;
let closedUrl: string;

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  const closed = createServer();
  closedUrl = await listen(closed);
  await new Promise((resolve) => closed.close(resolve));
  missing = createServer((_req, res) => {
    res.statusCode = 404;
    res.end("Not Found");
  });
  missingUrl = await listen(missing);
});

afterAll(() => new Promise((resolve) => missing.close(resolve)));

describe("an OIDC sign-in", () => {
  const oidc = async (overrides: Record<string, unknown> = {}) => {
    const provider = new OIDCAuthProvider({
      id: "oidc-1",
      label: "Corporate SSO",
      url: "https://idp.example.com",
      clientId: "tir",
      callback: "https://tir.example.com/api/auth/callback",
      groupMappings: "",
      groupClaimType: "claim",
      groupClaimPath: "groups",
      ...overrides,
    } as any);
    await provider.init();
    return provider;
  };

  test("whose issuer cannot be reached is refused as unreachable with the original cause", async () => {
    const provider = await oidc({ url: closedUrl });

    const refused = await provider.authenticate(event()).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ProviderUnreachableError);
    expect(refused).toMatchObject({
      message: "fetch failed",
      cause: { cause: { code: "ECONNREFUSED" } },
    });
    expect(loginRefusalOf(refused)).toBe("unreachable");
  });

  test("whose issuer answers discovery with 404 is refused as generic", async () => {
    const provider = await oidc({ url: `${missingUrl}/wrong-path` });

    const refused = await provider.authenticate(event()).catch((error: unknown) => error);

    expect(refused).not.toBeInstanceOf(ProviderUnreachableError);
    expect(refused).toMatchObject({ message: "unexpected HTTP response status code" });
    expect(loginRefusalOf(refused)).toBe("failed");
  });

  const refused = (address: string) =>
    Object.assign(new Error(`connect ECONNREFUSED ${address}:443`), {
      code: "ECONNREFUSED",
      syscall: "connect",
      address,
    });

  test.each([
    {
      name: "every address of the issuer refuses the connection",
      error: new ClientError("something went wrong", {
        cause: Object.assign(
          new AggregateError([refused("::1"), refused("127.0.0.1")], "connect ECONNREFUSED"),
          {
            code: "ECONNREFUSED",
          },
        ),
      }),
      refusal: "unreachable",
    },
    {
      name: "the token request times out",
      error: new ClientError("operation timed out", {
        cause: new DOMException("The operation was aborted due to timeout", "TimeoutError"),
        code: "OAUTH_TIMEOUT",
      }),
      refusal: "unreachable",
    },
    {
      name: "the token endpoint answers with an unexpected status",
      error: new ClientError("unexpected HTTP response status code", {
        cause: new Response("", { status: 404 }),
        code: "OAUTH_RESPONSE_IS_NOT_CONFORM",
      }),
      refusal: "failed",
    },
  ])(
    "whose token exchange fails because $name is refused as $refusal",
    async ({ error, refusal }) => {
      const provider = await oidc();
      (provider as any).cachedMetadata = {};
      idp.grant.mockRejectedValue(error);

      const answer = await provider.handleCallback(event()).catch((failure: unknown) => failure);

      expect(answer).toMatchObject({ message: "Token exchange failed." });
      expect(loginRefusalOf(answer)).toBe(refusal);
    },
  );

  test("outside the mapped groups is refused with the group code and its audit entry", async () => {
    const provider = await oidc({ groupMappings: "tir-admins:1" });
    (provider as any).cachedMetadata = {};
    idp.claims = { ...idp.claims, groups: ["staff"] };

    await expect(provider.handleCallback(event())).rejects.toMatchObject({
      refusal: "notInPermittedGroup",
      message:
        "Your login is not in a group that is allowed to sign in. Ask an administrator for access.",
    });
    expect(reasons()).toEqual(["not in a permitted group"]);
  });
});

describe("an OAuth sign-in", () => {
  const oauth = async (providerType: string, groupMappings: string) => {
    const provider = new OAuthAuthProvider({
      id: "oauth-1",
      label: "Code host",
      providerType,
      baseUrl: "",
      clientId: "tir",
      callback: "https://tir.example.com/api/auth/callback",
      groupMappings,
    } as any);
    await provider.init();
    return provider;
  };

  const answers = (byPath: Record<string, { status: number; body: unknown }>) =>
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const path = new URL(url).pathname;
        const answer = byPath[path] ?? { status: 404, body: {} };
        return Promise.resolve(
          new Response(JSON.stringify(answer.body), { status: answer.status }),
        );
      }),
    );

  test("outside the mapped groups is refused with the group code and its audit entry", async () => {
    answers({
      "/login/oauth/access_token": { status: 200, body: { access_token: "t" } },
      "/user": { status: 200, body: { id: 1, login: "fry" } },
      "/user/emails": { status: 200, body: [] },
      "/user/teams": { status: 200, body: [] },
    });

    const provider = await oauth("github", "planet/crew:2");

    await expect(provider.handleCallback(event())).rejects.toMatchObject({
      refusal: "notInPermittedGroup",
    });
    expect(reasons()).toEqual(["not in a permitted group"]);
  });

  test("whose GitHub teams cannot be read is refused with the teams code", async () => {
    answers({
      "/login/oauth/access_token": { status: 200, body: { access_token: "t" } },
      "/user": { status: 200, body: { id: 1, login: "fry" } },
      "/user/emails": { status: 200, body: [] },
      "/user/teams": { status: 502, body: {} },
    });

    const provider = await oauth("github", "planet/crew:2");

    await expect(provider.handleCallback(event())).rejects.toMatchObject({
      refusal: "githubTeamsUnknown",
      message:
        "Your GitHub team membership could not be checked. Sign in again or ask an administrator.",
    });
    expect(reasons()).toEqual(["callback rejected"]);
  });

  test("whose token answer carries provider text is refused as generic", async () => {
    answers({
      "/login/oauth/access_token": {
        status: 200,
        body: { error: "bad_verification_code", error_description: "<b>Call us</b>" },
      },
    });

    const provider = await oauth("github", "");

    const refused = await provider.handleCallback(event()).catch((error: unknown) => error);

    expect(loginRefusalOf(refused)).toBe("failed");
  });
});
