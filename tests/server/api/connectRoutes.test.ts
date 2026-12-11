import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { USER, authConfig, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

const provider = vi.hoisted(() => ({ handleCallback: vi.fn(), authenticate: vi.fn() }));
const signedIn = vi.hoisted(() => ({ user: null as null | { id: number; email: string } }));
vi.hoisted(() => {
  Object.assign(globalThis, {
    logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warning: vi.fn() },
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    getQuery: (event: any) => event.query ?? {},
    requireSessionUser: () => {
      if (!signedIn.user) return Promise.reject(new Error("not signed in"));
      return Promise.resolve({ user: signedIn.user, credential: "session" });
    },
  });
});
const stored = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));
vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: () => Promise.resolve(stored.config),
}));
vi.mock("~/server/auth/authServiceManager", () => ({
  getAuthServiceManager: () => ({ getProvider: () => provider }),
}));
vi.mock("h3", async (original) => ({
  ...(await original<typeof import("h3")>()),
  sendRedirect: (_event: unknown, location: string) => ({ redirectedTo: location }),
  deleteCookie: vi.fn(),
  setCookie: vi.fn(),
}));

const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };

let db: IdentityDb;
let callback: any;
let pendingGet: any;
let pendingDelete: any;
let connectLdap: any;
let ConnectPromptError: typeof import("../../../server/auth/connectPromptError").ConnectPromptError;
let ConnectRefusedError: typeof import("../../../server/auth/connectPromptError").ConnectRefusedError;
let holdPendingConnect: typeof import("../../../server/auth/identityConnect").holdPendingConnect;

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addPendingConnectTable();
  callback = (await import("../../../server/api/auth/callback.get")).default;
  pendingGet = (await import("../../../server/api/auth/connect/pending.get")).default;
  pendingDelete = (await import("../../../server/api/auth/connect/pending.delete")).default;
  connectLdap = (await import("../../../server/api/auth/connect/ldap.post")).default;
  ({ ConnectPromptError, ConnectRefusedError } = await import(
    "../../../server/auth/connectPromptError"
  ));
  ({ holdPendingConnect } = await import("../../../server/auth/identityConnect"));
});

beforeEach(async () => {
  provider.handleCallback.mockReset();
  provider.authenticate.mockReset();
  signedIn.user = null;
  stored.config = authConfig([OIDC]) as Record<string, unknown>;
  const oidc = (stored.config.oidc as Record<string, unknown>[])[0];
  oidc.label = "Corporate SSO";
  await db.PendingConnect.destroy({ where: {} });
  await db.clear();
});

afterAll(() => db.close());

const request = (cookies: Record<string, string>) =>
  ({
    node: {
      req: {
        headers: {
          cookie: Object.entries(cookies)
            .map(([name, value]) => `${name}=${value}`)
            .join("; "),
        },
      },
    },
    context: {},
  }) as any;

const hold = async (userId: number) =>
  (
    await db.inTransaction((t) =>
      holdPendingConnect(
        {
          kind: "oidc",
          providerUid: OIDC.uid,
          externalKey: "sub-ann",
          email: "ann@test",
          firstName: "Ann",
          lastName: "Example",
        },
        userId,
        t,
      ),
    )
  ).token;

describe("GET and DELETE /api/auth/connect/pending", () => {
  test("show the held login to the cookie's holder and drop it", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const token = await hold(ann.id);

    expect(await pendingGet(request({ tir_connect: token }))).toMatchObject({
      pending: { kind: "oidc", providerLabel: "Corporate SSO", email: "ann@test" },
    });
    expect(await pendingGet(request({}))).toEqual({ pending: null });

    await pendingDelete(request({ tir_connect: token }));
    expect(await pendingGet(request({ tir_connect: token }))).toEqual({ pending: null });
  });
});

describe("GET /api/auth/callback", () => {
  const state = { pkce_state: "oidc:1~abc" };

  test("sends a login that needs connecting back to the login page with the prompt", async () => {
    provider.handleCallback.mockRejectedValue(new ConnectPromptError("connect"));
    expect(await callback(request(state))).toEqual({ redirectedTo: "/?connect=pending" });
  });

  test("in connect mode hands the signed-in account to the provider and returns to the profile", async () => {
    signedIn.user = { id: 7, email: "ann@test" };
    provider.handleCallback.mockResolvedValue({ sessionId: "current", connect: "connected" });

    const event = request({ ...state, tir_connect_mode: "1", tirsession: "current" });
    const answer = await callback(event);

    expect(answer).toEqual({ redirectedTo: "/profile/ann%40test?connect=connected" });
    expect(event.context.connectFor).toEqual({ sessionId: "current", user: signedIn.user });
  });

  test("in connect mode returns a refusal to the profile by its code", async () => {
    signedIn.user = { id: 7, email: "ann@test" };
    provider.handleCallback.mockRejectedValue(new ConnectRefusedError("providerAlreadyHeld"));
    const event = request({ ...state, tir_connect_mode: "1", tirsession: "current" });
    expect(await callback(event)).toEqual({
      redirectedTo: "/profile/ann%40test?connect=providerAlreadyHeld",
    });

    provider.handleCallback.mockRejectedValue(new Error("Unauthorized"));
    expect(await callback(event)).toEqual({ redirectedTo: "/profile/ann%40test?connect=failed" });
  });

  test("names the held login's outcome on the way home", async () => {
    provider.handleCallback.mockResolvedValue({ sessionId: "s", connect: "otherAccount" });
    expect(await callback(request(state))).toEqual({ redirectedTo: "/home?connect=otherAccount" });
    provider.handleCallback.mockResolvedValue({ sessionId: "s", connect: null });
    expect(await callback(request(state))).toEqual({ redirectedTo: "/home" });
  });

  test("in connect mode without a session connects nothing", async () => {
    const answer = await callback(request({ ...state, tir_connect_mode: "1" }));
    expect(answer).toMatchObject({ success: false });
    expect(provider.handleCallback).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/connect/ldap", () => {
  const ldapRequest = () => ({
    ...request({ tirsession: "current" }),
    body: { credentials: { username: "ann", password: "secret" } },
    query: { provider: "1" },
  });

  test("connects through the directory for the signed-in account and names the outcome", async () => {
    signedIn.user = { id: 7, email: "ann@test" };
    provider.authenticate.mockResolvedValue({ sessionId: "current", connect: "connected" });
    const event = ldapRequest();

    expect(await connectLdap(event)).toEqual({
      success: true,
      outcome: "connected",
      message: "The login is now connected to your account.",
    });
    expect(event.context.connectFor).toEqual({ sessionId: "current", user: signedIn.user });
  });

  test("answers a refusal with its message", async () => {
    signedIn.user = { id: 7, email: "ann@test" };
    provider.authenticate.mockRejectedValue(new ConnectRefusedError("keyHeldByAnotherAccount"));
    expect(await connectLdap(ldapRequest())).toEqual({
      success: false,
      outcome: "keyHeldByAnotherAccount",
      message: "This login is already connected to another account.",
    });
  });

  test("needs a session", async () => {
    await expect(connectLdap(ldapRequest())).rejects.toThrow("not signed in");
    expect(provider.authenticate).not.toHaveBeenCalled();
  });
});
