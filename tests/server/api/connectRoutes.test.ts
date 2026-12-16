import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { USER, authConfig, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

const provider = vi.hoisted(() => ({ handleCallback: vi.fn(), authenticate: vi.fn() }));
const service = vi.hoisted(() => ({ authenticate: vi.fn() }));
const audited = vi.hoisted(() => ({
  entries: [] as { source: unknown; entry: any }[],
  failing: null as null | string,
}));
const signedIn = vi.hoisted(() => ({ user: null as null | { id: number; email: string } }));
vi.hoisted(() => {
  Object.assign(globalThis, {
    logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warning: vi.fn() },
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    getQuery: (event: any) => event.query ?? {},
    createError: (input: { statusCode: number; statusMessage: string }) =>
      Object.assign(new Error(input.statusMessage), input),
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
  getAuthServiceManager: () => ({
    getProvider: () => provider,
    authenticate: service.authenticate,
    getEnabledOIDCProviders: () => [{ id: "1", label: "Corporate SSO" }],
    getEnabledOAuthProviders: () => [],
  }),
}));
vi.mock("~/server/audit/audit", () => ({
  SYSTEM: "system",
  setAuditActor: vi.fn(),
  audit: (source: unknown, entry: any) => {
    if (audited.failing === `${entry.action} ${entry.outcome}`) {
      return Promise.reject(new Error("disk full"));
    }
    audited.entries.push({ source, entry });
    return Promise.resolve();
  },
}));
vi.mock("h3", async (original) => ({
  ...(await original<typeof import("h3")>()),
  sendRedirect: (_event: unknown, location: string) => ({ redirectedTo: location }),
  deleteCookie: vi.fn(),
  setCookie: vi.fn(),
}));

const { deleteCookie, setCookie } = await import("h3");

const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };

let db: IdentityDb;
let callback: any;
let pendingGet: any;
let pendingDelete: any;
let connectLdap: any;
let connectStart: any;
let confirmGet: any;
let confirmPost: any;
let confirmDelete: any;
let loginOidc: any;
let ConnectPromptError: typeof import("../../../server/auth/connectPromptError").ConnectPromptError;
let ConnectRefusedError: typeof import("../../../server/auth/connectPromptError").ConnectRefusedError;
let holdPendingConnect: typeof import("../../../server/auth/identityConnect").holdPendingConnect;
let redirectState: typeof import("../../../server/auth/redirectState").redirectState;
let startedAsConnect: typeof import("../../../server/auth/redirectState").startedAsConnect;

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addConnectTables();
  await db.addAuditAndSessionTables();
  callback = (await import("../../../server/api/auth/callback.get")).default;
  pendingGet = (await import("../../../server/api/auth/connect/pending.get")).default;
  pendingDelete = (await import("../../../server/api/auth/connect/pending.delete")).default;
  connectLdap = (await import("../../../server/api/auth/connect/ldap.post")).default;
  connectStart = (await import("../../../server/api/auth/connect/start.post")).default;
  confirmGet = (await import("../../../server/api/auth/connect/confirm.get")).default;
  confirmPost = (await import("../../../server/api/auth/connect/confirm.post")).default;
  confirmDelete = (await import("../../../server/api/auth/connect/confirm.delete")).default;
  loginOidc = (await import("../../../server/api/auth/login/oidc.get")).default;
  ({ ConnectPromptError, ConnectRefusedError } = await import(
    "../../../server/auth/connectPromptError"
  ));
  ({ holdPendingConnect } = await import("../../../server/auth/identityConnect"));
  ({ redirectState, startedAsConnect } = await import("../../../server/auth/redirectState"));
});

beforeEach(async () => {
  provider.handleCallback.mockReset();
  provider.authenticate.mockReset();
  service.authenticate.mockReset();
  service.authenticate.mockImplementation((key: string, event: any, credentials: any) => {
    const state = redirectState(key, "random-state", credentials?.purpose);
    event.context.auth = { state, nonce: "n", codeVerifier: "v" };
    return Promise.resolve({ redirect: "https://idp.test/authorize?state=random-state" });
  });
  vi.mocked(setCookie).mockClear();
  vi.mocked(deleteCookie).mockClear();
  audited.entries = [];
  audited.failing = null;
  signedIn.user = null;
  stored.config = authConfig([OIDC]) as Record<string, unknown>;
  const oidc = (stored.config.oidc as Record<string, unknown>[])[0];
  oidc.label = "Corporate SSO";
  await db.PendingConnect.destroy({ where: {} });
  await db.ConnectIntent.destroy({ where: {} });
  await db.clearAuditAndSessions();
  await db.clear();
});

