import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { H3Error } from "h3";
import { OAuthAuthProvider } from "../../../server/auth/oauthAuthProvider";
import { OIDCAuthProvider } from "../../../server/auth/oidcAuthProvider";

const provider = vi.hoisted(() => ({
  handleCallback: vi.fn(),
  handleTestCallback: vi.fn(),
}));
const service = vi.hoisted(() => ({
  getProvider: vi.fn(),
  authenticate: vi.fn(),
}));
const log = vi.hoisted(() => {
  const logger = { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warning: vi.fn() };
  Object.assign(globalThis, {
    logger,
    defineEventHandler: (handler: unknown) => handler,
    getQuery: (event: any) => event.query ?? {},
    requireAdmin: () => Promise.resolve(),
    requireSessionUser: () => Promise.reject(new Error("not signed in")),
    sequelize: { transaction: (work: (t: unknown) => unknown) => work(null) },
  });
  return logger;
});

vi.mock("~/server/auth/authServiceManager", () => ({
  getAuthServiceManager: () => ({
    getProvider: service.getProvider,
    authenticate: service.authenticate,
    getEnabledOIDCProviders: () => [{ id: "1", label: "Corporate SSO" }],
    getEnabledOAuthProviders: () => [{ id: "2", label: "GitHub" }],
  }),
}));
vi.mock("~/server/utils/logger", () => ({ logger: log }));
vi.mock("~/server/audit/audit", () => ({
  audit: () => Promise.resolve(),
  SYSTEM: Symbol("system"),
}));
vi.mock("~/db/models", () => ({ User: {}, Session: {}, UserRole: {} }));
vi.mock("~/server/utils/config/authConfig", () => ({ loadAuthConfig: vi.fn() }));
vi.mock("~/server/auth/connectIntent", () => ({ takeConnectIntent: () => Promise.resolve(null) }));
vi.mock("~/server/auth/connectFlow", () => ({ finishConnectCallback: vi.fn() }));
vi.mock("~/server/auth/sessionService", () => ({
  SESSION_COOKIE_NAME: "tirsession",
  SessionService: class {},
}));
vi.mock("h3", async (original) => ({
  ...(await original<typeof import("h3")>()),
  getQuery: (event: any) => event.query ?? {},
  sendRedirect: (_event: unknown, location: string) => ({ redirectedTo: location }),
  setResponseHeader: vi.fn(),
  deleteCookie: vi.fn(),
  setCookie: vi.fn(),
}));

type Route = (event: any) => Promise<any>;

let callback: Route;
let loginOidc: Route;
let loginOauth: Route;
let errors: typeof import("../../../server/auth/loginRefusal");
let LOGIN_REFUSALS: typeof import("../../../utils/loginRefusal").LOGIN_REFUSALS;
let ConnectPromptError: typeof import("../../../server/auth/connectPromptError").ConnectPromptError;

beforeAll(async () => {
  callback = (await import("../../../server/api/auth/callback.get")).default as Route;
  loginOidc = (await import("../../../server/api/auth/login/oidc.get")).default as Route;
  loginOauth = (await import("../../../server/api/auth/login/oauth.get")).default as Route;
  errors = await import("../../../server/auth/loginRefusal");
  ({ LOGIN_REFUSALS } = await import("../../../utils/loginRefusal"));
  ({ ConnectPromptError } = await import("../../../server/auth/connectPromptError"));
});

beforeEach(() => {
  provider.handleCallback.mockReset();
  provider.handleTestCallback.mockReset();
  service.getProvider.mockReset();
  service.getProvider.mockReturnValue(provider);
  service.authenticate.mockReset();
  log.error.mockClear();
  log.info.mockClear();
});

const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const RAW_PROVIDER_TEXT = `OAuth token error: <script>alert("x")</script> https://evil.test`;

