import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createError } from "h3";
import { DateTime } from "luxon";
import type { Transaction } from "sequelize";
import {
  ADMIN,
  USER,
  authConfig,
  openIdentityDb,
  previewedBind,
  untilALockIsAwaited,
  type IdentityDb,
} from "../helpers/identityDb";

const SECRET = "$pbkdf2-sha256$i=600000,pepper=hmac-sha256$c2FsdA$aGFzaA";
const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };
const LDAP = { kind: "ldap" as const, uid: "uid-ldap" };
const BOUND_AT = "2026-12-10T15:00:00.000Z";
const BEFORE = "2026-12-10T14:00:00.000Z";
const SINCE = "2026-12-10T16:00:00.000Z";
const JUST_BEFORE_BOUND_AT = "2026-12-10T14:59:59.999Z";
const BOUND_AT_IN_BERLIN = "2026-12-10T17:00:00.000+02:00";
const LOCKOUT = "This change would leave no administrator able to sign in.";

type User = import("../../../db/models").User;

const signedIn = vi.hoisted(() => ({ actor: null as any, sessionId: "" }));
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
vi.mock("~/server/utils/permissionCheck", () => ({
  requireSessionUser: () => {
    const { actor } = signedIn;
    return Promise.resolve({ user: actor, UserRoleId: actor.UserRoleId, credential: "session" });
  },
}));

let db: IdentityDb;
let setAuditActor: typeof import("../../../server/audit/audit").setAuditActor;
let auditLogger: typeof import("../../../server/audit/auditLogger").auditLogger;
let preview: any;
let reset: any;
let createToken: any;
let lockAccount: typeof import("../../../server/auth/accountLock").lockAccount;

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addAuditAndSessionTables();
  await db.addConnectTables();
  await db.addTokenTable();
  db.Token.addHook("beforeCreate", (token) => {
    if (!token.creationDate) token.creationDate = new Date().toISOString();
  });
  ({ setAuditActor } = await import("../../../server/audit/audit"));
  ({ auditLogger } = await import("../../../server/audit/auditLogger"));
  vi.stubGlobal("createError", createError);
  preview = (await import("../../../server/api/users/[id]/identities/[identityId]/reset.get"))
    .default;
  reset = (await import("../../../server/api/users/[id]/identities/[identityId]/reset.post"))
    .default;
  createToken = (await import("../../../server/api/users/tokens/index.post")).default;
  ({ lockAccount } = await import("../../../server/auth/accountLock"));
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  stored.config = authConfig([OIDC, LDAP]) as Record<string, unknown>;
  (stored.config.oidc as any[])[0].label = "Corporate SSO";
  (stored.config.ldap as any[])[0].label = "Directory";
  await db.Token.destroy({ where: {} });
  await db.clearAuditAndSessions();
  await db.clear();
});

afterAll(() => db.close());

async function signedInAs(actor: User) {
  const sessionId = `session-of-${actor.id}`;
  await db.Session.findOrCreate({
    where: { id: sessionId },
    defaults: { id: sessionId, UserId: actor.id, authMethod: "local", expiresAt: "2999-01-01" },
  });
  return sessionId;
}

function requestBy(actor: User, sessionId: string, parts: Record<string, unknown> = {}) {
  const event = {
    node: {
      req: {
        headers: { cookie: `tirsession=${sessionId}` },
        method: "POST",
        socket: { remoteAddress: "10.0.0.9" },
      },
    },
    path: "/api/users/1/identities/1/reset",
    context: { params: parts.params },
    query: parts.query,
    body: parts.body,
  } as any;
  vi.stubGlobal("requireAdmin", () => {
    if (actor.UserRoleId !== ADMIN) {
      return Promise.reject(
        createError({ statusCode: 403, statusMessage: "Administrator role required." }),
      );
    }
    setAuditActor(event, actor, { id: sessionId, authMethod: "local" });
    return Promise.resolve({ user: actor, UserRoleId: actor.UserRoleId, credential: "session" });
  });
  signedIn.actor = actor;
  setAuditActor(event, actor, { id: sessionId, authMethod: "local" });
  return event;
}

const paramsOf = (owner: User, identityId: number) => ({
  id: String(owner.id),
  identityId: String(identityId),
});