afterAll(() => db.close());

async function signInAs(user: { id: number; email: string }) {
  signedIn.user = { id: user.id, email: user.email };
  await db.Session.destroy({ where: {} });
  for (const id of ["current", "another"]) {
    await db.Session.create({ id, UserId: user.id, authMethod: "local", expiresAt: "2999-01-01" });
  }
}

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
  const CONNECT_STATE = "oidc:1~connect.abc";
  const connectState = { pkce_state: CONNECT_STATE };

  const started = async (userId: number, sessionId = "current") => {
    const { recordConnectIntent } = await import("../../../server/auth/connectIntent");
    await db.inTransaction((t) =>
      recordConnectIntent({ state: CONNECT_STATE, userId, sessionId, providerKey: "oidc:1" }, t),
    );
  };

  test("sends a login that needs connecting back to the login page with the prompt", async () => {
    provider.handleCallback.mockRejectedValue(new ConnectPromptError("connect"));
    expect(await callback(request(state))).toEqual({ redirectedTo: "/?connect=pending" });
  });

  test("names the held login's outcome on the way home", async () => {
    provider.handleCallback.mockResolvedValue({ sessionId: "s", connect: "otherAccount" });
    expect(await callback(request(state))).toEqual({ redirectedTo: "/home?connect=otherAccount" });
    provider.handleCallback.mockResolvedValue({ sessionId: "s", connect: null });
    expect(await callback(request(state))).toEqual({ redirectedTo: "/home" });
  });

  test("a connect started by this session hands the account over for a held connect", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    await signInAs(ann);
    await started(ann.id);
    provider.handleCallback.mockResolvedValue({ sessionId: "current", connect: "confirm" });

    const event = request({ ...connectState, tirsession: "current" });
    expect(await callback(event)).toEqual({ redirectedTo: "/profile/ann%40test?connect=confirm" });
    expect(event.context.connectFor).toEqual({
      sessionId: "current",
      user: signedIn.user,
      confirm: true,
    });
    expect(await db.ConnectIntent.count()).toBe(0);
  });

  test("a connect returns a refusal or a failure to the profile by its code", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    await signInAs(ann);
    const event = () => request({ ...connectState, tirsession: "current" });

    await started(ann.id);
    provider.handleCallback.mockRejectedValue(new ConnectRefusedError("providerAlreadyHeld"));
    expect(await callback(event())).toEqual({
      redirectedTo: "/profile/ann%40test?connect=providerAlreadyHeld",
    });

    await started(ann.id);
    provider.handleCallback.mockRejectedValue(new Error("Unauthorized"));
    expect(await callback(event())).toEqual({ redirectedTo: "/profile/ann%40test?connect=failed" });
  });

  test("a callback in another session than the one that started the connect attaches nothing", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    await signInAs(ann);
    await started(ann.id, "the-session-that-started");

    const event = request({ ...connectState, tirsession: "current" });
    expect(await callback(event)).toEqual({
      redirectedTo: "/profile/ann%40test?connect=otherSession",
    });
    expect(provider.handleCallback).not.toHaveBeenCalled();
    expect(event.context.connectFor).toBeUndefined();
    expect(audited.entries).toMatchObject([
      {
        source: event,
        entry: {
          action: "identity.connect",
          outcome: "denied",
          target: { id: ann.id },
          detail: { reason: "otherSession", through: "profile" },
        },
      },
    ]);
  });

  test("a callback signed in to another account attaches nothing", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const bob = await db.addUser({ email: "bob@test", UserRoleId: USER });
    await started(ann.id);
    await signInAs(bob);

    expect(await callback(request({ ...connectState, tirsession: "current" }))).toEqual({
      redirectedTo: "/profile/bob%40test?connect=otherSession",
    });
    expect(provider.handleCallback).not.toHaveBeenCalled();
  });

  test("a callback without a session attaches nothing and audits as the system", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    await started(ann.id);

    expect(await callback(request(connectState))).toEqual({ redirectedTo: "/" });
    expect(provider.handleCallback).not.toHaveBeenCalled();
    expect(audited.entries).toMatchObject([
      { source: "system", entry: { outcome: "denied", detail: { reason: "otherSession" } } },
    ]);
  });

  test("a connect not finished within ten minutes attaches nothing", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    await signInAs(ann);
    await started(ann.id);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60_000 });
    try {
      expect(await callback(request({ ...connectState, tirsession: "current" }))).toEqual({
        redirectedTo: "/profile/ann%40test?connect=expired",
      });
    } finally {
      vi.useRealTimers();
    }
    expect(provider.handleCallback).not.toHaveBeenCalled();
  });

  test("a connect whose record is gone answers expired on the profile and never signs in", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    await signInAs(ann);
    provider.handleCallback.mockResolvedValue({ sessionId: "another-account", connect: null });

    const event = request({ ...connectState, tirsession: "current" });
    expect(await callback(event)).toEqual({ redirectedTo: "/profile/ann%40test?connect=expired" });
    expect(provider.handleCallback).not.toHaveBeenCalled();
    expect(event.context.connectFor).toBeUndefined();
    expect(audited.entries).toMatchObject([
      {
        source: event,
        entry: {
          action: "identity.connect",
          outcome: "denied",
          target: { id: ann.id },
          detail: { providerKey: "oidc:1", reason: "expired", through: "profile" },
        },
      },
    ]);
  });

  test("a connect whose record is gone and that has no session goes to the login page", async () => {
    provider.handleCallback.mockResolvedValue({ sessionId: "s", connect: null });

    expect(await callback(request(connectState))).toEqual({ redirectedTo: "/" });
    expect(provider.handleCallback).not.toHaveBeenCalled();
    expect(audited.entries).toMatchObject([
      { source: "system", entry: { outcome: "denied", detail: { reason: "expired" } } },
    ]);
  });

  test("the old connect mode cookie is a plain sign-in, never a connect", async () => {
    signedIn.user = { id: 7, email: "ann@test" };
    provider.handleCallback.mockResolvedValue({ sessionId: "s", connect: null });

    const event = request({ ...state, tir_connect_mode: "1", tirsession: "current" });
    expect(await callback(event)).toEqual({ redirectedTo: "/home" });
    expect(event.context.connectFor).toBeUndefined();
  });
});

