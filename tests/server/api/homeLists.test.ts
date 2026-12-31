import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { openSummaryDb, type SummaryDb } from "../helpers/summaryDb";

const stamps = {
  creationDate: "2026-12-01T00:00:00.000Z",
  lastUpdate: "2026-12-01T00:00:00.000Z",
};

let db: SummaryDb;
let callerId = 0;
let adminId = 0;
let memberId = 0;
let outsiderId = 0;
let rootCompany = 0;
let nestedCompany = 0;
let otherCompany = 0;
let nestedBoundary = 0;
let otherBoundary = 0;

async function signedInUser(
  _event: unknown,
  _systemId?: string,
  _boundaryId?: number,
  tierId?: number,
) {
  const user = await db.User.findByPk(callerId);
  const membership = tierId
    ? await db.Tier_User.findOne({ where: { TierId: tierId, UserId: callerId } })
    : null;
  return {
    user,
    UserRoleId: user?.UserRoleId,
    BoundaryRoleId: null,
    TierRoleId: membership?.TierRoleId ?? null,
    credential: "session",
  };
}

beforeAll(async () => {
  db = await openSummaryDb();
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: { body: unknown }) => Promise.resolve(event.body));
  vi.stubGlobal("userCheck", signedInUser);

  await db.UserRole.bulkCreate([
    { id: 1, name: "Admin", ...stamps },
    { id: 2, name: "User", ...stamps },
  ] as never);
  await db.TierRole.bulkCreate([{ id: 1, name: "Owner", ...stamps }] as never);
  await db.BoundaryRole.bulkCreate([{ id: 3, name: "Editor", ...stamps }] as never);

  const addUser = async (email: string, UserRoleId: number) =>
    (
      await db.User.create({
        firstName: email,
        lastName: "List",
        email,
        UserRoleId,
        ...stamps,
      } as never)
    ).id;

  adminId = await addUser("admin-list@test", 1);
  memberId = await addUser("member-list@test", 2);
  outsiderId = await addUser("outsider-list@test", 2);

  rootCompany = (await db.Tier.create({ name: "Root Co", parentId: null, ...stamps } as never)).id;
  nestedCompany = (
    await db.Tier.create({ name: "Nested Co", parentId: rootCompany, ...stamps } as never)
  ).id;
  otherCompany = (await db.Tier.create({ name: "Other Co", parentId: null, ...stamps } as never))
    .id;

  nestedBoundary = (await db.addBoundary("Nested Boundary", { TierId: nestedCompany })).id;
  otherBoundary = (await db.addBoundary("Other Boundary", { TierId: otherCompany })).id;

  await db.Tier_User.create({
    TierId: rootCompany,
    UserId: adminId,
    TierRoleId: 1,
  } as never);
  await db.Boundary_User.create({
    BoundaryId: nestedBoundary,
    UserId: memberId,
    BoundaryRoleId: 3,
  } as never);
  await db.Tier_User.create({
    TierId: otherCompany,
    UserId: outsiderId,
    TierRoleId: 1,
  } as never);
  await db.Boundary_User.create({
    BoundaryId: otherBoundary,
    UserId: outsiderId,
    BoundaryRoleId: 3,
  } as never);
});

afterAll(() => db?.close());

async function listTiers(as: number, parentId: number | null) {
  callerId = as;
  const { default: handler } = await import("~/server/api/tiers/list.post");
  return handler({ body: { parentId } } as never) as Promise<
    Array<{ id: number; Tier_Users: unknown[] }>
  >;
}

async function listBoundaries(as: number, TierId: number | null) {
  callerId = as;
  const { default: handler } = await import("~/server/api/boundaries/list.post");
  return handler({ body: { TierId } } as never) as Promise<
    Array<{ id: number; Boundary_Users: unknown[] }>
  >;
}

test("lets a nested boundary member see the ancestor company and hides member emails", async () => {
  const companies = await listTiers(memberId, null);
  expect(companies.map((company) => company.id)).toEqual([rootCompany]);
  expect(companies[0].Tier_Users).toEqual([]);
});

test("lets a nested boundary member list the reachable child company", async () => {
  const companies = await listTiers(memberId, rootCompany);
  expect(companies.map((company) => company.id)).toEqual([nestedCompany]);
});

test("lets a nested boundary member see only their boundary under the nested company", async () => {
  const boundaries = await listBoundaries(memberId, nestedCompany);
  expect(boundaries.map((boundary) => boundary.id)).toEqual([nestedBoundary]);
});

test("hides unrelated companies from a user with no membership", async () => {
  const companies = await listTiers(memberId, null);
  expect(companies.map((company) => company.id)).not.toContain(otherCompany);
});

test("lets an Admin see every top-level company", async () => {
  const companies = await listTiers(adminId, null);
  expect(companies.map((company) => company.id).sort()).toEqual(
    [db.tier.id, rootCompany, otherCompany].sort(),
  );
});