async function previewBy(actor: User, owner: User, identityId: number, keep?: string) {
  const sessionId = await signedInAs(actor);
  return preview(
    requestBy(actor, sessionId, {
      params: paramsOf(owner, identityId),
      query: keep === undefined ? {} : { keep },
    }),
  );
}

async function confirmed(identityId: number, keep: number[] = []) {
  const previewed = await previewedBind(db, identityId);
  return {
    keep,
    providerUid: previewed.providerUid ?? OIDC.uid,
    externalKey: previewed.externalKey ?? "sub-shown-in-the-preview",
    boundAt: previewed.boundAt ?? BOUND_AT,
    addedSinceBind: previewed.addedSinceBind,
  };
}

async function resetBy(actor: User, owner: User, identityId: number, keep: number[] = []) {
  const sessionId = await signedInAs(actor);
  const body = await confirmed(identityId, keep);
  return reset(requestBy(actor, sessionId, { params: paramsOf(owner, identityId), body }));
}

const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (error) => [error.statusCode, error.statusMessage],
  );

async function admin(email = "admin@test") {
  const user = await db.addUser({ email, UserRoleId: ADMIN });
  await db.Identity.create({ UserId: user.id, kind: "local", secret: SECRET });
  return user;
}

const wronglyBound = (user: User, fields: Record<string, unknown> = {}) =>
  db.Identity.create({
    UserId: user.id,
    kind: "oidc",
    placeholder: true,
    placeholderEmail: user.email,
    pinnedProviderUids: [OIDC.uid],
    providerUid: OIDC.uid,
    externalKey: "sub-wrong-person",
    boundAt: BOUND_AT,
    lastLogin: SINCE,
    ...fields,
  });

async function at(row: any, creationDate: string) {
  await row.update({ creationDate });
  return row;
}

let nextToken = 0;
const tokenAt = (user: User, creationDate: string) => {
  nextToken++;
  return db.Token.create({
    UserId: user.id,
    name: `token ${nextToken}`,
    prefix: `tir_${nextToken}`,
    tokenHash: `hash-${nextToken}`,
    expiresAt: "2999-01-01T00:00:00.000Z",
    creationDate,
    lastUpdate: creationDate,
  });
};

const entryAbout = (
  user: User,
  time: string,
  action = "user.email.change",
  transaction?: Transaction,
) =>
  db.AuditLog.create(
    {
      time,
      action,
      outcome: "success",
      actorUserId: null,
      actorLabel: "someone@test",
      actorAuthMethod: null,
      actorIdentityId: null,
      targetType: "User",
      targetId: String(user.id),
      targetLabel: user.email,
      targetUserId: user.id,
      relatedUserId: null,
      sourceIp: null,
      sessionRef: null,
      userAgent: null,
      method: null,
      route: null,
      instance: null,
      detail: null,
    },
    { transaction },
  );

const entryBy = (user: User, time: string, action: string, targetUserId: number | null) =>
  db.AuditLog.create({
    time,
    action,
    outcome: "success",
    actorUserId: user.id,
    actorLabel: user.email,
    actorAuthMethod: "oidc",
    actorIdentityId: null,
    targetType: "User",
    targetId: targetUserId === null ? null : String(targetUserId),
    targetLabel: null,
    targetUserId,
    relatedUserId: null,
    sourceIp: null,
    sessionRef: null,
    userAgent: null,
    method: null,
    route: null,
    instance: null,
    detail: null,
  });

async function scene() {
  const resetter = await admin();
  const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
  const placeholder = await wronglyBound(ann);
  const added = await at(
    await db.Identity.create({
      UserId: ann.id,
      kind: "ldap",
      providerUid: LDAP.uid,
      externalKey: "uid=wrong",
      boundAt: SINCE,
    }),
    SINCE,
  );
  const local = await at(
    await db.Identity.create({
      UserId: ann.id,
      kind: "local",
      secret: SECRET,
      passwordChangedAt: SINCE,
    }),
    SINCE,
  );
  const olderToken = await tokenAt(ann, BEFORE);
  const newerToken = await tokenAt(ann, SINCE);
  await db.Session.create({
    id: "session-of-the-wrong-person",
    UserId: ann.id,
    authMethod: "oidc",
    expiresAt: "2999-01-01",
  });
  return { resetter, ann, placeholder, added, local, olderToken, newerToken };
}

const resetEntries = async () =>
  (await db.auditEntries()).filter((entry) => entry.action === "identity.reset");

