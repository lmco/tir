import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createError } from "h3";
import { Op } from "sequelize";
import { hashLocalSecret, verifyLocalSecret } from "../../../server/auth/localSecret";
import { ADMIN, USER, authConfig, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

const SECRET_KEY = "test-secret";
const OLD_PASSWORD = "Old-Horse-Battery-1!";
const NEW_PASSWORD = "Correct-Horse-Battery-9!";

const logger = vi.hoisted(() => {
  const logger = { info: vi.fn(), notice: vi.fn(), error: vi.fn() };
  Object.assign(globalThis, {
    logger,
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    useRuntimeConfig: () => ({ secret_key: "test-secret" }),
    getPasswordViolations: () => Promise.resolve([]),
  });
  return logger;
});

vi.mock("../../../server/audit/settings", () => ({
  auditSettings: () => ({ failurePolicy: "strict", trustedProxyDepth: 0, problems: [] }),
}));
const stored = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));
vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: () => Promise.resolve(stored.config),
}));
vi.mock("~/server/utils/password", () => ({ getPasswordViolations: () => Promise.resolve([]) }));

type User = import("../../../db/models").User;

let db: IdentityDb;
let AuditLog: IdentityDb["AuditLog"];
let Session: IdentityDb["Session"];
let User: IdentityDb["User"];
let setAuditActor: typeof import("../../../server/audit/audit").setAuditActor;
let auditLogger: typeof import("../../../server/audit/auditLogger").auditLogger;
let createUser: any;
let deleteUser: any;
let editUser: any;
let setPassword: any;
let attachSignIn: any;
let signInLocal: typeof import("../../../server/auth/localLogin").signInLocal;
let oldSecret: string;

let admin: User;
let leela: User;

function requestBy(actor: User, body: Record<string, unknown>, params?: Record<string, string>) {
  const event = {
    node: { req: { headers: {}, method: "POST", socket: { remoteAddress: "10.0.0.9" } } },
    path: "/api/users",
    context: { params },
    body,
  } as any;
  const signedIn = () => {
    setAuditActor(event, actor, { id: "a".repeat(64), authMethod: "local" });
    return Promise.resolve({ UserRoleId: actor.UserRoleId, user: actor, credential: "session" });
  };
  vi.stubGlobal("requireSessionUser", signedIn);
  vi.stubGlobal("requireAdmin", () => {
    if (actor.UserRoleId !== ADMIN) throw createError({ statusCode: 403 });
    return signedIn();
  });
  return event;
}

async function signedInRequestBy(
  actor: User,
  body: Record<string, unknown>,
  params?: Record<string, string>,
) {
  const event = requestBy(actor, body, params);
  const sessionId = `session-of-${actor.id}`;
  await Session.findOrCreate({
    where: { id: sessionId },
    defaults: { id: sessionId, UserId: actor.id, authMethod: "local", expiresAt: "2999-01-01" },
  });
  event.node.req.headers.cookie = `tirsession=${sessionId}`;
  return event;
}

async function passwordSetBy(actor: User, body: Record<string, unknown>) {
  return setPassword(await signedInRequestBy(actor, body));
}

async function account(email: string, UserRoleId: number) {
  const user = await db.addUser({ email, UserRoleId });
  await db.Identity.create({ UserId: user.id, kind: "local", secret: oldSecret });
  return user;
}
const placeholderOf = (user: User, placeholderEmail: string, providerUid: string) =>
  db.Identity.create({
    UserId: user.id,
    kind: "oidc",
    placeholder: true,
    placeholderEmail,
    pinnedProviderUids: [providerUid],
  });
const localSecretOf = async (userId: number) =>
  (await db.Identity.findOne({ where: { UserId: userId, kind: "local" } }))?.secret ?? null;
const entries = () => db.auditEntries();
const named = async () => (await entries()).map((entry) => `${entry.action} ${entry.outcome}`);
const entryCannotBeWritten = () =>
  vi.spyOn(AuditLog, "create").mockRejectedValue(new Error("disk full"));
