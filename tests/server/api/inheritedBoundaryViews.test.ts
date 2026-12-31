import { DateTime } from "luxon";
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
vi.mock("../../../server/audit/audit", () => ({
  setAuditActor: vi.fn(),
  setTokenAuditActor: vi.fn(),
}));
vi.mock("../../../server/utils/token", () => ({
  readBearerToken: () => null,
  requestContext: () => ({}),
  resolveToken: () => Promise.resolve(null),
}));

type Request = { body?: unknown; query?: Record<string, unknown>; $fetch?: unknown };
type Handler = (event: Request) => Promise<any>;

const routes = {
  memberList: () => import("~/server/api/boundaries/users/list.get"),
  boundaryList: () => import("~/server/api/boundaries/list.post"),
  summary: () => import("~/server/api/boundaries/summary.get"),
  favoriteList: () => import("~/server/api/favorites/list.get"),
  favoriteAdd: () => import("~/server/api/favorites/boundaries/[boundaryId].post"),
  alert: () => import("~/server/api/config/alert.post"),
  checkAlert: () => import("~/server/api/users/checkAlert.get"),
};

let db: InheritanceDb;

beforeAll(async () => {
  db = await openInheritanceDb();
  const permissionCheck = await import("~/server/utils/permissionCheck");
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
  await db.NotificationCategory.create({ id: 2, category: "Evaluation", ...stamps } as never);
}, 60_000);

afterAll(() => db?.close());

async function send(route: keyof typeof routes, as: number, request: Request = {}) {
  caller.id = as;
  const { default: handler } = (await routes[route]()) as { default: Handler };
  return handler(request);
}

const memberList = async (as: number, BoundaryId: number) =>
  (await send("memberList", as, { query: { BoundaryId: String(BoundaryId) } })).Boundary_Users;

describe("the member list", () => {
  test("with the option off lists the stored members as before", async () => {
    const { company, boundary, owner } = await db.companyWithBoundary(false);
    await db.companyMember(company, EDITOR);

    expect(await memberList(owner, boundary)).toEqual([
      {
        UserId: owner,
        BoundaryId: boundary,
        BoundaryRoleId: OWNER,
        User: expect.objectContaining({ id: owner }),
        BoundaryRole: expect.objectContaining({ id: OWNER, name: "Owner" }),
        ownRoleId: OWNER,
        inheritedFrom: null,
        readOnly: false,
      },
    ]);
  });

  test("with the option on lists an inherited member as read-only with its company", async () => {
    const { company, boundary, owner } = await db.companyWithBoundary(true);
    const editor = await db.companyMember(company, EDITOR);
    const companyName = (await db.Tier.findByPk(company))!.name;

    const rows = await memberList(owner, boundary);

    expect(rows.find((row: any) => row.UserId === editor)).toEqual({
      UserId: editor,
      BoundaryId: boundary,
      BoundaryRoleId: EDITOR,
      User: {
        id: editor,
        firstName: expect.any(String),
        lastName: "Member",
        email: expect.any(String),
      },
      BoundaryRole: expect.objectContaining({ id: EDITOR, name: "Editor" }),
      ownRoleId: null,
      inheritedFrom: { TierId: company, TierRoleId: EDITOR, companyName },
      readOnly: true,
    });
    expect(rows.find((row: any) => row.UserId === owner).readOnly).toBe(false);
  });

  test("shows the effective role and keeps the weaker own role of a member", async () => {
    const { company, boundary, owner } = await db.companyWithBoundary(true);
    const member = await db.companyMember(company, OWNER);
    await db.joinBoundary(boundary, member, REVIEWER);

    expect(
      (await memberList(owner, boundary)).find((row: any) => row.UserId === member),
    ).toMatchObject({ BoundaryRoleId: CO_OWNER, ownRoleId: REVIEWER, readOnly: false });
  });

  test("drops an inherited member who leaves the company", async () => {
    const { company, boundary, owner } = await db.companyWithBoundary(true);
    const editor = await db.companyMember(company, EDITOR);
    await db.leaveCompany(company, editor);

    expect((await memberList(owner, boundary)).map((row: any) => row.UserId)).toEqual([owner]);
  });
  test.each([
    [false, "refuses"],
    [true, "answers"],
  ])("with the option %s %s a company member with no boundary role", async (on) => {
    const { company, boundary } = await db.companyWithBoundary(on);
    const editor = await db.companyMember(company, EDITOR);
    const outsider = await db.addUser();

    await expect(memberList(outsider, boundary)).rejects.toMatchObject({ statusCode: 401 });
    if (on) expect(await memberList(editor, boundary)).toHaveLength(2);
    else await expect(memberList(editor, boundary)).rejects.toMatchObject({ statusCode: 401 });
  });

  test("answers an Admin who holds no membership", async () => {
    const { boundary, owner } = await db.companyWithBoundary(false);
    const admin = await db.addUser(ADMIN);

    expect((await memberList(admin, boundary)).map((row: any) => row.UserId)).toEqual([owner]);
  });
});