function request(options: { cookies?: Record<string, string>; accept?: string; query?: object }) {
  const cookie = Object.entries(options.cookies ?? {})
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  const headers: Record<string, string> = { cookie };
  if (options.accept) headers.accept = options.accept;
  return { node: { req: { headers } }, context: {}, query: options.query ?? {} } as any;
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function closedUrl(): Promise<string> {
  const closed = createServer();
  const url = await listen(closed);
  await new Promise((resolve) => closed.close(resolve));
  return url;
}

const returning = (
  accept?: string,
  cookies: Record<string, string> = { pkce_state: "oidc:1~abc" },
) => request({ cookies, accept });

describe("GET /api/auth/callback opened in the browser", () => {
  test.each([
    "noProviderUid",
    "bindRace",
    "signInRemoved",
    "noEmail",
    "addressHeldByTwoUsers",
    "addressUnverified",
    "accountCreationOff",
    "providerDisabled",
    "notInPermittedGroup",
    "githubTeamsUnknown",
    "gitlabGroupsUnknown",
    "bitbucketWorkspacesUnknown",
  ] as const)("sends the %s refusal to the login page as its code", async (refusal) => {
    provider.handleCallback.mockRejectedValue(new errors.LoginRefusedError(refusal));

    expect(await callback(returning(BROWSER_ACCEPT))).toEqual({
      redirectedTo: `/?refused=${refusal}`,
    });
  });

  test("sends a provider error to the login page as the generic code and logs its text", async () => {
    provider.handleCallback.mockRejectedValue(new Error(RAW_PROVIDER_TEXT));

    const answer = await callback(returning(BROWSER_ACCEPT));

    expect(answer).toEqual({ redirectedTo: "/?refused=failed" });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: `Auth callback error: ${RAW_PROVIDER_TEXT}` }),
    );
  });

  test("sends a callback without its state cookie to the login page as the generic code", async () => {
    expect(await callback(returning(BROWSER_ACCEPT, {}))).toEqual({
      redirectedTo: "/?refused=failed",
    });
    expect(await callback(returning(BROWSER_ACCEPT, { pkce_state: "garbage" }))).toEqual({
      redirectedTo: "/?refused=failed",
    });
    expect(provider.handleCallback).not.toHaveBeenCalled();
  });

  test("sends a callback for a provider turned off since the start to the login page", async () => {
    service.getProvider.mockImplementation(() => {
      throw new errors.ProviderNotActiveError("Auth provider 'oidc:1' not found or not active");
    });

    expect(await callback(returning(BROWSER_ACCEPT))).toEqual({
      redirectedTo: "/?refused=providerDisabled",
    });
    expect(log.info).toHaveBeenCalledWith({
      service: "auth",
      message: "Auth callback refused: the requested provider is not loaded",
    });
    expect(log.error).not.toHaveBeenCalled();
  });

  test("sends a provider that cannot be reached on the way back to the login page", async () => {
    provider.handleCallback.mockRejectedValue(
      new errors.ProviderUnreachableError("getaddrinfo ENOTFOUND idp.test"),
    );

    expect(await callback(returning(BROWSER_ACCEPT))).toEqual({
      redirectedTo: "/?refused=unreachable",
    });
  });

  test("sends an OAuth provider whose token endpoint cannot be reached to the login page", async () => {
    const closed = await closedUrl();
    service.getProvider.mockReturnValue(
      new OAuthAuthProvider({
        id: "2",
        label: "Code host",
        providerType: "custom",
        clientId: "tir",
        callback: "https://tir.example.com/api/auth/callback",
        tokenUrl: `${closed}/token`,
        groupMappings: "",
      } as any),
    );
    const event = request({
      cookies: { pkce_state: "oauth:2~abc" },
      accept: BROWSER_ACCEPT,
      query: { code: "c", state: "oauth:2~abc" },
    });

    expect(await callback(event)).toEqual({ redirectedTo: "/?refused=unreachable" });
  });

  test("still sends a login that needs connecting to the connect prompt", async () => {
    provider.handleCallback.mockRejectedValue(new ConnectPromptError("connect"));

    expect(await callback(returning(BROWSER_ACCEPT))).toEqual({
      redirectedTo: "/?connect=pending",
    });
  });

  test("still sends a successful sign-in home", async () => {
    provider.handleCallback.mockResolvedValue({ sessionId: "s", connect: null });

    expect(await callback(returning(BROWSER_ACCEPT))).toEqual({ redirectedTo: "/home" });
  });
});

