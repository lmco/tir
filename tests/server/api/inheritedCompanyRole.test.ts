import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  ADMIN,
  CO_OWNER,
  EDITOR,
  OWNER,
  REVIEWER,
  openInheritanceDb,
  stamps,
  type InheritanceDb,
} from "../helpers/inheritanceDb";

const caller = vi.hoisted(() => ({ id: 0 }));
vi.mock("../../../server/auth/sessionService", () => ({
  SessionService: class {
    validateSession() {
      return Promise.resolve({ UserId: caller.id, authMethod: "local" });
    }
  },
}));
vi.mock("../../../server/utils/token", () => ({
  readBearerToken: () => null,
  requestContext: () => ({}),
  resolveToken: () => Promise.resolve(null),
}));
vi.mock("../../../server/audit/auditLogger", () => ({
  auditLogger: { info: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../server/audit/settings", () => ({
  auditSettings: () => ({ failurePolicy: "strict", trustedProxyDepth: 0, problems: [] }),
}));

type Request = { body?: unknown; query?: Record<string, unknown> };
type Handler = (event: unknown) => Promise<any>;

const routes = {
  edit: () => import("~/server/api/tiers/edit.put"),
  create: () => import("~/server/api/tiers/create.post"),
  remove: () => import("~/server/api/tiers/remove.post"),
  list: () => import("~/server/api/tiers/list.post"),
  memberList: () => import("~/server/api/tiers/users/list.get"),
  memberEdit: () => import("~/server/api/tiers/users/edit.put"),
  memberRemove: () => import("~/server/api/tiers/users/remove.post"),
  favoriteList: () => import("~/server/api/favorites/list.get"),
  favoriteAdd: () => import("~/server/api/favorites/tiers/[tierId].post"),
};

let db: InheritanceDb;
let userCheck: typeof import("~/server/utils/permissionCheck").userCheck;

beforeAll(async () => {
  db = await openInheritanceDb();
  const permissionCheck = await import("~/server/utils/permissionCheck");
  userCheck = permissionCheck.userCheck;
  vi.stubGlobal("getCookie", () => "session-id");
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: Request) => Promise.resolve(event.body));
  vi.stubGlobal("getQuery", (event: Request) => event.query ?? {});
  vi.stubGlobal("getRouterParam", (event: Request, name: string) => event.query?.[name]);
  vi.stubGlobal("userCheck", permissionCheck.userCheck);
  vi.stubGlobal("requireSessionUser", permissionCheck.requireSessionUser);
  db.sequelize.addHook("beforeValidate", (row: any) => {
    row.lastUpdate ??= stamps.lastUpdate;
    row.creationDate ??= stamps.creationDate;
  });
}, 60_000);

afterAll(() => db?.close());

async function send(route: keyof typeof routes, as: number, request: Request = {}) {
  caller.id = as;
  const { default: handler } = (await routes[route]()) as { default: Handler };
  return handler({
    ...request,
    path: `/api/tiers/${route}`,
    node: { req: { method: "POST", headers: {}, socket: { remoteAddress: "127.0.0.1" } } },
  });
}

function checkAs(userId: number, boundaryId?: number, tierId?: number) {
  caller.id = userId;
  return userCheck({}, undefined, boundaryId, tierId === undefined ? undefined : String(tierId));
}

async function parentAndChild(childInherits: boolean) {
  const parent = await db.addCompany();
  const child = await db.addCompany(parent, childInherits);
  const childOwner = await db.companyMember(child, OWNER);
  return { parent, child, childOwner };
}

const optionOf = async (id: number) => (await db.Tier.findByPk(id))!.inheritRoles;

const entriesFor = async (id: number) =>
  (
    await db.AuditLog.findAll({
      where: { action: "company.inheritance.change", targetId: String(id) },
      order: [["id", "ASC"]],
    })
  ).map((entry: any) => ({
    actorUserId: entry.actorUserId,
    detail: entry.detail,
    targetType: entry.targetType,
    targetLabel: entry.targetLabel,
  }));

const storedRoles = async (TierId: number) =>
  Object.fromEntries(
    ((await db.Tier_User.findAll({ where: { TierId } })) as any[]).map((row) => [
      row.UserId,
      row.TierRoleId,
    ]),
  );