describe("GET /api/users/:id/identities/:identityId/reset", () => {
  test("describes the reset with provider labels and writes nothing", async () => {
    const { resetter, ann, placeholder, added } = await scene();

    const described = await previewBy(resetter, ann, placeholder.id);

    expect(described).toEqual({
      identityId: placeholder.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      providerLabels: ["Corporate SSO"],
      externalKey: "sub-wrong-person",
      boundAt: BOUND_AT,
      placeholderEmail: "ann@test",
      pinnedProviderLabels: ["Corporate SSO"],
      addedSinceBind: [
        expect.objectContaining({
          id: added.id,
          kind: "ldap",
          providerLabels: ["Directory"],
          providerUid: LDAP.uid,
          externalKey: "uid=wrong",
        }),
        expect.objectContaining({
          kind: "local",
          providerLabels: [],
          providerUid: null,
          externalKey: null,
        }),
      ],
      removedIds: [added.id],
      keptIds: [],
      passwordsCleared: 1,
      tokensRevoked: [expect.objectContaining({ name: "token 2" })],
      sessionsEnded: 1,
      workingSignInAfter: true,
      ownAccount: false,
    });
    expect((await db.Identity.findByPk(placeholder.id))!.externalKey).toBe("sub-wrong-person");
    expect(await db.Token.count()).toBe(2);
    expect(await db.Session.count({ where: { UserId: ann.id } })).toBe(1);
    expect(await db.auditEntries()).toEqual([]);
  });

  test("describes the reset with the sign-ins the Admin keeps", async () => {
    const { resetter, ann, placeholder, added } = await scene();
    const described = await previewBy(resetter, ann, placeholder.id, String(added.id));
    expect(described).toMatchObject({ removedIds: [], keptIds: [added.id] });
  });

  test("states a refusal the way the reset would", async () => {
    const { resetter, ann, local } = await scene();
    expect(await statusOf(previewBy(resetter, ann, local.id))).toEqual([
      400,
      "Only a sign-in an administrator added can be reset.",
    ]);
    expect(await statusOf(previewBy(resetter, ann, 999999))).toEqual([404, "Sign-in not found."]);
  });

  test("names the sign-ins that may be kept with a lockout refusal, and keeping one passes", async () => {
    const only = await db.addUser({ email: "only@test", UserRoleId: ADMIN });
    const placeholder = await wronglyBound(only, { pinnedProviderUids: ["uid-deleted"] });
    const added = await at(
      await db.Identity.create({
        UserId: only.id,
        kind: "ldap",
        providerUid: LDAP.uid,
        externalKey: "uid=only",
        boundAt: SINCE,
      }),
      SINCE,
    );

    const refusal = await previewBy(only, only, placeholder.id).catch((error) => error);
    expect([refusal.statusCode, refusal.statusMessage]).toEqual([400, LOCKOUT]);
    expect(refusal.data).toEqual({
      keepable: [
        {
          id: added.id,
          kind: "ldap",
          providerLabels: ["Directory"],
          providerUid: LDAP.uid,
          externalKey: "uid=only",
          placeholder: false,
          creationDate: SINCE,
        },
      ],
    });

    const kept = await previewBy(only, only, placeholder.id, String(added.id));
    expect(kept).toMatchObject({ removedIds: [], keptIds: [added.id], ownAccount: true });
    expect(await db.auditEntries()).toEqual([]);
  });

  test("refuses the only Admin's own reset at an enabled provider, and keeping a sign-in added since passes", async () => {
    const only = await db.addUser({ email: "only@test", UserRoleId: ADMIN });
    const placeholder = await wronglyBound(only);
    const added = await at(
      await db.Identity.create({
        UserId: only.id,
        kind: "ldap",
        providerUid: LDAP.uid,
        externalKey: "uid=only",
        boundAt: SINCE,
      }),
      SINCE,
    );

    const refusal = await previewBy(only, only, placeholder.id).catch((error) => error);
    expect([refusal.statusCode, refusal.statusMessage]).toEqual([400, LOCKOUT]);
    expect(refusal.data.keepable.map((identity: { id: number }) => identity.id)).toEqual([
      added.id,
    ]);
    const kept = await previewBy(only, only, placeholder.id, String(added.id));
    expect(kept).toMatchObject({ keptIds: [added.id], ownAccount: true });
  });

  test("is only for an Admin", async () => {
    const { ann, placeholder } = await scene();
    expect((await statusOf(previewBy(ann, ann, placeholder.id)))[0]).toBe(403);
  });

  test.each([["abc"], ["1,"], [",1"], ["1;2"]])("refuses keep=%s with a 400", async (keep) => {
    const { resetter, ann, placeholder } = await scene();
    expect((await statusOf(previewBy(resetter, ann, placeholder.id, keep)))[0]).toBe(400);
  });
});