describe("POST /api/auth/connect/start", () => {
  const startRequest = (
    body: unknown,
    cookies: Record<string, string> = { tirsession: "current" },
  ) => ({
    ...request(cookies),
    body,
  });

  test("records the connect for this session and account and answers the provider address", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    await signInAs(ann);

    const answer = await connectStart(startRequest({ kind: "oidc", provider: "1" }));

    expect(answer).toEqual({ url: "https://idp.test/authorize?state=random-state" });
    expect(service.authenticate).toHaveBeenCalledWith("oidc:1", expect.anything(), {
      purpose: "connect",
    });
    const cookies = vi.mocked(setCookie).mock.calls.map(([, name, value]) => [name, value]);
    expect(cookies.map(([name]) => name)).toEqual([
      "pkce_state",
      "oidc_nonce",
      "oidc_code_verifier",
    ]);
    expect(startedAsConnect(cookies[0][1])).toBe(true);
    const intents = await db.ConnectIntent.findAll();
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({ UserId: ann.id, providerKey: "oidc:1" });
    expect(intents[0].id).not.toContain("random-state");
    expect(intents[0].sessionHash).not.toBe("current");
  });

  test("needs a session and starts nothing without one", async () => {
    await expect(connectStart(startRequest({ kind: "oidc" }, {}))).rejects.toThrow("not signed in");
    expect(service.authenticate).not.toHaveBeenCalled();
    expect(await db.ConnectIntent.count()).toBe(0);
  });

  test("refuses a body that names no provider family it can start", async () => {
    signedIn.user = { id: 7, email: "ann@test" };
    await expect(connectStart(startRequest({ kind: "ldap" }))).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(service.authenticate).not.toHaveBeenCalled();
  });
});