describe("GET /api/auth/callback outside a page", () => {
  test("answers a fetch caller with the refusal as JSON", async () => {
    provider.handleCallback.mockRejectedValue(new errors.LoginRefusedError("noEmail"));

    expect(await callback(returning("*/*"))).toEqual({
      success: false,
      message: LOGIN_REFUSALS.noEmail,
    });
    expect(await callback(returning())).toEqual({
      success: false,
      message: LOGIN_REFUSALS.noEmail,
    });
  });

  test("answers a Test Login refusal with the result page that names it", async () => {
    provider.handleTestCallback.mockRejectedValue(new Error("Token exchange failed."));
    const event = returning(BROWSER_ACCEPT, { pkce_state: "oidc:1~abc", tir_auth_test: "1" });

    const page = await callback(event);

    expect(typeof page).toBe("string");
    expect(page).toContain("TIR Login Test");
    const payload = JSON.parse(
      Buffer.from(/atob\("([^"]+)"\)/.exec(page)![1], "base64").toString(),
    );
    expect(payload).toEqual({ type: "tir_test_login", error: "Token exchange failed." });
  });
});

describe.each([
  { name: "oidc", route: () => loginOidc, family: "OIDC" },
  { name: "oauth", route: () => loginOauth, family: "OAuth" },
])("GET /api/auth/login/$name", ({ route, family }) => {
  const starting = (accept?: string, query: object = { provider: "1" }) =>
    request({ accept, query });

  test("sends a provider that is not loaded to the login page as the generic code", async () => {
    service.authenticate.mockRejectedValue(
      new errors.ProviderNotActiveError("Auth provider 'x:1' not found or not active"),
    );

    expect(await route()(starting(BROWSER_ACCEPT))).toEqual({ redirectedTo: "/?refused=failed" });
    expect(log.info).toHaveBeenCalledWith({
      service: "auth",
      message: `${family} sign-in start refused: the requested provider is not loaded`,
    });
    expect(log.error).not.toHaveBeenCalled();
    expect(await route()(starting("*/*"))).toEqual({
      success: false,
      message: "Auth provider 'x:1' not found or not active",
    });
  });

  test("sends a provider that is not set up to the login page as the generic code", async () => {
    service.authenticate.mockRejectedValue(new H3Error(RAW_PROVIDER_TEXT));

    expect(await route()(starting(BROWSER_ACCEPT))).toEqual({ redirectedTo: "/?refused=failed" });
  });

  test("answers a fetch caller with JSON as before", async () => {
    service.authenticate.mockRejectedValue(new Error("No providers here."));

    expect(await route()(starting("*/*"))).toEqual({
      success: false,
      message: "No providers here.",
    });
  });

  test("answers a Test Login that cannot start with the result page", async () => {
    service.authenticate.mockRejectedValue(
      new Error("Auth provider 'x:1' not found or not active"),
    );

    const page = await route()(starting(BROWSER_ACCEPT, { provider: "1", test: "true" }));

    expect(page).toContain("TIR Login Test");
  });
});

describe("GET /api/auth/login/oidc with an OIDC provider whose discovery fails", () => {
  const startWith = async (url: string) => {
    const real = new OIDCAuthProvider({
      id: "1",
      label: "Corporate SSO",
      url,
      clientId: "tir",
      callback: "https://tir.example.com/api/auth/callback",
      groupMappings: "",
      groupClaimType: "claim",
      groupClaimPath: "groups",
    } as any);
    await real.init();
    service.authenticate.mockImplementation((_key, event, credentials) =>
      real.authenticate(event, credentials),
    );
    return loginOidc(request({ accept: BROWSER_ACCEPT, query: { provider: "1" } }));
  };

  test("sends an issuer that cannot be reached to the login page and logs the original text", async () => {
    expect(await startWith(await closedUrl())).toEqual({ redirectedTo: "/?refused=unreachable" });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: "OIDC sign-in start error: fetch failed" }),
    );
  });

  test("sends an issuer that answers 404 to the login page as generic and logs the original text", async () => {
    const missing = createServer((_req, res) => {
      res.statusCode = 404;
      res.end("Not Found");
    });
    try {
      const answer = await startWith(`${await listen(missing)}/wrong-path`);

      expect(answer).toEqual({ redirectedTo: "/?refused=failed" });
      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "OIDC sign-in start error: unexpected HTTP response status code",
        }),
      );
    } finally {
      await new Promise((resolve) => missing.close(resolve));
    }
  });
});