const generalLogLines = () =>
  [...logger.info.mock.calls, ...logger.notice.mock.calls].map(([line]) => line.message ?? line);
const afterTheRouteReadsTheAccount = (change: () => Promise<unknown>) => {
  const findByPk = User.findByPk.bind(User) as (...args: unknown[]) => Promise<User | null>;
  vi.spyOn(User, "findByPk").mockImplementationOnce(async (...args: unknown[]) => {
    const readBeforeTheChange = await findByPk(...args);
    await change();
    return readBeforeTheChange;
  });
};

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addAuditAndSessionTables();
  ({ AuditLog, Session, User } = db);
  const { Timezone, Token, UserRole } = await import("../../../db/models");
  await UserRole.sync();
  await UserRole.create({ id: ADMIN, name: "Admin" } as any);
  await UserRole.create({ id: USER, name: "User" } as any);
  await Timezone.sync();
  await Timezone.create({ id: 1, name: "Etc/UTC" } as any);
  await Token.sync();
  ({ setAuditActor } = await import("../../../server/audit/audit"));
  ({ auditLogger } = await import("../../../server/audit/auditLogger"));
  createUser = (await import("../../../server/api/users/create.post")).default;
  deleteUser = (await import("../../../server/api/users/delete.post")).default;
  editUser = (await import("../../../server/api/users/edit.put")).default;
  setPassword = (await import("../../../server/api/auth/setPW.post")).default;
  attachSignIn = (await import("../../../server/api/users/[id]/identities.post")).default;
  ({ signInLocal } = await import("../../../server/auth/localLogin"));
  oldSecret = hashLocalSecret(OLD_PASSWORD, SECRET_KEY);
  vi.stubGlobal("createError", createError);
});

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  Object.values(logger).forEach((line) => line.mockClear());
  stored.config = authConfig([{ kind: "oidc", uid: "uid-oidc" }]) as Record<string, unknown>;
  await db.clearAuditAndSessions();
  await db.clear();
  admin = await account("admin@example.com", ADMIN);
  leela = await account("leela@example.com", USER);
});

afterAll(() => db.close());