describe("GET /api/auth/login/oidc", () => {
  test("ignores connect=true: no connect is recorded and no connect cookie is set", async () => {
    signedIn.user = { id: 7, email: "ann@test" };
    const event = {
      ...request({ tirsession: "current" }),
      path: "/api/auth/login/oidc?provider=1&connect=true",
    };
    event.node.req.url = event.path;
    event.node.res = { setHeader: vi.fn(), getHeader: () => undefined, statusCode: 200 };

    await loginOidc(event);

    expect(await db.ConnectIntent.count()).toBe(0);
    const cookies = vi.mocked(setCookie).mock.calls.map(([, name, value]) => [name, value]);
    expect(cookies.map(([name]) => name)).toEqual([
      "pkce_state",
      "oidc_nonce",
      "oidc_code_verifier",
    ]);
    expect(startedAsConnect(cookies[0][1])).toBe(false);
  });

  test("redirects to the provider's address as a string when the provider builds a URL", async () => {
    service.authenticate.mockImplementation((key: string, event: any) => {
      event.context.auth = { state: redirectState(key, "s"), nonce: "n", codeVerifier: "v" };
      return Promise.resolve({ redirect: new URL("https://idp.test/authorize?state=s") });
    });
    const event = { ...request({}), query: { provider: "1" } };

    expect(await loginOidc(event)).toEqual({
      redirectedTo: "https://idp.test/authorize?state=s",
    });
  });
});

const clearedCookies = () => vi.mocked(deleteCookie).mock.calls.map(([, name]) => name);

const holdIdOf = async (token: string) => {
  const { secretHash } = await import("../../../server/auth/connectIntent");
  return secretHash(secretHash(token));
};

const confirming = async (token: string, cookies: Record<string, string>) => ({
  ...request(cookies),
  body: { holdId: await holdIdOf(token) },
});

