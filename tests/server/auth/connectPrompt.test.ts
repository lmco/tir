import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { hashLocalSecret } from "../../../server/auth/localSecret";
import { USER, authConfig, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

type Profile = import("../../../server/auth/externalLogin").ExternalLoginProfile;

const SECRET_KEY = "unit-test-pepper";
const PASSWORD = "Correct-Horse-1!";

await vi.hoisted(async () => {
  const { createError } = await import("h3");
  Object.assign(globalThis, {
    createError,
    useRuntimeConfig: () => ({ secret_key: "unit-test-pepper" }),
    logger: { info: vi.fn(), warning: vi.fn(), error: vi.fn(), debug: vi.fn() },
  });
});
const settings = vi.hoisted(() => ({
  failurePolicy: "strict",
  trustedProxyDepth: 0,
  problems: [],
}));
const stored = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));

vi.mock("../../../server/audit/settings", () => ({ auditSettings: () => settings }));
vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: () => Promise.resolve(stored.config),
}));
vi.mock("h3", async (original) => ({
  ...(await original<typeof import("h3")>()),
  setCookie: vi.fn(),
}));

const { setCookie } = await import("h3");

const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };
const LDAP = { kind: "ldap" as const, uid: "uid-ldap" };
const ANN = "ann@test";
const BOB = "bob@test";

let db: IdentityDb;
let external: { signIn: (event: any, fields?: Partial<Profile>) => Promise<any> };
let local: { authenticate: (event: any, credentials: any) => Promise<any> };
let auditLogger: typeof import("../../../server/audit/auditLogger").auditLogger;
let ConnectPromptError: typeof import("../../../server/auth/connectPromptError").ConnectPromptError;

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addAuditAndSessionTables();
  await db.addPendingConnectTable();
  await db.UserRole.sync();
  for (const name of ["Admin", "User"]) await db.UserRole.create({ name } as any);
  ({ auditLogger } = await import("../../../server/audit/auditLogger"));
  ({ ConnectPromptError } = await import("../../../server/auth/connectPromptError"));
  const { AuthProvider } = await import("../../../server/auth/authProvider");
  class TestProvider extends AuthProvider {
    init = () => Promise.resolve();
    authenticate = () => Promise.resolve(null);
    signIn(event: any, fields: Partial<Profile> = {}) {
      return this.finalizeLogin(event, oidcLogin(fields), false);
    }
  }
  external = new TestProvider();
  const { LocalAuthProvider } = await import("../../../server/auth/localAuthProvider");
  local = new LocalAuthProvider({});
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(setCookie).mockClear();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  stored.config = authConfig([OIDC, LDAP]) as Record<string, unknown>;
  await db.clearAuditAndSessions();
  await db.PendingConnect.destroy({ where: {} });
  await db.clear();
});

afterAll(() => db.close());

const oidcLogin = (fields: Partial<Profile> = {}): Profile => ({
  kind: "oidc",
  providerUid: OIDC.uid,
  externalKey: "sub-ann",
  email: ANN,
  firstName: "Ann",
  lastName: "Example",
  groups: ["staff"],
  grantedRoleId: null,
  ...fields,
});

function request(cookies: Record<string, string> = {}, context: Record<string, unknown> = {}) {
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  return {
    node: {
      req: { headers: { cookie }, method: "POST", socket: { remoteAddress: "10.0.0.9" } },
      res: { getHeader: () => undefined, setHeader: vi.fn() },
    },
    path: "/api/auth/login",
    context,
  } as any;
}

const withPassword = async (email: string) => {
  const user = await db.addUser({ email, UserRoleId: USER });
  await db.Identity.create({
    UserId: user.id,
    kind: "local",
    secret: hashLocalSecret(PASSWORD, SECRET_KEY),
  });
  return user;
};

async function promptedToken(fields: Partial<Profile> = {}) {
  await expect(external.signIn(request(), fields)).rejects.toBeInstanceOf(ConnectPromptError);
  const call = vi.mocked(setCookie).mock.calls.find(([, name]) => name === "tir_connect");
  if (!call) throw new Error("no connect cookie was set");
  vi.mocked(setCookie).mockClear();
  return call[2] as string;
}

const signInLocal = (email: string, token: string) =>
  local.authenticate(request({ tir_connect: token }), { email, password: PASSWORD });
const identitiesOf = (userId: number) => db.Identity.findAll({ where: { UserId: userId } });
const actions = async () =>
  (await db.auditEntries()).map((entry) => `${entry.action} ${entry.outcome}`);

