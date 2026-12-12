import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createError } from "h3";
import { ADMIN, USER, authConfig, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

const SECRET = "$pbkdf2-sha256$i=600000,pepper=hmac-sha256$c2FsdA$aGFzaA";
const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };

vi.hoisted(() => {
  Object.assign(globalThis, {
    logger: { info: vi.fn(), notice: vi.fn(), error: vi.fn(), warning: vi.fn() },
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    getQuery: (event: any) => event.query ?? {},
  });
});
vi.mock("../../../server/audit/settings", () => ({
  auditSettings: () => ({ failurePolicy: "strict", trustedProxyDepth: 0, problems: [] }),
}));
const stored = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));
vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: () => Promise.resolve(stored.config),
}));

type User = import("../../../db/models").User;

let db: IdentityDb;
let setAuditActor: typeof import("../../../server/audit/audit").setAuditActor;
let auditLogger: typeof import("../../../server/audit/auditLogger").auditLogger;
let listIdentities: any;
let remove: any;

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addAuditAndSessionTables();
  ({ setAuditActor } = await import("../../../server/audit/audit"));
  ({ auditLogger } = await import("../../../server/audit/auditLogger"));
  vi.stubGlobal("createError", createError);
  listIdentities = (await import("../../../server/api/users/[id]/identities.get")).default;
  remove = (await import("../../../server/api/users/[id]/identities/[identityId].delete")).default;
});

beforeEach(async () => {
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  stored.config = authConfig([OIDC]) as Record<string, unknown>;
  await db.clearAuditAndSessions();
  await db.clear();
});

afterAll(() => db.close());

function requestBy(actor: User, params: Record<string, unknown>) {
  const event = {
    node: { req: { headers: {}, method: "DELETE", socket: { remoteAddress: "10.0.0.9" } } },
    path: "/api/users/1/identities",
    context: { params },
  } as any;
  const checkResult = { UserRoleId: actor.UserRoleId, user: actor, credential: "session" };
  vi.stubGlobal("requireSelfOrAdmin", (_event: unknown, userId: number) => {
    if (actor.id !== userId && actor.UserRoleId !== ADMIN) {
      return Promise.reject(createError({ statusCode: 403 }));
    }
    setAuditActor(event, actor, { id: "a".repeat(64), authMethod: "local" });
    return Promise.resolve(checkResult);
  });
  return event;
}
async function removeBy(actor: User, owner: User, identityId: number) {
  const event = requestBy(actor, { id: String(owner.id), identityId: String(identityId) });
  const sessionId = `session-of-${actor.id}`;
  await db.Session.findOrCreate({
    where: { id: sessionId },
    defaults: { id: sessionId, UserId: actor.id, authMethod: "local", expiresAt: "2999-01-01" },
  });
  event.node.req.headers.cookie = `tirsession=${sessionId}`;
  return remove(event);
}

async function account(email: string, UserRoleId = USER) {
  const user = await db.addUser({ email, UserRoleId });
  await db.Identity.create({ UserId: user.id, kind: "local", secret: SECRET });
  return user;
}
const connected = (user: User, externalKey = `sub-${user.id}`) =>
  db.Identity.create({ UserId: user.id, kind: "oidc", providerUid: OIDC.uid, externalKey });
const placeholderOf = (user: User) =>
  db.Identity.create({
    UserId: user.id,
    kind: "oidc",
    placeholder: true,
    placeholderEmail: user.email,
    pinnedProviderUids: [OIDC.uid],
  });
const named = async () =>
  (await db.auditEntries()).map((entry) => `${entry.action} ${entry.outcome}`);
const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (error) => error.statusCode,
  );

describe("GET /api/users/:id/identities", () => {
  test("lists the person's own Identities without their secrets", async () => {
    const ann = await account("ann@test");
    await placeholderOf(ann);

    const listed = await listIdentities(requestBy(ann, { id: String(ann.id) }));

    expect(listed).toMatchObject([
      { kind: "local", working: true, placeholder: false },
      { kind: "oidc", placeholder: true, bound: false, placeholderEmail: "ann@test" },
    ]);
    expect(JSON.stringify(listed)).not.toContain("pbkdf2");
  });

  test("lists another account's only to an Admin", async () => {
    const admin = await account("admin@test", ADMIN);
    const ann = await account("ann@test");
    expect(await listIdentities(requestBy(admin, { id: String(ann.id) }))).toHaveLength(1);
    expect(await statusOf(listIdentities(requestBy(ann, { id: String(admin.id) })))).toBe(403);
  });

  test.each([["0"], ["-1"], ["abc"], ["1.5"], ["2147483648"]])(
    "refuses the account id %s with a 400",
    async (id) => {
      const ann = await account("ann@test");
      expect(await statusOf(listIdentities(requestBy(ann, { id })))).toBe(400);
    },
  );
});

