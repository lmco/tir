import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { openSummaryDb, type SummaryDb } from "../helpers/summaryDb";

const caller = vi.hoisted(() => ({ id: 0 }));
vi.mock("../../../server/auth/sessionService", () => ({
  SessionService: class {
    validateSession() {
      return Promise.resolve({ UserId: caller.id, authMethod: "local" });
    }
  },
}));
vi.mock("../../../server/audit/audit", () => ({
  setAuditActor: vi.fn(),
  setTokenAuditActor: vi.fn(),
}));
vi.mock("../../../server/utils/token", () => ({
  readBearerToken: () => null,
  requestContext: () => ({}),
  resolveToken: () => Promise.resolve(null),
}));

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

type Handler = (event: { body: unknown }) => Promise<unknown>;

let db: SummaryDb;
let userCheck: typeof import("~/server/utils/permissionCheck").userCheck;
let created = 0;

beforeAll(async () => {
  db = await openSummaryDb();
  const permissionCheck = await import("~/server/utils/permissionCheck");
  userCheck = permissionCheck.userCheck;
  vi.stubGlobal("getCookie", () => "session-id");
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: { body: unknown }) => Promise.resolve(event.body));
  vi.stubGlobal("userCheck", permissionCheck.userCheck);
  vi.stubGlobal("requireSessionUser", permissionCheck.requireSessionUser);
  vi.stubGlobal("isRmfVersion", () => Promise.resolve(true));

  await db.UserRole.bulkCreate([
    { id: ADMIN, name: "Admin", ...stamps },
    { id: USER, name: "User", ...stamps },
  ] as never);
  const memberRoles = ["Owner", "Co-owner", "Editor", "Reviewer"].map((name, i) => ({
    id: i + 1,
    name,
    ...stamps,
  }));
  await db.BoundaryRole.bulkCreate(memberRoles as never);
  await db.TierRole.bulkCreate(memberRoles as never);
}, 60_000);

afterAll(() => db?.close());

async function addUser(UserRoleId = USER) {
  const n = ++created;
  const user = await db.User.create({
    firstName: `user${n}`,
    lastName: "Member",
    email: `user${n}@inherit.test`,
    UserRoleId,
    ...stamps,
  } as never);
  return user.id as number;
}

async function companyWithBoundary(inheritRoles: boolean) {
  const company = (await db.Tier.create({ name: `Company ${++created}`, ...stamps } as never))
    .id as number;
  const boundary = await db.addBoundary(`Boundary ${++created}`, { TierId: company, inheritRoles });
  const owner = await addUser();
  await db.Boundary_User.create({
    BoundaryId: boundary.id,
    UserId: owner,
    BoundaryRoleId: OWNER,
  } as never);
  return { company, boundary: boundary.id as number, owner };
}

async function companyMember(TierId: number, TierRoleId: number) {
  const UserId = await addUser();
  await db.Tier_User.create({ TierId, UserId, TierRoleId } as never);
  return UserId;
}

function checkAs(userId: number, systemId?: string, boundaryId?: string | number) {
  caller.id = userId;
  return userCheck({}, systemId, boundaryId);
}

const routes = {
  "create.post": () => import("~/server/api/boundaries/create.post"),
  "delete.post": () => import("~/server/api/boundaries/delete.post"),
  "users/add.post": () => import("~/server/api/boundaries/users/add.post"),
  "users/edit.put": () => import("~/server/api/boundaries/users/edit.put"),
  "users/remove.post": () => import("~/server/api/boundaries/users/remove.post"),
};

async function send(route: keyof typeof routes, as: number, body: unknown) {
  caller.id = as;
  const { default: handler } = (await routes[route]()) as { default: Handler };
  return handler({ body });
}

async function storedRoles(BoundaryId: number) {
  const rows: any[] = await db.Boundary_User.findAll({ where: { BoundaryId } });
  return Object.fromEntries(rows.map((row) => [row.UserId, row.BoundaryRoleId]));
}