describe("the connect prompt", () => {
  test("a login refused for an existing account's email is held and its cookie set", async () => {
    const ann = await withPassword(ANN);

    const token = await promptedToken();

    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(await db.PendingConnect.findAll()).toMatchObject([
      { UserId: ann.id, externalKey: "sub-ann" },
    ]);
    expect(await identitiesOf(ann.id)).toHaveLength(1);
    expect(await actions()).toEqual([]);
  });

  test("a password sign-in to the named account attaches the login and audits it as that person", async () => {
    const ann = await withPassword(ANN);
    const token = await promptedToken();

    expect(await signInLocal(ANN, token)).toMatchObject({ connect: "connected" });

    const identities = await identitiesOf(ann.id);
    expect(identities.map((identity) => identity.kind).sort()).toEqual(["local", "oidc"]);
    const entries = await db.auditEntries();
    expect(entries.map((entry) => `${entry.action} ${entry.outcome}`)).toEqual([
      "auth.login success",
      "identity.connect success",
    ]);
    expect(entries[1]).toMatchObject({
      actorUserId: ann.id,
      actorAuthMethod: "local",
      targetType: "Identity",
      targetUserId: ann.id,
      detail: { providerUid: OIDC.uid, externalKey: "sub-ann", through: "connect prompt" },
    });
    expect(entries[1].sessionRef).toBe(entries[0].sessionRef);
    expect(await db.PendingConnect.count()).toBe(0);

    const again = await external.signIn(request());
    expect(again.user.id).toBe(ann.id);
  });

  test("a sign-in to another account attaches nothing and leaves a refused entry", async () => {
    const ann = await withPassword(ANN);
    const bob = await withPassword(BOB);
    const token = await promptedToken();

    expect(await signInLocal(BOB, token)).toMatchObject({ connect: "otherAccount" });

    expect(await identitiesOf(ann.id)).toHaveLength(1);
    expect(await identitiesOf(bob.id)).toHaveLength(1);
    expect(await db.PendingConnect.count()).toBe(0);
    const denied = (await db.auditEntries()).find((entry) => entry.outcome === "denied");
    expect(denied).toMatchObject({
      action: "identity.connect",
      actorUserId: bob.id,
      targetUserId: ann.id,
      relatedUserId: bob.id,
      detail: { reason: "otherAccount" },
    });
  });

  test("a sign-in after ten minutes attaches nothing", async () => {
    const ann = await withPassword(ANN);
    const token = await promptedToken();
    await db.PendingConnect.update(
      { expiresAt: new Date(Date.now() - 1000).toISOString() },
      { where: {} },
    );

    expect(await signInLocal(ANN, token)).toMatchObject({ connect: "expired" });

    expect(await identitiesOf(ann.id)).toHaveLength(1);
    const denied = (await db.auditEntries()).find((entry) => entry.outcome === "denied");
    expect(denied).toMatchObject({ detail: { reason: "expired" } });
  });

  test("a sign-in through another external Identity of the account attaches it", async () => {
    const ann = await withPassword(ANN);
    await db.Identity.create({
      UserId: ann.id,
      kind: "ldap",
      providerUid: LDAP.uid,
      externalKey: "k",
    });
    const token = await promptedToken();

    const throughLdap = await external.signIn(request({ tir_connect: token }), {
      kind: "ldap",
      providerUid: LDAP.uid,
      externalKey: "k",
    });

    expect(throughLdap).toMatchObject({ user: { id: ann.id }, connect: "connected" });
    const oidc = (await identitiesOf(ann.id)).filter((identity) => identity.kind === "oidc");
    expect(oidc).toMatchObject([{ externalKey: "sub-ann", providerUid: OIDC.uid }]);
    expect(await actions()).toEqual(["auth.login success", "identity.connect success"]);
  });

  test("a sign-in without the cookie attaches nothing and keeps the hold for its owner", async () => {
    const ann = await withPassword(ANN);
    await promptedToken();
    const signedIn = await local.authenticate(request(), { email: ANN, password: PASSWORD });
    expect(signedIn.connect).toBeNull();
    expect(await identitiesOf(ann.id)).toHaveLength(1);
    expect(await db.PendingConnect.count()).toBe(1);
  });
});

describe("connecting from the profile through a provider", () => {
  const connectAs = async (user: { id: number; email: string }, fields: Partial<Profile> = {}) => {
    const { setAuditActor } = await import("../../../server/audit/audit");
    const event = request({}, { connectFor: { sessionId: "current", user } });
    setAuditActor(event, user, { id: "current", authMethod: "local" });
    return external.signIn(event, fields);
  };

  test("attaches a login with a different email to the signed-in account and audits it", async () => {
    const ann = await withPassword(ANN);
    const result = await connectAs(ann, { email: "elsewhere@test", externalKey: "sub-2" });

    expect(result).toEqual({ sessionId: "current", user: ann, connect: "connected" });
    expect((await identitiesOf(ann.id)).map((identity) => identity.kind).sort()).toEqual([
      "local",
      "oidc",
    ]);
    expect(await db.Session.count()).toBe(0);
    expect(await db.auditEntries()).toMatchObject([
      {
        action: "identity.connect",
        outcome: "success",
        actorUserId: ann.id,
        targetUserId: ann.id,
        detail: { through: "profile", externalKey: "sub-2" },
      },
    ]);
  });

  test("refuses a login another account holds and writes a refused entry", async () => {
    const ann = await withPassword(ANN);
    const bob = await withPassword(BOB);
    await db.Identity.create({
      UserId: bob.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-bob",
    });

    await expect(connectAs(ann, { externalKey: "sub-bob" })).rejects.toMatchObject({
      outcome: "keyHeldByAnotherAccount",
      message: "This login is already connected to another account.",
    });
    expect(await identitiesOf(ann.id)).toHaveLength(1);
    expect(await actions()).toEqual(["identity.connect denied"]);
  });

  test("refuses a second sign-in through a provider the account already holds", async () => {
    const ann = await withPassword(ANN);
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-first",
    });

    await expect(
      connectAs(ann, { email: "two@test", externalKey: "sub-two" }),
    ).rejects.toMatchObject({
      outcome: "providerAlreadyHeld",
      message: "This account already has a sign-in through this provider.",
    });
    expect(await identitiesOf(ann.id)).toHaveLength(2);
    expect(await actions()).toEqual(["identity.connect denied"]);
  });
});