describe("creating an account", () => {
  const newAccount = {
    email: "fry@example.com",
    firstName: "P",
    lastName: "F",
    UserRoleId: USER,
    password: NEW_PASSWORD,
  };
  const withPlaceholder = (placeholder: Record<string, unknown>) => ({
    ...newAccount,
    password: undefined,
    placeholder,
  });
  const fry = () => User.findOne({ where: { email: "fry@example.com" } });

  test("an unknown time zone returns a client error without creating an account", async () => {
    await expect(
      createUser(await signedInRequestBy(admin, { ...newAccount, TimezoneName: "Invalid/Zone" })),
    ).rejects.toMatchObject({ statusCode: 400, statusMessage: "Unknown time zone." });
    expect(await fry()).toBeNull();
  });

  test("with a password writes user.create with the Admin as the actor and no general log line", async () => {
    await createUser(await signedInRequestBy(admin, newAccount));

    const created = await fry();
    expect(await entries()).toMatchObject([
      {
        action: "user.create",
        outcome: "success",
        actorUserId: admin.id,
        actorLabel: "admin@example.com",
        targetUserId: created!.id,
        targetLabel: "fry@example.com",
        detail: { UserRoleId: USER, identity: { kind: "local", pinnedProviderUids: [] } },
      },
    ]);
    expect(verifyLocalSecret(NEW_PASSWORD, (await localSecretOf(created!.id))!, SECRET_KEY)).toBe(
      true,
    );
    expect(generalLogLines()).toEqual([]);
  });

  test("with a provider and an email gives the account an unbound placeholder there", async () => {
    await createUser(
      await signedInRequestBy(
        admin,
        withPlaceholder({ providerUid: "uid-oidc", email: "pjf@example.com" }),
      ),
    );

    const identities = await db.Identity.findAll({ where: { UserId: (await fry())!.id } });
    expect(identities.map((identity) => identity.get({ plain: true }))).toMatchObject([
      { kind: "oidc", placeholder: true, placeholderEmail: "pjf@example.com", externalKey: null },
    ]);
    expect(await entries()).toMatchObject([
      {
        action: "user.create",
        detail: { identity: { kind: "oidc", pinnedProviderUids: ["uid-oidc"] } },
      },
    ]);
  });

  test("with a provider and no email of its own holds the account's address", async () => {
    await createUser(await signedInRequestBy(admin, withPlaceholder({ providerUid: "uid-oidc" })));

    expect(await db.Identity.findOne({ where: { UserId: (await fry())!.id } })).toMatchObject({
      placeholderEmail: "fry@example.com",
    });
  });

  test.each([
    ["an account's email", { email: "leela@example.com" }, 409],
    ["an address another account's placeholder holds", { email: "turanga@example.com" }, 409],
  ])("with %s is refused with no account and no entry", async (_case, change, statusCode) => {
    await db.Identity.create({
      UserId: leela.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "turanga@example.com",
      pinnedProviderUids: ["uid-oidc"],
    });

    await expect(
      createUser(await signedInRequestBy(admin, { ...newAccount, ...change })),
    ).rejects.toMatchObject({
      statusCode,
    });

    expect(await User.count()).toBe(2);
    expect(await entries()).toEqual([]);
  });

  test("with a placeholder at an address another account's placeholder holds is refused", async () => {
    await db.Identity.create({
      UserId: leela.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "turanga@example.com",
      pinnedProviderUids: ["uid-oidc"],
    });

    await expect(
      createUser(
        await signedInRequestBy(
          admin,
          withPlaceholder({ providerUid: "uid-oidc", email: "turanga@example.com" }),
        ),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(await fry()).toBeNull();
  });

  test("with a provider that does not exist is a 400 with no account", async () => {
    await expect(
      createUser(await signedInRequestBy(admin, withPlaceholder({ providerUid: "uid-gone" }))),
    ).rejects.toMatchObject({ statusCode: 400, statusMessage: "Unknown sign-in provider." });

    expect(await fry()).toBeNull();
  });

  test("with a provider that is turned off is a 400 with no account", async () => {
    stored.config = authConfig([{ kind: "oidc", uid: "uid-oidc", enable: false }]) as Record<
      string,
      unknown
    >;

    await expect(
      createUser(await signedInRequestBy(admin, withPlaceholder({ providerUid: "uid-oidc" }))),
    ).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: "This sign-in provider is turned off.",
    });

    expect(await fry()).toBeNull();
    expect(await entries()).toEqual([]);
  });

  test("is refused, and saves no account, when its entry cannot be written", async () => {
    entryCannotBeWritten();

    await expect(createUser(await signedInRequestBy(admin, newAccount))).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(await fry()).toBeNull();
    expect(await db.Identity.count()).toBe(2);
  });
});

