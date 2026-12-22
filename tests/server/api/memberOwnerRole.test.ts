import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { openSummaryDb, type SummaryDb } from "../helpers/summaryDb";

const ADMIN = 1;
const USER = 2;
const OWNER = 1;
const CO_OWNER = 2;
const EDITOR = 3;
const REVIEWER = 4;
const stamps = {
  creationDate: "2026-12-01T00:00:00.000Z",
  lastUpdate: "2026-12-01T00:00:00.000Z",
};

type Handler = (event: { body: Record<string, unknown> }) => Promise<unknown>;

let db: SummaryDb;
let callerId = 0;
let people: Record<"owner" | "coOwner" | "newcomer" | "admin", number>;
let created = 0;

async function memberRole(model: any, where: Record<string, unknown>, roleKey: string) {
  if (!Object.values(where)[0]) return null;
  const member = await model.findOne({ where: { ...where, UserId: callerId } });
  return member?.[roleKey] ?? null;
}

async function signedInUser(
  _event: unknown,
  _systemId?: string,
  boundaryId?: number,
  tierId?: number,
) {
  const user = await db.User.findByPk(callerId);
  return {
    user,
    UserRoleId: user?.UserRoleId,
    BoundaryRoleId: await memberRole(
      db.Boundary_User,
      { BoundaryId: boundaryId },
      "BoundaryRoleId",
    ),
    TierRoleId: await memberRole(db.Tier_User, { TierId: tierId }, "TierRoleId"),
    credential: "session",
  };
}

beforeAll(async () => {
  db = await openSummaryDb();
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: { body: unknown }) => Promise.resolve(event.body));
  vi.stubGlobal("requireSessionUser", signedInUser);

  await db.UserRole.bulkCreate([
    { id: ADMIN, name: "Admin", ...stamps },
    { id: USER, name: "User", ...stamps },
  ] as never);
  const roles = ["Owner", "Co-owner", "Editor", "Reviewer"].map((name, i) => ({
    id: i + 1,
    name,
    ...stamps,
  }));
  await db.BoundaryRole.bulkCreate(roles as never);
  await db.TierRole.bulkCreate(roles as never);

  const addUser = async (name: string, UserRoleId: number) =>
    (
      await db.User.create({
        firstName: name,
        lastName: "Member",
        email: `${name}@member.test`,
        UserRoleId,
        ...stamps,
      } as never)
    ).id;
  people = {
    owner: await addUser("owner", USER),
    coOwner: await addUser("coowner", USER),
    newcomer: await addUser("newcomer", USER),
    admin: await addUser("admin", ADMIN),
  };
});

afterAll(() => db?.close());

const kinds = [
  {
    kind: "Boundary",
    load: () => import("~/server/api/boundaries/users/add.post"),
    loadEdit: () => import("~/server/api/boundaries/users/edit.put"),
    membership: () => db.Boundary_User,
    create: () => db.addBoundary(`Boundary ${++created}`),
  },
  {
    kind: "Tier",
    load: () => import("~/server/api/tiers/users/add.post"),
    loadEdit: () => import("~/server/api/tiers/users/edit.put"),
    membership: () => db.Tier_User,
    create: () => db.Tier.create({ name: `Company ${++created}`, ...stamps } as never),
  },
];

describe.each(kinds)("$kind members", ({ kind, load, loadEdit, membership, create }) => {
  const idKey = `${kind}Id`;
  const roleKey = `${kind}RoleId`;

  async function ownedEntity() {
    const entity = await create();
    await membership().bulkCreate([
      { [idKey]: entity.id, UserId: people.owner, [roleKey]: OWNER },
      { [idKey]: entity.id, UserId: people.coOwner, [roleKey]: CO_OWNER },
    ] as never);
    return entity.id;
  }

  async function rolesOn(entityId: number) {
    const rows: any[] = await membership().findAll({ where: { [idKey]: entityId } });
    return Object.fromEntries(rows.map((row) => [row.UserId, row[roleKey]]));
  }

  async function request(
    route: "add" | "edit",
    as: number,
    entityId: number,
    UserId: unknown,
    role: unknown,
  ) {
    callerId = as;
    const handler = ((await (route === "add" ? load() : loadEdit())) as { default: Handler })
      .default;
    return handler({ body: { UserId, [idKey]: entityId, [roleKey]: role } });
  }

  test.each([OWNER, String(OWNER)])(
    "refuses a Co-owner who makes themselves Owner (role sent as %j)",
    async (role) => {
      const entityId = await ownedEntity();

      await expect(
        request("edit", people.coOwner, entityId, people.coOwner, role),
      ).rejects.toMatchObject({
        statusCode: 403,
      });

      expect(await rolesOn(entityId)).toEqual({
        [people.owner]: OWNER,
        [people.coOwner]: CO_OWNER,
      });
    },
  );

  test("refuses a Co-owner who adds a member as Owner", async () => {
    const entityId = await ownedEntity();

    await expect(
      request("add", people.coOwner, entityId, people.newcomer, OWNER),
    ).rejects.toMatchObject({
      statusCode: 403,
    });

    expect(await rolesOn(entityId)).toEqual({ [people.owner]: OWNER, [people.coOwner]: CO_OWNER });
  });

  test("refuses a Co-owner who adds the Owner again with a lower role", async () => {
    const entityId = await ownedEntity();

    await expect(
      request("add", people.coOwner, entityId, people.owner, REVIEWER),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(await rolesOn(entityId)).toEqual({ [people.owner]: OWNER, [people.coOwner]: CO_OWNER });
  });

  test("lets a Co-owner add a member and change their role below Owner", async () => {
    const entityId = await ownedEntity();

    await request("add", people.coOwner, entityId, people.newcomer, EDITOR);
    await request("edit", people.coOwner, entityId, people.newcomer, REVIEWER);

    expect((await rolesOn(entityId))[people.newcomer]).toBe(REVIEWER);
  });

  test.each([OWNER, String(OWNER)])(
    "lets the Owner hand over the role and stay on as Co-owner (role sent as %j)",
    async (role) => {
      const entityId = await ownedEntity();

      await request("edit", people.owner, entityId, people.coOwner, role);

      expect(await rolesOn(entityId)).toEqual({
        [people.owner]: CO_OWNER,
        [people.coOwner]: OWNER,
      });
    },
  );

  test("lets an Admin who is not a member give the Owner role", async () => {
    const entityId = await ownedEntity();

    await request("edit", people.admin, entityId, people.coOwner, OWNER);

    expect(await rolesOn(entityId)).toEqual({ [people.owner]: CO_OWNER, [people.coOwner]: OWNER });
  });

  test("refuses to hand the Owner role to someone who is not a member", async () => {
    const entityId = await ownedEntity();

    await expect(
      request("edit", people.owner, entityId, people.newcomer, OWNER),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(await rolesOn(entityId)).toEqual({ [people.owner]: OWNER, [people.coOwner]: CO_OWNER });
  });

  test("keeps the Owner when the Owner's own id arrives as a string", async () => {
    const entityId = await ownedEntity();

    await request("edit", people.owner, entityId, String(people.owner), OWNER);

    expect(await rolesOn(entityId)).toEqual({ [people.owner]: OWNER, [people.coOwner]: CO_OWNER });
  });
});