describe("userCheck", () => {
  test("with the options on at a child company and its boundary a parent company Editor can edit the boundary", async () => {
    const { parent, child } = await parentAndChild(true);
    const boundary = await db.addBoundaryTo(child, true);
    const editor = await db.companyMember(parent, EDITOR);

    const check = await checkAs(editor, boundary, child);

    expect(check.BoundaryRoleId).toBe(EDITOR);
    expect(check.TierRoleId).toBe(EDITOR);
  });

  test("turning the option off at the child company stops the role below it", async () => {
    const { parent, child, childOwner } = await parentAndChild(true);
    const boundary = await db.addBoundaryTo(child, true);
    const editor = await db.companyMember(parent, EDITOR);
    await send("edit", childOwner, { body: { id: child, inheritRoles: false } });

    const check = await checkAs(editor, boundary, child);

    expect(check.BoundaryRoleId).toBeNull();
    expect(check.TierRoleId).toBeNull();
  });

  test("with every option off a parent company role gives nothing below", async () => {
    const { parent, child } = await parentAndChild(false);
    const boundary = await db.addBoundaryTo(child, false);
    const owner = await db.companyMember(parent, OWNER);

    const check = await checkAs(owner, boundary, child);

    expect(check.BoundaryRoleId).toBeNull();
    expect(check.TierRoleId).toBeNull();
    expect((await checkAs(owner, undefined, parent)).TierRoleId).toBe(OWNER);
  });

  test("an Admin is not a member through inheritance", async () => {
    const { parent, child } = await parentAndChild(true);
    const admin = await db.addUser(ADMIN);
    await db.companyMember(parent, EDITOR);

    expect((await checkAs(admin, undefined, child)).TierRoleId).toBeNull();
  });
});