describe("deleting an account", () => {
  test("writes user.delete, which still names the account, and ends its sessions", async () => {
    await Session.create({
      id: "s1",
      UserId: leela.id,
      expiresAt: "x",
      authMethod: "local",
    } as any);

    await deleteUser(await signedInRequestBy(admin, { id: leela.id }));

    expect(await User.findByPk(leela.id)).toBeNull();
    expect(await Session.count({ where: { UserId: leela.id } })).toBe(0);
    expect(await entries()).toMatchObject([
      {
        action: "user.delete",
        outcome: "success",
        actorUserId: admin.id,
        targetUserId: leela.id,
        targetLabel: "leela@example.com",
        detail: { UserRoleId: USER, identities: [{ kind: "local", providerUids: [] }] },
      },
    ]);
    expect(generalLogLines()).toEqual([]);
  });

  test("removes its Identities, so the addresses its placeholder held are free again", async () => {
    await placeholderOf(leela, "turanga@example.com", "uid-oidc");

    await deleteUser(await signedInRequestBy(admin, { id: leela.id }));

    expect(await db.Identity.count({ where: { UserId: leela.id } })).toBe(0);
    expect(await entries()).toMatchObject([
      {
        detail: {
          identities: [
            { kind: "local", providerUids: [] },
            { kind: "oidc", providerUids: ["uid-oidc"] },
          ],
        },
      },
    ]);
    await editUser(await signedInRequestBy(admin, { id: admin.id, email: "turanga@example.com" }));
    expect((await User.findByPk(admin.id))!.email).toBe("turanga@example.com");
  });

  test("is refused, and keeps the account and its sessions, when its entry cannot be written", async () => {
    await Session.create({
      id: "s1",
      UserId: leela.id,
      expiresAt: "x",
      authMethod: "local",
    } as any);
    entryCannotBeWritten();

    await expect(
      deleteUser(await signedInRequestBy(admin, { id: leela.id })),
    ).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(await User.findByPk(leela.id)).not.toBeNull();
    expect(await Session.count({ where: { UserId: leela.id } })).toBe(1);
  });

  test("of the last Admin is refused by the lockout guard and leaves a denied entry", async () => {
    await expect(
      deleteUser(await signedInRequestBy(admin, { id: admin.id })),
    ).rejects.toMatchObject({
      statusCode: 400,
    });

    expect(await User.findByPk(admin.id)).not.toBeNull();
    expect(await entries()).toMatchObject([
      {
        action: "user.delete",
        outcome: "denied",
        actorUserId: admin.id,
        targetUserId: admin.id,
        detail: { reason: "lockout guard" },
      },
    ]);
  });

  test("of an Admin while another Admin signs in through an enabled provider is saved", async () => {
    const zapp = await db.addUser({ email: "zapp@example.com", UserRoleId: ADMIN });
    await placeholderOf(zapp, "zapp@example.com", "uid-oidc");

    await deleteUser(await signedInRequestBy(zapp, { id: admin.id }));

    expect(await User.findByPk(admin.id)).toBeNull();
  });

  test("of an unknown account is a 404 with no entry", async () => {
    await expect(deleteUser(await signedInRequestBy(admin, { id: 9999 }))).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(await entries()).toEqual([]);
  });

  test("records the role the account had when it was deleted", async () => {
    afterTheRouteReadsTheAccount(() =>
      User.update({ UserRoleId: ADMIN }, { where: { id: leela.id } }),
    );

    await deleteUser(await signedInRequestBy(admin, { id: leela.id }));

    expect(await entries()).toMatchObject([
      { action: "user.delete", outcome: "success", detail: { UserRoleId: ADMIN } },
    ]);
  });

  test("of an account another request already deleted is a 404 with no second entry", async () => {
    afterTheRouteReadsTheAccount(() => User.destroy({ where: { id: leela.id } }));

    await expect(
      deleteUser(await signedInRequestBy(admin, { id: leela.id })),
    ).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(await entries()).toEqual([]);
  });
});