describe("DELETE /api/users/:id/identities/:identityId", () => {
  test("a person removes their own connected login, the entry names them", async () => {
    const ann = await account("ann@test");
    const sso = await connected(ann);

    expect(await removeBy(ann, ann, sso.id)).toEqual({ success: true });

    expect(await db.Identity.count({ where: { id: sso.id } })).toBe(0);
    expect(await db.auditEntries()).toMatchObject([
      {
        action: "identity.remove",
        outcome: "success",
        actorUserId: ann.id,
        targetUserId: ann.id,
        detail: { kind: "oidc", providerUids: [OIDC.uid], sessionsEnded: false },
      },
    ]);
  });

  test("a person cannot remove a placeholder or the last working login", async () => {
    const ann = await account("ann@test");
    const prepared = await placeholderOf(ann);
    const password = await db.Identity.findOne({ where: { UserId: ann.id, kind: "local" } });
    stored.config = authConfig([{ ...OIDC, enable: false }]) as Record<string, unknown>;

    await expect(removeBy(ann, ann, prepared.id)).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: "An administrator added this sign-in. Ask an administrator to remove it.",
    });
    await expect(removeBy(ann, ann, password!.id)).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: "This is the account's last working sign-in.",
    });
    expect(await named()).toEqual(["identity.remove denied", "identity.remove denied"]);
    expect(await db.Identity.count({ where: { UserId: ann.id } })).toBe(2);
  });

  test("a person cannot reach another account's Identities, and nothing is audited", async () => {
    const ann = await account("ann@test");
    const bob = await account("bob@test");
    const bobs = await connected(bob);
    expect(await statusOf(removeBy(ann, bob, bobs.id))).toBe(403);
    expect(await statusOf(removeBy(ann, ann, bobs.id))).toBe(404);
    expect(await named()).toEqual([]);
    expect(await db.Identity.count({ where: { id: bobs.id } })).toBe(1);
  });

  test("an Identity is found only under the account it belongs to", async () => {
    const admin = await account("admin@test", ADMIN);
    const ann = await account("ann@test");
    const anns = await connected(ann);
    expect(await statusOf(removeBy(admin, admin, anns.id))).toBe(404);
    expect(await db.Identity.count({ where: { id: anns.id } })).toBe(1);
  });

  test("an Admin removes another account's placeholder and ends that account's sessions", async () => {
    const admin = await account("admin@test", ADMIN);
    const ann = await account("ann@test");
    const prepared = await placeholderOf(ann);
    await db.Session.create({
      id: "s".repeat(64),
      UserId: ann.id,
      expiresAt: "2099-01-01T00:00:00.000Z",
      authMethod: "oidc",
    } as any);

    await removeBy(admin, ann, prepared.id);

    expect(await db.Session.count({ where: { UserId: ann.id } })).toBe(0);
    expect(await db.auditEntries()).toMatchObject([
      {
        action: "identity.remove",
        actorUserId: admin.id,
        targetUserId: ann.id,
        detail: { placeholder: true, sessionsEnded: true },
      },
    ]);
  });

  test("an Admin cannot remove a placeholder from their own account", async () => {
    const admin = await account("admin@test", ADMIN);
    const mine = await placeholderOf(admin);
    await expect(removeBy(admin, admin, mine.id)).rejects.toMatchObject({ statusCode: 400 });
    expect(await db.Identity.count({ where: { id: mine.id } })).toBe(1);
  });

  test("refuses a malformed sign-in id with a 400", async () => {
    const ann = await account("ann@test");
    const event = requestBy(ann, { id: String(ann.id), identityId: "x" });
    expect(await statusOf(remove(event))).toBe(400);
  });
});