describe("POST /api/users/:id/identities/:identityId/reset", () => {
  test("resets the placeholder and writes identity.reset naming the key, the provider and what changed", async () => {
    const { resetter, ann, placeholder, added, local, newerToken } = await scene();

    expect(await resetBy(resetter, ann, placeholder.id)).toEqual({
      success: true,
      signedOut: false,
    });

    const [entry] = await resetEntries();
    expect(entry).toMatchObject({
      outcome: "success",
      actorUserId: resetter.id,
      targetType: "Identity",
      targetId: String(placeholder.id),
      targetUserId: ann.id,
      detail: {
        kind: "oidc",
        providerUid: OIDC.uid,
        externalKey: "sub-wrong-person",
        boundAt: BOUND_AT,
        lastLogin: SINCE,
        placeholderEmail: "ann@test",
        removed: [expect.objectContaining({ id: added.id, externalKey: "uid=wrong" })],
        kept: [],
        passwordsCleared: [expect.objectContaining({ id: local.id, kind: "local" })],
        tokensRevoked: [expect.objectContaining({ id: newerToken.id, name: newerToken.name })],
        sessionsEnded: 1,
        roleUnchanged: true,
      },
    });
    expect(JSON.stringify(entry.detail)).not.toContain("pbkdf2");
    const tokenEntries = (await db.auditEntries()).filter((e) => e.action === "token.delete");
    expect(tokenEntries).toMatchObject([
      { targetId: String(newerToken.id), detail: { reason: "sign-in reset" } },
    ]);
    expect(await db.Session.count({ where: { UserId: ann.id } })).toBe(0);
  });

  test("keeps the sign-ins the Admin chose and names them", async () => {
    const { resetter, ann, placeholder, added } = await scene();
    await resetBy(resetter, ann, placeholder.id, [added.id]);
    expect(await db.Identity.findByPk(added.id)).not.toBeNull();
    expect((await resetEntries())[0].detail).toMatchObject({
      removed: [],
      kept: [expect.objectContaining({ id: added.id })],
    });
  });

  test("lists the entries about the account from the bind instant on, for a bind stamped with an offset", async () => {
    const { resetter, ann, placeholder } = await scene();
    await placeholder.update({ boundAt: BOUND_AT_IN_BERLIN });
    await entryAbout(ann, BEFORE);
    await entryAbout(ann, JUST_BEFORE_BOUND_AT, "user.role.change");
    const since = await entryAbout(ann, BOUND_AT, "token.create");
    await entryBy(ann, SINCE, "user.delete", 4242);
    await entryBy(ann, SINCE, "user.delete", 4243);
    await entryBy(ann, SINCE, "provider.update", null);
    await entryBy(ann, BEFORE, "user.delete", 4244);

    await resetBy(resetter, ann, placeholder.id);

    expect((await resetEntries())[0].detail.sinceBind).toEqual({
      aboutTheAccount: {
        entries: [
          {
            id: since.id,
            time: BOUND_AT,
            action: "token.create",
            outcome: "success",
            actorLabel: "someone@test",
            targetType: "User",
            targetId: String(ann.id),
          },
        ],
        total: 1,
        omitted: 0,
      },
      byTheAccountElsewhere: { total: 3, byAction: { "user.delete": 2, "provider.update": 1 } },
    });
  });

  test("lists at most 200 entries about the account and counts the rest, reading at most 200 rows", async () => {
    const { resetter, ann, placeholder } = await scene();
    const bind = Date.parse(BOUND_AT);
    for (let i = 1; i <= 300; i++) {
      const before = new Date(bind - i * 1000).toISOString();
      await entryAbout(ann, before);
      if (i <= 50) await entryBy(ann, before, "user.delete", 4242);
    }
    const start = Date.parse(SINCE);
    for (let i = 0; i < 205; i++) {
      await entryAbout(ann, new Date(start + i * 1000).toISOString());
    }
    await entryBy(ann, SINCE, "user.delete", 4243);
    const findAll = db.AuditLog.findAll.bind(db.AuditLog) as (...args: any[]) => Promise<any[]>;
    const rowsRead: number[] = [];
    vi.spyOn(db.AuditLog, "findAll").mockImplementation(async (...args: any[]) => {
      const rows = await findAll(...args);
      rowsRead.push(rows.length);
      return rows as any;
    });

    await resetBy(resetter, ann, placeholder.id);

    expect(rowsRead).toEqual([200]);
    vi.mocked(db.AuditLog.findAll).mockRestore();
    const { aboutTheAccount, byTheAccountElsewhere } = (await resetEntries())[0].detail.sinceBind;
    expect(aboutTheAccount.entries).toHaveLength(200);
    expect(aboutTheAccount.entries[0].time).toBe(new Date(start).toISOString());
    expect(aboutTheAccount).toMatchObject({ total: 205, omitted: 5 });
    expect(byTheAccountElsewhere).toEqual({ total: 1, byAction: { "user.delete": 1 } });
  }, 30_000);

  test("states the entries, the total and the omitted count from one read when an entry lands between the reads", async () => {
    const { resetter, ann, placeholder } = await scene();
    await entryAbout(ann, SINCE);
    const findAll = db.AuditLog.findAll.bind(db.AuditLog) as (...args: any[]) => Promise<any[]>;
    vi.spyOn(db.AuditLog, "findAll").mockImplementationOnce(async (options: any) => {
      const rows = await findAll(options);
      await entryAbout(ann, SINCE, "user.role.change", options.transaction);
      return rows as any;
    });

    await resetBy(resetter, ann, placeholder.id);

    vi.mocked(db.AuditLog.findAll).mockRestore();
    const { aboutTheAccount } = (await resetEntries())[0].detail.sinceBind;
    expect(aboutTheAccount.entries.map((entry: any) => entry.action)).toEqual([
      "user.email.change",
    ]);
    expect(aboutTheAccount).toMatchObject({ total: 1, omitted: 0 });
  });

  test("resets a placeholder bound to a login key longer than 1000 characters", async () => {
    const { resetter, ann, placeholder } = await scene();
    const longKey = "k".repeat(1500);
    await placeholder.update({ externalKey: longKey });

    expect(await resetBy(resetter, ann, placeholder.id)).toEqual({
      success: true,
      signedOut: false,
    });
    expect(await db.Identity.findByPk(placeholder.id)).toMatchObject({
      externalKey: null,
      rejectedKeys: [{ providerUid: OIDC.uid, externalKey: longKey }],
    });
  });

  test("an Admin resets their own placeholder and is signed out", async () => {
    const own = await db.addUser({ email: "own@test", UserRoleId: ADMIN });
    const placeholder = await wronglyBound(own);
    await admin("second@test");

    expect(await resetBy(own, own, placeholder.id)).toEqual({ success: true, signedOut: true });
    expect(await db.Session.count({ where: { UserId: own.id } })).toBe(0);
  });

  test("the only Admin with a password set before the bind resets their own placeholder", async () => {
    const only = await db.addUser({ email: "only@test", UserRoleId: ADMIN });
    const placeholder = await wronglyBound(only);
    await at(
      await db.Identity.create({
        UserId: only.id,
        kind: "local",
        secret: SECRET,
        passwordChangedAt: BEFORE,
      }),
      BEFORE,
    );

    expect(await resetBy(only, only, placeholder.id)).toEqual({ success: true, signedOut: true });
  });

  test("an Admin resets the placeholder of the sole other Admin", async () => {
    const resetter = await admin();
    const other = await db.addUser({ email: "other@test", UserRoleId: ADMIN });
    const placeholder = await wronglyBound(other);

    expect(await resetBy(resetter, other, placeholder.id)).toEqual({
      success: true,
      signedOut: false,
    });
  });

  test("is refused for the only Admin's own placeholder bound at an enabled provider, with a denied entry", async () => {
    const only = await db.addUser({ email: "only@test", UserRoleId: ADMIN });
    const placeholder = await wronglyBound(only);
    const sessionId = await signedInAs(only);

    expect(await statusOf(resetBy(only, only, placeholder.id))).toEqual([400, LOCKOUT]);
    expect(await db.Identity.findByPk(placeholder.id)).toMatchObject({
      providerUid: OIDC.uid,
      externalKey: "sub-wrong-person",
    });
    expect(await db.Session.findByPk(sessionId)).not.toBeNull();
    expect(await resetEntries()).toMatchObject([
      { outcome: "denied", detail: { reason: "lockoutGuard", keep: [] } },
    ]);
  });

  test("is refused when no Admin could sign in afterwards, with a denied entry", async () => {
    const only = await db.addUser({ email: "only@test", UserRoleId: ADMIN });
    const placeholder = await wronglyBound(only, { pinnedProviderUids: ["uid-deleted"] });
    await at(
      await db.Identity.create({
        UserId: only.id,
        kind: "local",
        secret: SECRET,
        passwordChangedAt: SINCE,
      }),
      BEFORE,
    );

    expect(await statusOf(resetBy(only, only, placeholder.id))).toEqual([400, LOCKOUT]);
    expect((await db.Identity.findByPk(placeholder.id))!.externalKey).toBe("sub-wrong-person");
    expect(await resetEntries()).toMatchObject([
      { outcome: "denied", detail: { reason: "lockoutGuard", keep: [] } },
    ]);
  });

  test.each([
    ["one that did not begin as a placeholder", "local", 400],
    ["a placeholder no longer bound to the login previewed", "unbound", 409],
    ["one kept that was not added since the bind", "keepOlder", 400],
  ])("refuses %s with a denied entry", async (_case, kind, statusCode) => {
    const { resetter, ann, placeholder, local } = await scene();
    const unbound = await db.Identity.create({
      UserId: ann.id,
      kind: "ldap",
      placeholder: true,
      placeholderEmail: "ann.second@test",
      pinnedProviderUids: [LDAP.uid],
    });
    await at(unbound, BEFORE);
    const attempt =
      kind === "local"
        ? resetBy(resetter, ann, local.id)
        : kind === "unbound"
          ? resetBy(resetter, ann, unbound.id)
          : resetBy(resetter, ann, placeholder.id, [unbound.id]);
    expect((await statusOf(attempt))[0]).toBe(statusCode);
    expect(await resetEntries()).toMatchObject([{ outcome: "denied" }]);
  });

  test("an unknown sign-in is not found and writes no entry", async () => {
    const { resetter, ann } = await scene();
    expect((await statusOf(resetBy(resetter, ann, 999999)))[0]).toBe(404);
    expect(await resetEntries()).toEqual([]);
  });

  test("is only for an Admin", async () => {
    const { ann, placeholder } = await scene();
    expect((await statusOf(resetBy(ann, ann, placeholder.id)))[0]).toBe(403);
    expect((await db.Identity.findByPk(placeholder.id))!.externalKey).toBe("sub-wrong-person");
  });

  test.each([
    [{ keep: "1" }],
    [{ keep: [0] }],
    [{ keep: [1.5] }],
    [{ other: true }],
    [{ externalKey: undefined }],
    [{ providerUid: "" }],
    [{ boundAt: null }],
    [{ addedSinceBind: undefined }],
    [{ addedSinceBindIds: [] }],
    [{ addedSinceBind: [3] }],
    [{ addedSinceBind: [{ id: 0, providerUid: null, externalKey: null }] }],
    [{ addedSinceBind: [{ id: 3, providerUid: "", externalKey: null }] }],
    [{ addedSinceBind: [{ id: 3, providerUid: null }] }],
  ])("refuses the body with %j with a 400", async (change) => {
    const { resetter, ann, placeholder } = await scene();
    const sessionId = await signedInAs(resetter);
    const body = { ...(await confirmed(placeholder.id)), ...change };
    const event = requestBy(resetter, sessionId, { params: paramsOf(ann, placeholder.id), body });
    expect((await statusOf(reset(event)))[0]).toBe(400);
    expect((await db.Identity.findByPk(placeholder.id))!.externalKey).toBe("sub-wrong-person");
  });
});