describe("editing an account", () => {
  test("writes user.email.change with the old and new address", async () => {
    await editUser(await signedInRequestBy(leela, { id: leela.id, email: "turanga@example.com" }));

    expect(await entries()).toMatchObject([
      {
        action: "user.email.change",
        outcome: "success",
        actorUserId: leela.id,
        targetUserId: leela.id,
        targetLabel: "leela@example.com",
        detail: { from: { email: "leela@example.com" }, to: { email: "turanga@example.com" } },
      },
    ]);
    expect(generalLogLines()).toEqual([]);
  });

  test("is refused, and keeps the old address, when the entry cannot be written", async () => {
    entryCannotBeWritten();

    await expect(
      editUser(await signedInRequestBy(leela, { id: leela.id, email: "turanga@example.com" })),
    ).rejects.toMatchObject({ statusCode: 503 });

    expect((await User.findByPk(leela.id))!.email).toBe("leela@example.com");
  });

  test("writes one entry for each of an email and a role changed in one save", async () => {
    await editUser(
      await signedInRequestBy(admin, {
        id: leela.id,
        email: "turanga@example.com",
        UserRoleId: ADMIN,
      }),
    );

    expect(await named()).toEqual(["user.email.change success", "user.role.change success"]);
  });

  test("keeps the general log line for what has no audit entry", async () => {
    await editUser(
      await signedInRequestBy(leela, {
        id: leela.id,
        firstName: "Turanga",
        email: "turanga@example.com",
      }),
    );

    expect(generalLogLines()).toEqual(["Edited User leela@example.com: firstName"]);
  });

  test("that lowers the last Admin is refused by the lockout guard and leaves a denied entry", async () => {
    await expect(
      editUser(await signedInRequestBy(admin, { id: admin.id, UserRoleId: USER })),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect((await User.findByPk(admin.id))!.UserRoleId).toBe(ADMIN);
    expect(await entries()).toMatchObject([
      {
        action: "user.role.change",
        outcome: "denied",
        actorUserId: admin.id,
        targetUserId: admin.id,
        detail: {
          reason: "lockout guard",
          from: { UserRoleId: ADMIN },
          to: { UserRoleId: USER },
        },
      },
    ]);
  });

  test("that lowers the only Admin who can sign in is refused while the other Admin's sign-in does not work", async () => {
    const zapp = await db.addUser({ email: "zapp@example.com", UserRoleId: ADMIN });
    await placeholderOf(zapp, "zapp@example.com", "uid-gone");

    await expect(
      editUser(await signedInRequestBy(admin, { id: admin.id, UserRoleId: USER })),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await named()).toEqual(["user.role.change denied"]);
  });

  test("that lowers an Admin while another Admin signs in through an enabled provider is saved", async () => {
    const zapp = await db.addUser({ email: "zapp@example.com", UserRoleId: ADMIN });
    await placeholderOf(zapp, "zapp@example.com", "uid-oidc");

    await editUser(await signedInRequestBy(admin, { id: admin.id, UserRoleId: USER }));

    expect((await User.findByPk(admin.id))!.UserRoleId).toBe(USER);
    expect(await named()).toEqual(["user.role.change success"]);
  });

  test("that promotes an account another request already promoted is saved, with its other edits", async () => {
    afterTheRouteReadsTheAccount(async () => {
      await User.update({ UserRoleId: ADMIN }, { where: { id: leela.id } });
      await db.Identity.destroy({ where: { UserId: admin.id } });
    });

    await editUser(
      await signedInRequestBy(admin, { id: leela.id, UserRoleId: ADMIN, firstName: "Turanga" }),
    );

    expect(await User.findByPk(leela.id)).toMatchObject({
      UserRoleId: ADMIN,
      firstName: "Turanga",
    });
    expect(await entries()).toEqual([]);
  });

  test("to another account's email is refused with 409 and keeps the old address", async () => {
    await expect(
      editUser(await signedInRequestBy(leela, { id: leela.id, email: "admin@example.com" })),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect((await User.findByPk(leela.id))!.email).toBe("leela@example.com");
    expect(await entries()).toEqual([]);
  });

  test("to an address another account's placeholder holds is refused with 409", async () => {
    const zapp = await db.addUser({ email: "zapp@example.com" });
    await placeholderOf(zapp, "turanga@example.com", "uid-oidc");

    await expect(
      editUser(await signedInRequestBy(leela, { id: leela.id, email: "turanga@example.com" })),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect((await User.findByPk(leela.id))!.email).toBe("leela@example.com");
  });

  test("to an address the account's own placeholder holds is saved", async () => {
    await placeholderOf(leela, "turanga@example.com", "uid-oidc");

    await editUser(await signedInRequestBy(leela, { id: leela.id, email: "turanga@example.com" }));

    expect((await User.findByPk(leela.id))!.email).toBe("turanga@example.com");
  });

  test("moves the password login to the new address", async () => {
    await editUser(await signedInRequestBy(leela, { id: leela.id, email: "turanga@example.com" }));

    const signIn = (email: string) =>
      db.inTransaction((transaction) =>
        signInLocal(
          { email, password: OLD_PASSWORD },
          { secretKey: SECRET_KEY, available: { local: true } },
          transaction,
        ),
      );
    expect(await signIn("turanga@example.com")).toMatchObject({ outcome: "signedIn" });
    expect(await signIn("leela@example.com")).toMatchObject({ reason: "unknownEmail" });
  });

  test("writes no email entry for a name-only edit when the address changed after it was read", async () => {
    afterTheRouteReadsTheAccount(() =>
      User.update({ email: "turanga@example.com" }, { where: { id: leela.id } }),
    );

    await editUser(await signedInRequestBy(leela, { id: leela.id, firstName: "Turanga" }));

    expect(await entries()).toEqual([]);
    expect(await User.findByPk(leela.id)).toMatchObject({
      email: "turanga@example.com",
      firstName: "Turanga",
    });
  });
});

describe("attaching a sign-in to an account", () => {
  const OIDC_OFF = { kind: "oidc" as const, uid: "uid-oidc-off", enable: false };
  const attach = async (user: User, body: Record<string, unknown>) =>
    attachSignIn(await signedInRequestBy(admin, body, { id: String(user.id) }));
  const placeholdersOf = async (user: User) =>
    (await db.Identity.findAll({ where: { UserId: user.id, placeholder: true } })).map((identity) =>
      identity.get({ plain: true }),
    );

  beforeEach(() => {
    stored.config = authConfig([{ kind: "oidc", uid: "uid-oidc" }, OIDC_OFF]) as Record<
      string,
      unknown
    >;
  });

  test("gives it a placeholder at the provider holding its email and writes identity.attach", async () => {
    const attached = await attach(leela, { providerUid: "uid-oidc" });

    expect(attached).toEqual({
      id: expect.any(Number),
      kind: "oidc",
      placeholderEmail: "leela@example.com",
      pinnedProviderUids: ["uid-oidc"],
    });
    expect(await placeholdersOf(leela)).toMatchObject([
      { id: attached.id, placeholderEmail: "leela@example.com", externalKey: null },
    ]);
    expect(await entries()).toMatchObject([
      {
        action: "identity.attach",
        outcome: "success",
        actorUserId: admin.id,
        targetType: "Identity",
        targetId: String(attached.id),
        targetLabel: "leela@example.com",
        targetUserId: leela.id,
        detail: {
          kind: "oidc",
          providerUid: "uid-oidc",
          placeholderEmail: "leela@example.com",
        },
      },
    ]);
  });

  test("holds the email the Admin entered", async () => {
    await attach(leela, { providerUid: "uid-oidc", email: "turanga@example.com" });

    expect(await placeholdersOf(leela)).toMatchObject([
      { placeholderEmail: "turanga@example.com" },
    ]);
  });

  test("lets the person's first login through that provider sign in to the account", async () => {
    await attach(leela, { providerUid: "uid-oidc" });
    const { signInExternal } = await import("../../../server/auth/externalLogin");
    const { signInAvailability } = await import("../../../server/auth/identityGuard");
    const login = {
      kind: "oidc" as const,
      providerUid: "uid-oidc",
      externalKey: "sub-leela",
      email: "leela@example.com",
      firstName: "Turanga",
      lastName: "Leela",
    };
    const settings = {
      requireVerifiedEmail: false,
      createAccounts: true,
      available: signInAvailability(stored.config),
      underLockoutGuardLock: true,
    };

    const result = await db.inTransaction((t) => signInExternal(login, settings, t));

    expect(result).toMatchObject({ outcome: "bind", user: { id: leela.id } });
  });

  test.each([
    [
      "an address another account holds",
      { email: "admin@example.com" },
      409,
      "Sorry, this email is taken",
    ],
    [
      "a provider that does not exist",
      { providerUid: "uid-deleted" },
      400,
      "Unknown sign-in provider.",
    ],
    [
      "a provider that is turned off",
      { providerUid: OIDC_OFF.uid },
      400,
      "This sign-in provider is turned off.",
    ],
  ])(
    "with %s is refused with no Identity and no entry",
    async (_case, change, statusCode, statusMessage) => {
      await expect(attach(leela, { providerUid: "uid-oidc", ...change })).rejects.toMatchObject({
        statusCode,
        statusMessage,
      });

      expect(await placeholdersOf(leela)).toEqual([]);
      expect(await entries()).toEqual([]);
    },
  );

  test("at a provider the account already has a sign-in through is refused", async () => {
    await attach(leela, { providerUid: "uid-oidc" });

    await expect(
      attach(leela, { providerUid: "uid-oidc", email: "turanga@example.com" }),
    ).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: "This account already has a sign-in through this provider.",
    });
    expect(await placeholdersOf(leela)).toHaveLength(1);
  });

  test("to an unknown account is a 404", async () => {
    await expect(
      attachSignIn(await signedInRequestBy(admin, { providerUid: "uid-oidc" }, { id: "999999" })),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  test.each([
    ["an id that is not a number", { id: "abc" }, { providerUid: "uid-oidc" }],
    ["no provider", { id: "1" }, { email: "x@example.com" }],
    ["a field the route does not know", { id: "1" }, { providerUid: "uid-oidc", role: 1 }],
  ])("with %s is a 400", async (_case, params, body) => {
    await expect(attachSignIn(requestBy(admin, body, params))).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  test("is refused, and attaches nothing, when its entry cannot be written", async () => {
    entryCannotBeWritten();

    await expect(attach(leela, { providerUid: "uid-oidc" })).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(await placeholdersOf(leela)).toEqual([]);
  });
});

describe("setting a password", () => {
  test("by the owner writes user.password.set with the owner as actor and target", async () => {
    await passwordSetBy(leela, { email: "leela@example.com", password: NEW_PASSWORD });

    expect(await entries()).toMatchObject([
      {
        action: "user.password.set",
        outcome: "success",
        actorUserId: leela.id,
        targetUserId: leela.id,
        detail: { localIdentityCreated: false },
      },
    ]);
    expect(generalLogLines()).toEqual([]);
  });

  test("by an Admin names the Admin as actor and the account as target", async () => {
    await passwordSetBy(admin, { email: "leela@example.com", password: NEW_PASSWORD });

    expect(await entries()).toMatchObject([
      { action: "user.password.set", actorUserId: admin.id, targetUserId: leela.id },
    ]);
  });

  test("by an Admin on an account with no local Identity gives it one that verifies", async () => {
    const fry = await db.addUser({ email: "fry@example.com" });
    await db.Identity.create({
      UserId: fry.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "fry@example.com",
      pinnedProviderUids: ["uid-oidc"],
    });

    await passwordSetBy(admin, { email: "fry@example.com", password: NEW_PASSWORD });

    expect(verifyLocalSecret(NEW_PASSWORD, (await localSecretOf(fry.id))!, SECRET_KEY)).toBe(true);
    expect(await db.Identity.count({ where: { UserId: fry.id } })).toBe(2);
    expect(await entries()).toMatchObject([
      { action: "user.password.set", detail: { localIdentityCreated: true } },
    ]);
  });

  test("by an Admin on their own account with no local Identity gives them one", async () => {
    const hermes = await db.addUser({ email: "hermes@example.com", UserRoleId: ADMIN });

    await passwordSetBy(hermes, { email: "hermes@example.com", password: NEW_PASSWORD });

    const secret = (await localSecretOf(hermes.id))!;
    expect(verifyLocalSecret(NEW_PASSWORD, secret, SECRET_KEY)).toBe(true);
    expect(await entries()).toMatchObject([
      { action: "user.password.set", detail: { localIdentityCreated: true } },
    ]);
  });

  test("by the owner who has a local Identity replaces the password", async () => {
    await passwordSetBy(leela, { email: "leela@example.com", password: NEW_PASSWORD });

    const secret = (await localSecretOf(leela.id))!;
    expect(verifyLocalSecret(NEW_PASSWORD, secret, SECRET_KEY)).toBe(true);
    expect(await db.Identity.count({ where: { UserId: leela.id } })).toBe(1);
  });

  test("by a non-Admin owner with no local Identity is refused and gets none", async () => {
    const fry = await db.addUser({ email: "fry@example.com" });
    await db.Identity.create({
      UserId: fry.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "fry@example.com",
      pinnedProviderUids: ["uid-oidc"],
    });

    await expect(
      passwordSetBy(fry, { email: "fry@example.com", password: NEW_PASSWORD }),
    ).rejects.toMatchObject({ statusCode: 401 });

    expect(await localSecretOf(fry.id)).toBeNull();
    expect(await db.Identity.count({ where: { UserId: fry.id } })).toBe(1);
    expect(await entries()).toEqual([]);
  });

  test("never puts the password, its hash or the salt in the entry or its log line", async () => {
    await passwordSetBy(admin, { email: "leela@example.com", password: NEW_PASSWORD });

    const secret = (await localSecretOf(leela.id))!;
    const written = JSON.stringify([await entries(), vi.mocked(auditLogger.info).mock.calls]);
    expect(verifyLocalSecret(NEW_PASSWORD, secret, SECRET_KEY)).toBe(true);
    expect(written).not.toContain(NEW_PASSWORD);
    for (const part of secret.split("$").filter((piece) => piece.length > 20)) {
      expect(written).not.toContain(part);
    }
  });

  test("is refused, and keeps the old password, when the caller's session ended first", async () => {
    const event = requestBy(leela, { email: "leela@example.com", password: NEW_PASSWORD });
    event.node.req.headers.cookie = "tirsession=ended-by-a-reset";

    await expect(setPassword(event)).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: "Sign in again.",
    });

    expect(await localSecretOf(leela.id)).toBe(oldSecret);
    expect(await entries()).toEqual([]);
  });

  test("is refused, and keeps the old password, when its entry cannot be written", async () => {
    entryCannotBeWritten();

    await expect(
      passwordSetBy(leela, { email: "leela@example.com", password: NEW_PASSWORD }),
    ).rejects.toMatchObject({ statusCode: 503 });

    expect(await localSecretOf(leela.id)).toBe(oldSecret);
  });
});

test("a query by target account and time returns its role, email and password events in order", async () => {
  await editUser(await signedInRequestBy(admin, { id: leela.id, UserRoleId: ADMIN }));
  const since = (await entries())[0].time;
  await editUser(await signedInRequestBy(admin, { id: leela.id, email: "turanga@example.com" }));
  await passwordSetBy(admin, { email: "turanga@example.com", password: NEW_PASSWORD });
  await passwordSetBy(admin, { email: "admin@example.com", password: NEW_PASSWORD });

  const aboutLeela = await AuditLog.findAll({
    where: { targetUserId: leela.id, time: { [Op.gte]: since } },
    order: [
      ["time", "ASC"],
      ["id", "ASC"],
    ],
  });

  expect(aboutLeela.map((entry) => entry.action)).toEqual([
    "user.role.change",
    "user.email.change",
    "user.password.set",
  ]);
});
