import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createError } from "h3";
import { ADMIN, USER, openIdentityDb, type IdentityDb } from "../../helpers/identityDb";

vi.hoisted(() => {
  Object.assign(globalThis, {
    logger: { info: vi.fn(), notice: vi.fn(), error: vi.fn() },
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    useRuntimeConfig: () => ({ secret_key: "test-secret" }),
    getPasswordViolations: () => Promise.resolve([]),
  });
});

vi.mock("../../../../server/audit/settings", () => ({
  auditSettings: () => ({ failurePolicy: "strict", trustedProxyDepth: 0, problems: [] }),
}));
vi.mock("~/server/utils/config/authConfig", () => ({ loadAuthConfig: () => Promise.resolve({}) }));
vi.mock("~/server/utils/password", () => ({ getPasswordViolations: () => Promise.resolve([]) }));

type User = import("../../../../db/models").User;
type Timezone = typeof import("../../../../db/models").Timezone;

let db: IdentityDb;
let Timezone: Timezone;
let setAuditActor: typeof import("../../../../server/audit/audit").setAuditActor;
let createUser: (event: unknown) => Promise<unknown>;
let admin: User;

const newAccount = {
  firstName: "P",
  lastName: "F",
  email: "fry@example.com",
  UserRoleId: USER,
  password: "Correct-Horse-Battery-9!",
};

async function requestBy(actor: User, body: Record<string, unknown>) {
  const sessionId = `session-of-${actor.id}`;
  await db.Session.findOrCreate({
    where: { id: sessionId },
    defaults: { id: sessionId, UserId: actor.id, authMethod: "local", expiresAt: "2999-01-01" },
  });
  const event = {
    node: {
      req: {
        headers: { cookie: `tirsession=${sessionId}` },
        method: "POST",
        socket: { remoteAddress: "10.0.0.9" },
      },
    },
    path: "/api/users/create",
    context: {},
    body,
  } as any;
  vi.stubGlobal("requireSessionUser", () => {
    setAuditActor(event, actor, { id: sessionId, authMethod: "local" });
    return Promise.resolve({ UserRoleId: actor.UserRoleId, user: actor, credential: "session" });
  });
  return event;
}

const fry = () => db.User.findOne({ where: { email: newAccount.email } });

async function seedTimezones(zones: { id: number; name: string }[]) {
  await Timezone.destroy({ where: {} });
  for (const zone of zones) await Timezone.create(zone as any);
}

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addAuditAndSessionTables();
  const models = await import("../../../../db/models");
  Timezone = models.Timezone;
  await models.UserRole.sync();
  await models.UserRole.create({ id: ADMIN, name: "Admin" } as any);
  await models.UserRole.create({ id: USER, name: "User" } as any);
  await Timezone.sync();
  ({ setAuditActor } = await import("../../../../server/audit/audit"));
  createUser = (await import("../../../../server/api/users/create.post")).default as any;
  vi.stubGlobal("createError", createError);
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await db.clearAuditAndSessions();
  await db.clear();
  await seedTimezones([{ id: 1, name: "Africa/Abidjan" }]);
  admin = await db.addUser({ email: "admin@example.com", UserRoleId: ADMIN });
});

afterAll(() => db.close());

describe("POST /api/users/create time zone handling", () => {
  test("falls back to the first seeded zone when TimezoneName is omitted and no UTC zone exists", async () => {
    await seedTimezones([
      { id: 1, name: "Africa/Abidjan" },
      { id: 2, name: "America/New_York" },
    ]);

    await createUser(await requestBy(admin, newAccount));

    expect(await fry()).toMatchObject({ email: newAccount.email, TimezoneId: 1 });
  });

  test("prefers a UTC zone as the default when one is seeded", async () => {
    await seedTimezones([
      { id: 1, name: "Africa/Abidjan" },
      { id: 300, name: "UTC" },
    ]);

    await createUser(await requestBy(admin, newAccount));

    expect(await fry()).toMatchObject({ TimezoneId: 300 });
  });

  test("uses the requested zone when it exists", async () => {
    await seedTimezones([
      { id: 1, name: "Africa/Abidjan" },
      { id: 2, name: "America/New_York" },
    ]);

    await createUser(await requestBy(admin, { ...newAccount, TimezoneName: "America/New_York" }));

    expect(await fry()).toMatchObject({ TimezoneId: 2 });
  });

  test("fails instead of answering as created when no zone can be found", async () => {
    vi.spyOn(Timezone, "findOne").mockResolvedValue(null);

    await expect(createUser(await requestBy(admin, newAccount))).rejects.toMatchObject({
      statusCode: 500,
      statusMessage: "No timezones are available.",
    });
    expect(await fry()).toBeNull();
  });
});