describe("userCheck", () => {
  test("with the option off a company Editor has no role on the boundary", async () => {
    const { company, boundary } = await companyWithBoundary(false);
    const editor = await companyMember(company, EDITOR);

    expect((await checkAs(editor, undefined, boundary)).BoundaryRoleId).toBeNull();
  });

  test("with the option off a member gets their own role", async () => {
    const { company, boundary } = await companyWithBoundary(false);
    const member = await companyMember(company, OWNER);
    await db.Boundary_User.create({
      BoundaryId: boundary,
      UserId: member,
      BoundaryRoleId: REVIEWER,
    } as never);

    expect((await checkAs(member, undefined, String(boundary))).BoundaryRoleId).toBe(REVIEWER);
  });

  test("with the option on a company Editor is an Editor by boundary and by system", async () => {
    const { company, boundary } = await companyWithBoundary(true);
    const system = await db.addSystem(boundary, `System ${++created}`);
    const editor = await companyMember(company, EDITOR);

    expect((await checkAs(editor, undefined, boundary)).BoundaryRoleId).toBe(EDITOR);
    expect((await checkAs(editor, String(system.id))).BoundaryRoleId).toBe(EDITOR);
  });

  test("a company Owner is a Co-owner on an inheriting boundary", async () => {
    const { company, boundary } = await companyWithBoundary(true);
    const companyOwner = await companyMember(company, OWNER);

    expect((await checkAs(companyOwner, undefined, boundary)).BoundaryRoleId).toBe(CO_OWNER);
  });

  test("removal from the company ends the role", async () => {
    const { company, boundary } = await companyWithBoundary(true);
    const editor = await companyMember(company, EDITOR);
    await db.Tier_User.destroy({ where: { TierId: company, UserId: editor } });

    expect((await checkAs(editor, undefined, boundary)).BoundaryRoleId).toBeNull();
  });

  test("an unknown system is refused", async () => {
    const user = await addUser();

    await expect(checkAs(user, "999999")).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe("Owner-only routes on an inheriting boundary", () => {
  test("a company Owner cannot delete the boundary", async () => {
    const { company, boundary } = await companyWithBoundary(true);
    const companyOwner = await companyMember(company, OWNER);

    await expect(send("delete.post", companyOwner, { id: boundary })).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(await db.Boundary.findByPk(boundary)).not.toBeNull();
  });

  test("a company Owner cannot make themselves Owner", async () => {
    const { company, boundary, owner } = await companyWithBoundary(true);
    const companyOwner = await companyMember(company, OWNER);
    await db.Boundary_User.create({
      BoundaryId: boundary,
      UserId: companyOwner,
      BoundaryRoleId: REVIEWER,
    } as never);

    await expect(
      send("users/edit.put", companyOwner, {
        UserId: companyOwner,
        BoundaryId: boundary,
        BoundaryRoleId: OWNER,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await storedRoles(boundary)).toEqual({ [owner]: OWNER, [companyOwner]: REVIEWER });
  });

  test("an inherited Co-owner cannot hand the Owner role to a member", async () => {
    const { company, boundary, owner } = await companyWithBoundary(true);
    const coOwner = await companyMember(company, CO_OWNER);
    const member = await addUser();
    await db.Boundary_User.create({
      BoundaryId: boundary,
      UserId: member,
      BoundaryRoleId: EDITOR,
    } as never);

    await expect(
      send("users/edit.put", coOwner, {
        UserId: member,
        BoundaryId: boundary,
        BoundaryRoleId: OWNER,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await storedRoles(boundary)).toEqual({ [owner]: OWNER, [member]: EDITOR });
  });

  test("an inherited Co-owner may add a member and change their role below Owner", async () => {
    const { company, boundary, owner } = await companyWithBoundary(true);
    const coOwner = await companyMember(company, OWNER);
    const newcomer = await addUser();

    await send("users/add.post", coOwner, {
      UserId: newcomer,
      BoundaryId: boundary,
      BoundaryRoleId: EDITOR,
    });
    await send("users/edit.put", coOwner, {
      UserId: newcomer,
      BoundaryId: boundary,
      BoundaryRoleId: REVIEWER,
    });

    expect(await storedRoles(boundary)).toEqual({ [owner]: OWNER, [newcomer]: REVIEWER });
  });

  test("the Owner cannot edit a role that is only inherited", async () => {
    const { company, boundary, owner } = await companyWithBoundary(true);
    const editor = await companyMember(company, EDITOR);

    await expect(
      send("users/edit.put", owner, {
        UserId: editor,
        BoundaryId: boundary,
        BoundaryRoleId: REVIEWER,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(await storedRoles(boundary)).toEqual({ [owner]: OWNER });
  });

  test("the Owner cannot remove a member who is only inherited", async () => {
    const { company, boundary, owner } = await companyWithBoundary(true);
    const editor = await companyMember(company, EDITOR);

    await expect(
      send("users/remove.post", owner, { UserId: editor, BoundaryId: boundary }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(await storedRoles(boundary)).toEqual({ [owner]: OWNER });
  });

  test("removing a user who is not a member at all answers 404", async () => {
    const { boundary, owner } = await companyWithBoundary(false);
    const stranger = await addUser();

    await expect(
      send("users/remove.post", owner, { UserId: stranger, BoundaryId: boundary }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  test("the boundary Owner still deletes", async () => {
    const { boundary, owner } = await companyWithBoundary(true);

    await expect(send("delete.post", owner, { id: boundary })).resolves.toEqual({ success: 1 });
  });
});

describe("creating a boundary", () => {
  test("starts with the option off even when the request turns it on", async () => {
    const { company } = await companyWithBoundary(false);
    const editor = await companyMember(company, EDITOR);
    const name = `Boundary ${++created}`;

    await send("create.post", editor, {
      name,
      caveats: "",
      TierId: company,
      StigLibraryId: db.library.id,
      PolicyDocumentId: db.documentWithoutControls.id,
      creationDate: stamps.creationDate,
      inheritRoles: true,
    });

    expect((await db.Boundary.findOne({ where: { name } }))?.inheritRoles).toBe(false);
  });
});