describe("the explorer", () => {
  test("gives each listed boundary the caller's effective role", async () => {
    const { company, boundary, owner } = await db.companyWithBoundary(true);
    const closed = await db.addBoundary(db.nextName("Boundary"), { TierId: company });
    const companyOwner = await db.companyMember(company, OWNER);
    await db.joinBoundary(closed.id, owner, REVIEWER);
    await db.joinCompany(company, owner, REVIEWER);

    const roleOn = async (as: number) => {
      const listed = await send("boundaryList", as, { body: { TierId: company } });
      return Object.fromEntries(
        JSON.parse(JSON.stringify(listed)).map((row: any) => [row.id, row.myRoleId]),
      );
    };

    expect(await roleOn(companyOwner)).toEqual({ [boundary]: CO_OWNER, [closed.id]: null });
    expect(await roleOn(owner)).toEqual({ [boundary]: OWNER, [closed.id]: REVIEWER });
  });

  test("carries only the Owner's stored row with each boundary", async () => {
    const { company, boundary, owner } = await db.companyWithBoundary(true);
    const editor = await db.companyMember(company, EDITOR);
    await db.joinBoundary(boundary, editor, REVIEWER);

    const listed = await send("boundaryList", editor, { body: { TierId: company } });
    const [row] = JSON.parse(JSON.stringify(listed));

    expect(row.Boundary_Users).toEqual([
      expect.objectContaining({
        UserId: owner,
        BoundaryRoleId: OWNER,
        User: { email: expect.any(String) },
      }),
    ]);
  });

  test("lists an inheriting boundary to a company member as it lists any other", async () => {
    const { company, boundary } = await db.companyWithBoundary(true);
    const closed = await db.addBoundary(db.nextName("Boundary"), { TierId: company });
    const editor = await db.companyMember(company, EDITOR);

    const listed = await send("boundaryList", editor, { body: { TierId: company } });

    expect(listed.map((row: any) => row.id).sort()).toEqual([boundary, closed.id].sort());
  });

  test.each([
    [true, "success"],
    [false, undefined],
  ])("with the option %s opens the boundary for an inherited member", async (on, status) => {
    const { company, boundary } = await db.companyWithBoundary(on);
    const editor = await db.companyMember(company, EDITOR);
    const open = send("summary", editor, {
      query: { BoundaryId: String(boundary), authOnly: true },
    });

    if (status) await expect(open).resolves.toMatchObject({ status });
    else await expect(open).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe("favourites on the dashboard", () => {
  const favourite = (as: number, id: number) =>
    send("favoriteAdd", as, { query: { boundaryId: String(id) } });
  const favourites = async (as: number) =>
    (await send("favoriteList", as)).FavoriteBoundaries.map((row: any) => row.id);

  test("with the option off a company member cannot favourite the boundary", async () => {
    const { company, boundary } = await db.companyWithBoundary(false);
    const editor = await db.companyMember(company, EDITOR);

    await expect(favourite(editor, boundary)).rejects.toMatchObject({ statusCode: 403 });
  });

  test("an inherited member favourites the boundary and sees it listed", async () => {
    const { company, boundary } = await db.companyWithBoundary(true);
    const editor = await db.companyMember(company, EDITOR);

    await favourite(editor, boundary);

    expect(await favourites(editor)).toEqual([boundary]);
  });

  test("leaving the company hides the favourite and refuses a new one", async () => {
    const { company, boundary } = await db.companyWithBoundary(true);
    const editor = await db.companyMember(company, EDITOR);
    await favourite(editor, boundary);
    await db.leaveCompany(company, editor);

    expect(await favourites(editor)).toEqual([]);
    await expect(favourite(editor, boundary)).rejects.toMatchObject({ statusCode: 403 });
  });

  test("turning the option off hides the favourite", async () => {
    const { company, boundary } = await db.companyWithBoundary(true);
    const editor = await db.companyMember(company, EDITOR);
    await favourite(editor, boundary);
    await db.Boundary.update({ inheritRoles: false }, { where: { id: boundary } });

    expect(await favourites(editor)).toEqual([]);
  });

  test("an own member's favourites answer as before", async () => {
    const { boundary, owner } = await db.companyWithBoundary(false);
    await favourite(owner, boundary);

    expect(await send("favoriteList", owner)).toEqual({
      FavoriteTiers: [],
      FavoriteBoundaries: [expect.objectContaining({ id: boundary, inheritRoles: false })],
    });
  });
});

describe("alerts", () => {
  const alert = (as: number, recipients: number[]) =>
    send("alert", as, {
      body: {
        message: "Due soon",
        NotificationCategoryId: 2,
        BoundaryUsers: recipients.map((UserId) => ({ UserId })),
      },
    });

  test("with the option off a company member is not a recipient", async () => {
    const { company, owner } = await db.companyWithBoundary(false);
    const editor = await db.companyMember(company, EDITOR);

    await expect(alert(owner, [editor])).rejects.toMatchObject({ statusCode: 403 });
    await expect(alert(editor, [owner])).rejects.toMatchObject({ statusCode: 403 });
  });

  test("with the option on an inherited member is a recipient and a sender", async () => {
    const { company, owner } = await db.companyWithBoundary(true);
    const editor = await db.companyMember(company, EDITOR);

    await expect(alert(owner, [owner, editor])).resolves.toEqual({ success: true });
    await expect(alert(editor, [owner])).resolves.toEqual({ success: true });
  });

  test("leaving the company ends alerts", async () => {
    const { company, owner } = await db.companyWithBoundary(true);
    const editor = await db.companyMember(company, EDITOR);
    await db.leaveCompany(company, editor);

    await expect(alert(owner, [editor])).rejects.toMatchObject({ statusCode: 403 });
  });

  async function dueItem(BoundaryId: number) {
    const stig = await db.addStig(db.nextName("STIG"));
    const rule = await db.addRule(stig, "high");
    const evaluation = await db.addEvaluation(BoundaryId, stig.id, stamps.lastUpdate);
    await db.EvaluationItem.create({
      EvaluationId: evaluation.id,
      StigDatumId: rule.id,
      Scheduled_Completion_Date: DateTime.now().plus({ days: 5 }).toISODate(),
      ...stamps,
    } as never);
  }

  async function dueDateRecipients(as: number) {
    const sent: number[][] = [];
    const $fetch = (_: string, { body }: { body: { BoundaryUsers: { UserId: number }[] } }) => {
      sent.push(body.BoundaryUsers.map((user) => user.UserId).sort());
      return Promise.resolve({ success: true });
    };
    await send("checkAlert", as, { $fetch });
    return sent;
  }

  test("a due date alerts the inherited members of an inheriting boundary", async () => {
    const { company, boundary, owner } = await db.companyWithBoundary(true);
    const editor = await db.companyMember(company, EDITOR);
    await dueItem(boundary);

    expect(await dueDateRecipients(editor)).toEqual([[owner, editor].sort()]);
  });

  test("with the option off a due date alerts the stored members only", async () => {
    const { company, boundary, owner } = await db.companyWithBoundary(false);
    await db.companyMember(company, EDITOR);
    await dueItem(boundary);

    expect(await dueDateRecipients(owner)).toEqual([[owner]]);
  });
});
