import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { hashLocalSecret } from "../../../server/auth/localSecret";
import { ADMIN, USER, authConfig, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

const caller = vi.hoisted(() => ({ UserRoleId: 1 }));
const stored = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));
vi.hoisted(() => {
  Object.assign(globalThis, {
    defineEventHandler: (handler: unknown) => handler,
    userCheck: () => Promise.resolve(caller),
  });
});

vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: () => Promise.resolve(stored.config),
}));

const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };
const SECRET = hashLocalSecret("Correct-Horse-1!", "pepper");

let db: IdentityDb;
let listUsers: (event: unknown) => Promise<any[]>;
let fry: { id: number };

beforeAll(async () => {
  db = await openIdentityDb();
  const { UserRole } = db;
  await UserRole.sync();
  for (const name of ["Admin", "User"]) await UserRole.create({ name } as any);
  stored.config = {
    ...authConfig([OIDC]),
    oidc: [{ id: "1", uid: OIDC.uid, label: "Keycloak", enable: true }],
  };
  fry = await db.addUser({ email: "fry@planetexpress.com", UserRoleId: USER });
  await db.Identity.create({ UserId: fry.id, kind: "local", secret: SECRET });
  await db.Identity.create({
    UserId: fry.id,
    kind: "oidc",
    placeholder: true,
    placeholderEmail: "fry@planetexpress.com",
    pinnedProviderUids: [OIDC.uid],
  });
  await db.addUser({ email: "admin@planetexpress.com", UserRoleId: ADMIN });
  listUsers = (await import("../../../server/api/users/index.get")).default as any;
});

afterAll(() => db.close());

describe("the user list", () => {
  test("shows an Admin each account's Identities and never their secret", async () => {
    caller.UserRoleId = ADMIN;

    const users = await listUsers({});

    const listed = users.find((user) => user.id === fry.id);
    expect(listed.identities).toEqual([
      expect.objectContaining({ kind: "local", placeholder: false, working: true }),
      expect.objectContaining({
        kind: "oidc",
        providerLabels: ["Keycloak"],
        placeholder: true,
        bound: false,
        working: true,
      }),
    ]);
    expect(listed).not.toHaveProperty("Identities");
    expect(JSON.stringify(users)).not.toContain(SECRET);
    expect(JSON.stringify(users)).not.toContain('"secret"');
  });

  test("shows a User no Identities", async () => {
    caller.UserRoleId = USER;

    const users = JSON.parse(JSON.stringify(await listUsers({})));

    expect(users.find((user: any) => user.id === fry.id)).not.toHaveProperty("identities");
    expect(JSON.stringify(users)).not.toContain(SECRET);
  });
});