describe("the company option", () => {
  test("the Owner turns it on and the change is audited", async () => {
    const { child, childOwner } = await parentAndChild(false);
    const name = (await db.Tier.findByPk(child))!.name;

    await send("edit", childOwner, { body: { id: child, inheritRoles: true } });

    expect(await optionOf(child)).toBe(true);
    expect((await db.Tier.findByPk(child))!.lastUpdate).not.toBe(stamps.lastUpdate);
    expect(await entriesFor(child)).toEqual([
      {
        actorUserId: childOwner,
        detail: { from: { inheritRoles: false }, to: { inheritRoles: true } },
        targetType: "Tier",
        targetLabel: name,
      },
    ]);
  });

  test("a request that repeats the current value or leaves it out writes no entry", async () => {
    const { child, childOwner } = await parentAndChild(true);

    await send("edit", childOwner, { body: { id: child, inheritRoles: true } });
    await send("edit", childOwner, { body: { id: child, name: db.nextName("Renamed") } });

    expect(await optionOf(child)).toBe(true);
    expect(await entriesFor(child)).toEqual([]);
  });

  test("two requests that turn it on at once write one entry", async () => {
    const { child, childOwner } = await parentAndChild(false);
    const name = db.nextName("Renamed");

    await Promise.all([
      send("edit", childOwner, { body: { id: child, inheritRoles: true } }),
      send("edit", childOwner, { body: { id: child, inheritRoles: true, name } }),
    ]);

    expect(await optionOf(child)).toBe(true);
    expect((await db.Tier.findByPk(child))!.name).toBe(name);
    expect(await entriesFor(child)).toHaveLength(1);
  });

  test("a stale request leaves the option as a later request stored it", async () => {
    const { child, childOwner } = await parentAndChild(false);
    const onPostgres = db.sequelize.getDialect() === "postgres";
    const transaction = db.sequelize.transaction.bind(db.sequelize);
    const update = db.Tier.update.bind(db.Tier);
    const name = db.nextName("Stale");
    vi.spyOn(db.sequelize, "transaction").mockImplementationOnce((async (work: any) => {
      await send("edit", childOwner, { body: { id: child, inheritRoles: true } });
      vi.spyOn(db.Tier, "update").mockImplementationOnce((async (values: any, options: any) => {
        const result = await update(values, options);
        if (onPostgres) {
          await send("edit", childOwner, { body: { id: child, inheritRoles: false } });
          return result;
        }
        // SQLite holds the write lock for this transaction, so the later change has to join it.
        await update({ inheritRoles: false }, { ...options, where: { id: child } });
        return result;
      }) as never);
      return transaction(work);
    }) as never);

    await send("edit", childOwner, { body: { id: child, inheritRoles: true, name } });

    expect(await optionOf(child)).toBe(false);
    expect((await db.Tier.findByPk(child))!.name).toBe(name);
    const entries = await entriesFor(child);
    expect(entries.map((entry: any) => entry.detail.to.inheritRoles)).toEqual(
      onPostgres ? [true, false] : [true],
    );
  });

  test("a Co-owner who is a member turns it on", async () => {
    const { child } = await parentAndChild(false);
    const coOwner = await db.companyMember(child, CO_OWNER);

    await send("edit", coOwner, { body: { id: child, inheritRoles: true } });

    expect(await optionOf(child)).toBe(true);
  });

  test("an inherited Co-owner turns it off and is named in the entry", async () => {
    const { parent, child } = await parentAndChild(true);
    const parentOwner = await db.companyMember(parent, OWNER);

    await send("edit", parentOwner, { body: { id: child, inheritRoles: false } });

    expect(await optionOf(child)).toBe(false);
    expect((await entriesFor(child)).map((entry) => entry.actorUserId)).toEqual([parentOwner]);
  });

  test("an Admin who is not a member turns it on", async () => {
    const { child } = await parentAndChild(false);
    const admin = await db.addUser(ADMIN);

    await send("edit", admin, { body: { id: child, inheritRoles: true } });

    expect(await optionOf(child)).toBe(true);
  });

  test.each([
    ["an Editor who is a member", false],
    ["an inherited Editor", true],
  ])("%s is refused and nothing changes", async (_, inheriting) => {
    const { parent, child } = await parentAndChild(inheriting);
    const editor = await db.companyMember(inheriting ? parent : child, EDITOR);

    await expect(
      send("edit", editor, { body: { id: child, inheritRoles: !inheriting } }),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(await optionOf(child)).toBe(inheriting);
    expect(await entriesFor(child)).toEqual([]);
  });

  test("a parent company Owner with the option off is refused", async () => {
    const { parent, child } = await parentAndChild(false);
    const parentOwner = await db.companyMember(parent, OWNER);

    await expect(
      send("edit", parentOwner, { body: { id: child, inheritRoles: true } }),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(await optionOf(child)).toBe(false);
  });

  test("turning it on at a company with no parent is refused and writes no entry", async () => {
    const company = await db.addCompany();
    const owner = await db.companyMember(company, OWNER);
    const name = (await db.Tier.findByPk(company))!.name;

    await expect(
      send("edit", owner, { body: { id: company, inheritRoles: true, name: db.nextName("New") } }),
    ).rejects.toMatchObject({ statusCode: 422 });
    expect(await optionOf(company)).toBe(false);
    expect((await db.Tier.findByPk(company))!.name).toBe(name);
    expect(await entriesFor(company)).toEqual([]);
  });

  test("a company with no parent that has it stored on can still turn it off", async () => {
    const company = await db.addCompany(null, true);
    const owner = await db.companyMember(company, OWNER);

    await send("edit", owner, { body: { id: company, inheritRoles: true } });
    expect(await entriesFor(company)).toEqual([]);

    await send("edit", owner, { body: { id: company, inheritRoles: false } });
    expect(await optionOf(company)).toBe(false);
    expect((await entriesFor(company)).map((entry) => entry.detail.to)).toEqual([
      { inheritRoles: false },
    ]);
  });

  test("a value that is not a boolean is refused", async () => {
    const { child, childOwner } = await parentAndChild(false);

    await expect(
      send("edit", childOwner, { body: { id: child, inheritRoles: "true" } }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  test("a new company starts with it off even when the request turns it on", async () => {
    const parent = await db.addCompany();
    const editor = await db.companyMember(parent, EDITOR);
    const name = db.nextName("Company");

    await send("create", editor, { body: { name, parentId: parent, inheritRoles: true } });

    expect((await db.Tier.findOne({ where: { name } }))?.inheritRoles).toBe(false);
  });
});

describe("the company member list", () => {
  const memberList = async (as: number, TierId: number) =>
    (await send("memberList", as, { query: { TierId: String(TierId) } })).Tier_Users;

  test("with the option off lists the stored members as before", async () => {
    const { parent, child, childOwner } = await parentAndChild(false);
    await db.companyMember(parent, EDITOR);

    expect(await memberList(childOwner, child)).toEqual([
      expect.objectContaining({
        UserId: childOwner,
        TierId: child,
        TierRoleId: OWNER,
        TierRole: expect.objectContaining({ id: OWNER, name: "Owner" }),
        User: expect.objectContaining({ id: childOwner }),
        ownRoleId: OWNER,
        inheritedFrom: null,
        readOnly: false,
      }),
    ]);
  });

  test("marks inherited members read-only with the company the role comes from", async () => {
    const parent = await db.addCompany();
    const middle = await db.addCompany(parent, true);
    const child = await db.addCompany(middle, true);
    const childOwner = await db.companyMember(child, OWNER);
    const parentOwner = await db.companyMember(parent, OWNER);
    const parentName = (await db.Tier.findByPk(parent))!.name;

    const rows = await memberList(childOwner, child);

    expect(rows.map((row: any) => [row.UserId, row.TierRoleId, row.readOnly])).toEqual([
      [childOwner, OWNER, false],
      [parentOwner, CO_OWNER, true],
    ]);
    expect(rows[1].inheritedFrom).toEqual({
      TierId: parent,
      TierRoleId: OWNER,
      companyName: parentName,
    });
    expect(rows[1].TierRole.name).toBe("Co-owner");
  });

  test("an inherited member may read the list", async () => {
    const { parent, child } = await parentAndChild(true);
    const reviewer = await db.companyMember(parent, REVIEWER);

    expect((await memberList(reviewer, child)).map((row: any) => row.UserId)).toContain(reviewer);
  });

  test("a signed-in user with no role is refused", async () => {
    const { parent, child } = await parentAndChild(false);
    const parentEditor = await db.companyMember(parent, EDITOR);

    await expect(memberList(parentEditor, child)).rejects.toMatchObject({ statusCode: 401 });
  });

  test("an Admin with no role may read it", async () => {
    const { child, childOwner } = await parentAndChild(false);
    const admin = await db.addUser(ADMIN);

    expect((await memberList(admin, child)).map((row: any) => row.UserId)).toEqual([childOwner]);
  });
});

describe("company member changes", () => {
  test("the Owner cannot remove a member who is only inherited", async () => {
    const { parent, child, childOwner } = await parentAndChild(true);
    const editor = await db.companyMember(parent, EDITOR);

    await expect(
      send("memberRemove", childOwner, { body: { UserId: editor, TierId: child } }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(await storedRoles(child)).toEqual({ [childOwner]: OWNER });
    expect(await storedRoles(parent)).toEqual({ [editor]: EDITOR });
  });

  test("removing a user who is not a member at all answers 404", async () => {
    const { child, childOwner } = await parentAndChild(false);
    const stranger = await db.addUser();

    await expect(
      send("memberRemove", childOwner, { body: { UserId: stranger, TierId: child } }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  test("an inherited Co-owner may remove a stored member", async () => {
    const { parent, child, childOwner } = await parentAndChild(true);
    const parentOwner = await db.companyMember(parent, OWNER);
    const member = await db.companyMember(child, EDITOR);

    await send("memberRemove", parentOwner, { body: { UserId: member, TierId: child } });

    expect(await storedRoles(child)).toEqual({ [childOwner]: OWNER });
  });

  test("an inherited Co-owner cannot hand the Owner role to a member", async () => {
    const { parent, child, childOwner } = await parentAndChild(true);
    const parentOwner = await db.companyMember(parent, OWNER);
    const member = await db.companyMember(child, EDITOR);

    await expect(
      send("memberEdit", parentOwner, {
        body: { UserId: member, TierId: child, TierRoleId: OWNER },
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await storedRoles(child)).toEqual({ [childOwner]: OWNER, [member]: EDITOR });
  });

  test("a parent company Owner cannot delete the child company", async () => {
    const { parent, child } = await parentAndChild(true);
    const parentOwner = await db.companyMember(parent, OWNER);

    await expect(send("remove", parentOwner, { body: { id: child } })).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(await db.Tier.findByPk(child)).not.toBeNull();
  });
});

describe("the company list and favourites", () => {
  test("the company list gives each child company the caller's effective role", async () => {
    const parent = await db.addCompany();
    const inheriting = await db.addCompany(parent, true);
    const closed = await db.addCompany(parent, false);
    const parentOwner = await db.companyMember(parent, OWNER);

    const rows = await send("list", parentOwner, { body: { parentId: parent } });

    expect(Object.fromEntries(rows.map((row: any) => [row.id, row.myRoleId]))).toEqual({
      [inheriting]: CO_OWNER,
      [closed]: null,
    });
  });

  test("the company list carries only the Owner member row", async () => {
    const { parent, child, childOwner } = await parentAndChild(false);
    await db.companyMember(child, EDITOR);
    const parentEditor = await db.companyMember(parent, EDITOR);

    const [row] = await send("list", parentEditor, { body: { parentId: parent } });

    expect(row.id).toBe(child);
    expect(row.Tier_Users.map((member: any) => [member.UserId, member.TierRoleId])).toEqual([
      [childOwner, OWNER],
    ]);
  });

  test("an inherited member can favourite the company and sees it in the favourites", async () => {
    const { parent, child } = await parentAndChild(true);
    const closed = await db.addCompany(parent, false);
    const editor = await db.companyMember(parent, EDITOR);
    const user = await db.User.findByPk(editor);
    await (user as any).addFavoriteTier(closed);

    await send("favoriteAdd", editor, { query: { tierId: String(child) } });
    const favorites = await send("favoriteList", editor);

    expect(favorites.FavoriteTiers.map((tier: any) => tier.id)).toEqual([child]);
  });

  test("a parent company member with the option off cannot favourite the child", async () => {
    const { parent, child } = await parentAndChild(false);
    const editor = await db.companyMember(parent, EDITOR);

    await expect(
      send("favoriteAdd", editor, { query: { tierId: String(child) } }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