describe("POST /api/users/:id/identities/:identityId/reset after the preview", () => {
  const CHANGED = "This sign-in changed since you opened the dialog. Close it and check again.";

  async function confirmStale(
    change: (shown: Awaited<ReturnType<typeof scene>>) => Promise<unknown>,
    { keepAddedWaiting = false } = {},
  ) {
    const shown = await scene();
    const keep: number[] = [];
    if (keepAddedWaiting) {
      const waiting = await db.Identity.create({
        UserId: shown.ann.id,
        kind: "ldap",
        placeholder: true,
        placeholderEmail: shown.ann.email,
        pinnedProviderUids: [LDAP.uid],
      });
      keep.push((await at(waiting, SINCE)).id);
    }
    const sessionId = await signedInAs(shown.resetter);
    const body = await confirmed(shown.placeholder.id, keep);
    await change(shown);
    const identities = async () =>
      (await db.Identity.findAll({ order: [["id", "ASC"]] })).map((row) =>
        row.get({ plain: true }),
      );
    const before = await identities();
    const attempt = reset(
      requestBy(shown.resetter, sessionId, {
        params: paramsOf(shown.ann, shown.placeholder.id),
        body,
      }),
    );
    expect(await statusOf(attempt)).toEqual([409, CHANGED]);
    expect(await identities()).toEqual(before);
    expect(await db.Token.count({ where: { UserId: shown.ann.id } })).toBe(2);
    expect(await db.Session.count({ where: { UserId: shown.ann.id } })).toBe(1);
    expect(await resetEntries()).toMatchObject([
      {
        outcome: "denied",
        actorUserId: shown.resetter.id,
        targetId: String(shown.placeholder.id),
        targetUserId: shown.ann.id,
        detail: { reason: "changedSincePreview", keep },
      },
    ]);
  }

  test("refuses with a 409 and a denied entry when another login is bound now", async () => {
    await confirmStale(({ placeholder }) =>
      placeholder.update({ externalKey: "sub-right-person", boundAt: BOUND_AT }),
    );
  });

  test("refuses with a 409 and a denied entry when the sign-in was bound again since", async () => {
    await confirmStale(({ placeholder }) =>
      placeholder.update({ boundAt: "2026-12-11T15:00:00.000Z" }),
    );
  });

  test("refuses with a 409 and a denied entry when a sign-in was added since the preview", async () => {
    await confirmStale(async ({ ann }) =>
      at(
        await db.Identity.create({
          UserId: ann.id,
          kind: "ldap",
          providerUid: LDAP.uid,
          externalKey: "uid=added-after-the-preview",
          boundAt: SINCE,
        }),
        SINCE,
      ),
    );
  });

  test("refuses with a 409 and a denied entry when a kept sign-in added since was bound behind the preview", async () => {
    await confirmStale(
      async ({ ann }) => {
        const waiting = await db.Identity.findOne({
          where: { UserId: ann.id, placeholder: true, kind: "ldap" },
        });
        await waiting!.update({
          providerUid: LDAP.uid,
          externalKey: "uid=bound-behind-the-preview",
          boundAt: new Date().toISOString(),
        });
      },
      { keepAddedWaiting: true },
    );
  });

  test("refuses with a 409 and a denied entry when a sign-in added since is bound to another login now", async () => {
    await confirmStale(({ added }) => added.update({ externalKey: "uid=another-login" }));
  });
});