describe("the held profile connect", () => {
  const holdForProfile = async (userId: number, sessionId = "current") => {
    const { holdProfileConnect } = await import("../../../server/auth/identityConnect");
    const { secretHash } = await import("../../../server/auth/connectIntent");
    const { signInAvailability } = await import("../../../server/auth/identityGuard");
    const held = await db.inTransaction((t) =>
      holdProfileConnect(
        { userId, sessionHash: secretHash(sessionId) },
        {
          kind: "oidc",
          providerUid: OIDC.uid,
          externalKey: "sub-other",
          email: "other@test",
          firstName: "",
          lastName: "",
        },
        { requireVerifiedEmail: false, available: signInAvailability(stored.config as any) },
        t,
      ),
    );
    if (held.outcome !== "held") throw new Error(`not held: ${held.outcome}`);
    return held.token;
  };

  test("GET shows it to the session that started it and to no one else", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const bob = await db.addUser({ email: "bob@test", UserRoleId: USER });
    const token = await holdForProfile(ann.id);

    await signInAs(ann);
    expect(
      await confirmGet(request({ tir_profile_connect: token, tirsession: "current" })),
    ).toMatchObject({
      pending: {
        holdId: await holdIdOf(token),
        kind: "oidc",
        providerLabel: "Corporate SSO",
        email: "other@test",
      },
    });
    expect(
      await confirmGet(request({ tir_profile_connect: token, tirsession: "another" })),
    ).toEqual({ pending: null });
    expect(await confirmGet(request({ tirsession: "current" }))).toEqual({ pending: null });

    await signInAs(bob);
    expect(
      await confirmGet(request({ tir_profile_connect: token, tirsession: "current" })),
    ).toEqual({ pending: null });
  });

  test("a sign-in hold's cookie does not reveal a profile hold, nor the other way round", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const profileToken = await holdForProfile(ann.id);
    const promptToken = await hold(ann.id);
    await signInAs(ann);

    expect(await pendingGet(request({ tir_connect: profileToken }))).toEqual({ pending: null });
    expect(
      await confirmGet(request({ tir_profile_connect: promptToken, tirsession: "current" })),
    ).toEqual({ pending: null });
    await pendingDelete(request({ tir_connect: profileToken }));
    expect(await db.PendingConnect.count()).toBe(2);
  });

  test("POST connects it once and answers the outcome", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const token = await holdForProfile(ann.id);
    await signInAs(ann);
    const event = () => confirming(token, { tir_profile_connect: token, tirsession: "current" });

    expect(await confirmPost(await event())).toEqual({
      success: true,
      outcome: "connected",
      message: "The login is now connected to your account.",
    });
    expect(await db.Identity.count({ where: { UserId: ann.id, externalKey: "sub-other" } })).toBe(
      1,
    );
    expect(audited.entries.map(({ entry }) => `${entry.action} ${entry.outcome}`)).toEqual([
      "identity.connect success",
    ]);

    expect(await confirmPost(await event())).toEqual({
      success: false,
      outcome: "expired",
      message:
        "The sign-in was not connected because the request expired or was already used. Start again from your profile.",
    });
  });

  test("GET names the hold by an id that is neither its token nor its stored key", async () => {
    const { secretHash } = await import("../../../server/auth/connectIntent");
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const token = await holdForProfile(ann.id);
    await signInAs(ann);

    const { pending } = await confirmGet(
      request({ tir_profile_connect: token, tirsession: "current" }),
    );

    expect(pending.holdId).toMatch(/^[0-9a-f]{64}$/);
    expect([token, secretHash(token)]).not.toContain(pending.holdId);
  });

  test("POST naming a hold the cookie no longer carries connects nothing and keeps the newer hold", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    await signInAs(ann);
    const seen = await holdForProfile(ann.id);
    const newer = await holdForProfile(ann.id);
    const cookies = { tir_profile_connect: newer, tirsession: "current" };

    expect(await confirmPost(await confirming(seen, cookies))).toEqual({
      success: false,
      outcome: "holdChanged",
      message:
        "The sign-in was not connected because a newer one is waiting for confirmation. Check it and connect again.",
    });
    expect(await db.Identity.count({ where: { UserId: ann.id } })).toBe(0);
    expect(await db.PendingConnect.count()).toBe(1);
    expect(clearedCookies()).toEqual([]);
    expect(audited.entries).toMatchObject([
      {
        entry: { action: "identity.connect", outcome: "denied", detail: { reason: "holdChanged" } },
      },
    ]);

    const { pending } = await confirmGet(request(cookies));
    expect(pending.holdId).toBe(await holdIdOf(newer));
    expect(await confirmPost(await confirming(newer, cookies))).toMatchObject({
      success: true,
      outcome: "connected",
    });
  });

  test("POST without the hold id is refused before the hold is read", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const token = await holdForProfile(ann.id);
    await signInAs(ann);
    const cookies = { tir_profile_connect: token, tirsession: "current" };

    for (const body of [
      undefined,
      {},
      { holdId: token.slice(0, 10) },
      { holdId: "X".repeat(64) },
    ]) {
      await expect(confirmPost({ ...request(cookies), body })).rejects.toMatchObject({
        statusCode: 400,
      });
    }
    expect(await db.PendingConnect.count()).toBe(1);
    expect(clearedCookies()).toEqual([]);
  });

  test("POST from another session attaches nothing and clears the cookie", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const token = await holdForProfile(ann.id);
    await signInAs(ann);

    expect(
      await confirmPost(
        await confirming(token, { tir_profile_connect: token, tirsession: "another" }),
      ),
    ).toMatchObject({ success: false, outcome: "otherSession" });
    expect(await db.Identity.count({ where: { UserId: ann.id } })).toBe(0);
    expect(clearedCookies()).toEqual(["tir_profile_connect"]);
  });

  test("POST that fails after the hold is read keeps the hold and its cookie for another try", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const token = await holdForProfile(ann.id);
    await signInAs(ann);
    const event = () => confirming(token, { tir_profile_connect: token, tirsession: "current" });
    audited.failing = "identity.connect success";

    await expect(confirmPost(await event())).rejects.toThrow("disk full");
    expect(await db.Identity.count({ where: { UserId: ann.id } })).toBe(0);
    expect(await db.PendingConnect.count()).toBe(1);
    expect(clearedCookies()).toEqual([]);

    audited.failing = null;
    expect(await confirmPost(await event())).toMatchObject({ success: true, outcome: "connected" });
    expect(await db.PendingConnect.count()).toBe(0);
    expect(clearedCookies()).toEqual(["tir_profile_connect"]);
  });

  test("POST and DELETE need a session", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const token = await holdForProfile(ann.id);
    await expect(
      confirmPost(await confirming(token, { tir_profile_connect: token })),
    ).rejects.toThrow("not signed in");
    await expect(confirmDelete(request({ tir_profile_connect: token }))).rejects.toThrow(
      "not signed in",
    );
    expect(await db.PendingConnect.count()).toBe(1);
  });

  test("DELETE drops it for its own account only", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const bob = await db.addUser({ email: "bob@test", UserRoleId: USER });
    const token = await holdForProfile(ann.id);

    await signInAs(bob);
    await confirmDelete(request({ tir_profile_connect: token, tirsession: "current" }));
    expect(await db.PendingConnect.count()).toBe(1);

    await signInAs(ann);
    await confirmDelete(request({ tir_profile_connect: token, tirsession: "current" }));
    expect(await db.PendingConnect.count()).toBe(0);
    expect(await db.Identity.count({ where: { UserId: ann.id } })).toBe(0);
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
