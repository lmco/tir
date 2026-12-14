import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createError } from "h3";
import { ADMIN, USER, authConfig, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

const SECRET = "$pbkdf2-sha256$i=600000,pepper=hmac-sha256$c2FsdA$aGFzaA";
const DOOMED = { kind: "oidc" as const, uid: "0b6e8f3c-4a51-4d0e-9c1e-3f5a2b7d9e10" };
const OTHER = { kind: "ldap" as const, uid: "7d2c1b0a-9e8f-4a6b-8c5d-1e2f3a4b5c6d" };
const UNKNOWN_UID = "11111111-2222-4333-8444-555555555555";

vi.hoisted(() => {
  Object.assign(globalThis, {
    logger: { info: vi.fn(), notice: vi.fn(), error: vi.fn(), warning: vi.fn() },
    defineEventHandler: (handler: unknown) => handler,
  });
});
const stored = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));
vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: () => Promise.resolve(stored.config),
}));

type User = import("../../../db/models").User;

let db: IdentityDb;
let usage: any;
let requireAdmin: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  db = await openIdentityDb();
  vi.stubGlobal("createError", createError);
  usage = (await import("../../../server/api/auth/providers/[uid]/usage.get")).default;
});

beforeEach(async () => {
  requireAdmin = vi.fn(() => Promise.resolve());
  vi.stubGlobal("requireAdmin", requireAdmin);
  stored.config = authConfig([DOOMED, OTHER]) as Record<string, unknown>;
  await db.clear();
});

afterAll(() => db.close());

const usageOf = (uid: string) =>
  usage({ path: `/api/auth/providers/${uid}/usage`, context: { params: { uid } } } as any);
const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 200,
    (error) => error.statusCode,
  );

const account = (email: string, UserRoleId = USER) => db.addUser({ email, UserRoleId });
const withPassword = (user: User) =>
  db.Identity.create({ UserId: user.id, kind: "local", secret: SECRET });
const boundAt = (user: User, provider: { kind: "oidc" | "ldap"; uid: string }) =>
  db.Identity.create({
    UserId: user.id,
    kind: provider.kind,
    providerUid: provider.uid,
    externalKey: `key-${user.id}-${provider.uid}`,
  });
const waitingFor = (user: User, ...pinnedProviderUids: string[]) =>
  db.Identity.create({
    UserId: user.id,
    kind: "oidc",
    placeholder: true,
    placeholderEmail: user.email,
    pinnedProviderUids,
  });

describe("GET /api/auth/providers/:uid/usage", () => {
  test("counts bound and unbound sign-ins through the provider and those with no other working sign-in", async () => {
    const admin = await account("admin@test", ADMIN);
    await withPassword(admin);
    await boundAt(await account("bound@test"), DOOMED);
    const both = await account("both@test");
    await boundAt(both, DOOMED);
    await withPassword(both);
    await waitingFor(await account("waiting@test"), DOOMED.uid);
    await waitingFor(await account("pinned-twice@test"), DOOMED.uid, OTHER.uid);
    await boundAt(await account("elsewhere@test"), OTHER);

    expect(await usageOf(DOOMED.uid)).toEqual({
      accounts: 4,
      withoutOtherSignIn: 2,
      locksOut: false,
    });
  });

  test("says the delete locks out when the only Admin signs in only through the provider", async () => {
    await boundAt(await account("admin@test", ADMIN), DOOMED);

    expect(await usageOf(DOOMED.uid)).toEqual({
      accounts: 1,
      withoutOtherSignIn: 1,
      locksOut: true,
    });
  });

  test("answers 404 for a uid no provider has", async () => {
    expect(await statusOf(usageOf(UNKNOWN_UID))).toBe(404);
  });

  test("refuses a uid that is not a UUID", async () => {
    expect(await statusOf(usageOf("uid-oidc"))).toBe(400);
  });

  test("asks for an Admin session before anything else", async () => {
    requireAdmin.mockRejectedValue(createError({ statusCode: 403 }));

    expect(await statusOf(usageOf("not-a-uuid"))).toBe(403);
  });
});