const tokenCreateBy = (ann: User, sessionId: string) =>
  createToken(
    requestBy(ann, sessionId, {
      body: {
        name: "made by the wrong person",
        expiresAt: DateTime.now().plus({ days: 10 }).toISODate(),
      },
    }),
  );

describe("a token create overlapping a reset", () => {
  test("leaves the account no token made since the bind, whichever finishes first", async () => {
    for (let round = 0; round < 3; round++) {
      await db.Token.destroy({ where: {} });
      await db.clearAuditAndSessions();
      await db.clear();
      const { resetter, ann, placeholder, olderToken } = await scene();
      const resetterSession = await signedInAs(resetter);
      const body = await confirmed(placeholder.id);

      const settled = await Promise.allSettled([
        tokenCreateBy(ann, "session-of-the-wrong-person"),
        reset(
          requestBy(resetter, resetterSession, { params: paramsOf(ann, placeholder.id), body }),
        ),
      ]);

      expect(settled[1].status).toBe("fulfilled");
      if (settled[0].status === "rejected") {
        expect(settled[0].reason.statusCode).toBe(401);
      }
      expect((await db.Token.findAll({ where: { UserId: ann.id } })).map((t) => t.id)).toEqual([
        olderToken.id,
      ]);
    }
  });
});

describe.runIf(process.env.IDENTITY_TEST_POSTGRES_URL)("a write waiting on a reset", () => {
  test("finds its session ended and creates nothing", async () => {
    const { resetter, ann, placeholder, olderToken } = await scene();
    const resetterSession = await signedInAs(resetter);
    const body = await confirmed(placeholder.id);
    const findByPk = db.User.findByPk.bind(db.User) as (...args: any[]) => Promise<any>;
    let arrived!: () => void;
    let release!: () => void;
    const atLock = new Promise<void>((resolve) => (arrived = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    let paused = false;
    vi.spyOn(db.User, "findByPk").mockImplementation(async (...args: any[]) => {
      if (!paused && args[1]?.lock) {
        paused = true;
        arrived();
        await gate;
      }
      return findByPk(...args);
    });

    const creating = tokenCreateBy(ann, "session-of-the-wrong-person");
    await atLock;
    const resetting = reset(
      requestBy(resetter, resetterSession, { params: paramsOf(ann, placeholder.id), body }),
    );
    expect(await resetting).toEqual({ success: true, signedOut: false });
    release();

    await expect(creating).rejects.toMatchObject({ statusCode: 401 });
    expect((await db.Token.findAll({ where: { UserId: ann.id } })).map((t) => t.id)).toEqual([
      olderToken.id,
    ]);
  });
  test("a reset by a session that a reset ended while it waited is refused and resets nothing", async () => {
    const { resetter, ann, placeholder } = await scene();
    await ann.update({ UserRoleId: ADMIN });
    const bob = await db.addUser({ email: "bob@test", UserRoleId: USER });
    await db.Identity.create({ UserId: bob.id, kind: "local", secret: SECRET });
    const bobs = await wronglyBound(bob, { externalKey: "sub-bob" });
    const resetterSession = await signedInAs(resetter);
    const annsBody = await confirmed(placeholder.id);
    const bobsBody = await confirmed(bobs.id);
    const destroy = db.ConnectIntent.destroy.bind(db.ConnectIntent) as (...args: any[]) => any;
    let arrived!: () => void;
    let release!: () => void;
    const atCommit = new Promise<void>((resolve) => (arrived = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(db.ConnectIntent, "destroy").mockImplementationOnce(async (...args: any[]) => {
      arrived();
      await gate;
      return destroy(...args);
    });

    const resetting = reset(
      requestBy(resetter, resetterSession, {
        params: paramsOf(ann, placeholder.id),
        body: annsBody,
      }),
    );
    await atCommit;
    const resettingBobs = reset(
      requestBy(ann, "session-of-the-wrong-person", {
        params: paramsOf(bob, bobs.id),
        body: bobsBody,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();

    expect(await resetting).toEqual({ success: true, signedOut: false });
    await expect(resettingBobs).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: "Sign in again.",
    });
    expect(await db.Identity.findByPk(bobs.id)).toMatchObject({ externalKey: "sub-bob" });
  });

  test("a reset by an Admin demoted while it waited is refused with a denied entry and resets nothing", async () => {
    const { resetter, ann, placeholder, added, newerToken } = await scene();
    const resetterSession = await signedInAs(resetter);
    const body = await confirmed(placeholder.id);
    let demoted!: () => void;
    let release!: () => void;
    const holding = new Promise<void>((resolve) => (demoted = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const demoting = db.inTransaction(async (transaction) => {
      await lockAccount(resetter.id, transaction);
      await db.User.update({ UserRoleId: USER }, { where: { id: resetter.id }, transaction });
      demoted();
      await gate;
    });
    await holding;

    const resetting = reset(
      requestBy(resetter, resetterSession, { params: paramsOf(ann, placeholder.id), body }),
    );
    await untilALockIsAwaited(db);
    release();
    await demoting;

    expect(await statusOf(resetting)).toEqual([403, "Administrator role required."]);
    expect(await db.Identity.findByPk(placeholder.id)).toMatchObject({
      externalKey: "sub-wrong-person",
    });
    expect(await db.Identity.findByPk(added.id)).not.toBeNull();
    expect(await db.Token.count({ where: { id: newerToken.id } })).toBe(1);
    expect(await db.Session.count({ where: { UserId: ann.id } })).toBe(1);
    expect(await resetEntries()).toMatchObject([
      {
        outcome: "denied",
        actorUserId: resetter.id,
        targetId: String(placeholder.id),
        targetUserId: ann.id,
        detail: { reason: "no longer an administrator", keep: [] },
      },
    ]);
  });
});
