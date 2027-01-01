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
import type { MemberPropagation } from "~/types/memberPropagation";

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

type Handler = (event: unknown) => Promise<any>;

const routes = {
  preview: () => import("~/server/api/tiers/[tierId]/users/[userId]/propagate.get"),
  run: () => import("~/server/api/tiers/[tierId]/users/[userId]/propagate.post"),
};

let db: InheritanceDb;
let planPropagation: typeof import("~/server/utils/memberPropagation").planPropagation;

beforeAll(async () => {
  db = await openInheritanceDb();
  const permissionCheck = await import("~/server/utils/permissionCheck");
  ({ planPropagation } = await import("~/server/utils/memberPropagation"));
  vi.stubGlobal("getCookie", () => "session-id");
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: { body?: unknown }) => Promise.resolve(event.body));
  vi.stubGlobal("userCheck", permissionCheck.userCheck);
  vi.stubGlobal("requireSessionUser", permissionCheck.requireSessionUser);
  db.sequelize.addHook("beforeValidate", (row: any) => {
    row.lastUpdate ??= stamps.lastUpdate;
    row.creationDate ??= stamps.creationDate;
  });
}, 60_000);

afterAll(() => db?.close());

function eventFor(route: keyof typeof routes, tierId: number | string, userId: number | string) {
  return {
    context: { params: { tierId: String(tierId), userId: String(userId) }, requestId: "req-1" },
    path: `/api/tiers/${tierId}/users/${userId}/propagate`,
    node: {
      req: {
        method: route === "run" ? "POST" : "GET",
        headers: {},
        socket: { remoteAddress: "127.0.0.1" },
      },
    },
  };
}

async function send(
  route: keyof typeof routes,
  as: number,
  tierId: number,
  userId: number,
  body?: unknown,
): Promise<MemberPropagation> {
  caller.id = as;
  const { default: handler } = (await routes[route]()) as { default: Handler };
  return handler({ ...eventFor(route, tierId, userId), body });
}

const preview = (as: number, tierId: number, userId: number) => send("preview", as, tierId, userId);

async function run(as: number, tierId: number, userId: number) {
  const { planId } = await preview(as, tierId, userId);
  return send("run", as, tierId, userId, { planId });
}

function outcomes(propagation: MemberPropagation) {
  return Object.fromEntries(
    propagation.groups.flatMap((group) =>
      [...(group.company ? [group.company] : []), ...group.boundaries].map((target) => [
        `${target.type} ${target.id}`,
        target,
      ]),
    ),
  );
}

function idsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(idsIn);
  if (value === null || typeof value !== "object") return [];
  const { type, id } = value as { type?: string; id?: number };
  const own = type && typeof id === "number" ? [`${type} ${id}`] : [];
  return Object.entries(value).reduce((ids, [key, field]) => {
    if (key === "TierId" || key === "parentId")
      return typeof field === "number" ? [...ids, `Tier ${field}`] : ids;
    return [...ids, ...idsIn(field)];
  }, own);
}

const outcomeOf = (propagation: MemberPropagation, type: string, id: number) =>
  outcomes(propagation)[`${type} ${id}`];

const boundaryRole = async (BoundaryId: number, UserId: number) =>
  ((await db.Boundary_User.findOne({ where: { BoundaryId, UserId } })) as any)?.BoundaryRoleId ??
  null;

const companyRole = async (TierId: number, UserId: number) =>
  ((await db.Tier_User.findOne({ where: { TierId, UserId } })) as any)?.TierRoleId ?? null;

const entriesFor = async (TierId: number, UserId: number) =>
  (
    await db.AuditLog.findAll({
      where: { action: "company.member.propagate", targetId: String(TierId) },
      order: [["id", "ASC"]],
    })
  )
    .map((entry: any) => entry.toJSON())
    .filter((entry: any) => entry.targetUserId === UserId);

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error: any) {
    return { statusCode: error.statusCode, code: error.data?.code };
  }
  throw new Error("expected the request to be refused");
}

async function threeLevels(member: number = EDITOR) {
  const top = await db.addCompany();
  const middle = await db.addCompany(top);
  const bottom = await db.addCompany(middle);
  const boundaries = {
    top: await db.addBoundaryTo(top, false),
    middle: await db.addBoundaryTo(middle, false),
    bottom: await db.addBoundaryTo(bottom, false),
  };
  const memberId = await db.companyMember(top, member);
  const admin = await db.addUser(ADMIN);
  return { top, middle, bottom, boundaries, memberId, admin };
}

describe("the preview", () => {
  test("lists every company and boundary below and writes nothing", async () => {
    const tree = await threeLevels();

    const result = await preview(tree.admin, tree.top, tree.memberId);

    expect(result.groups.map((group) => [group.TierId, group.depth, group.company?.id])).toEqual([
      [tree.top, 0, undefined],
      [tree.middle, 1, tree.middle],
      [tree.bottom, 2, tree.bottom],
    ]);
    expect(result.counts).toEqual({ set: 5, alreadyHeld: 0 });
    expect(await boundaryRole(tree.boundaries.bottom, tree.memberId)).toBeNull();
    expect(await companyRole(tree.middle, tree.memberId)).toBeNull();
    expect(await entriesFor(tree.top, tree.memberId)).toEqual([]);
  });

  test("and the run list the same targets with the same outcomes", async () => {
    const tree = await threeLevels();
    await db.joinBoundary(tree.boundaries.middle, tree.memberId, CO_OWNER);
    const coOwner = await db.companyMember(tree.top, CO_OWNER);
    await db.joinBoundary(tree.boundaries.top, coOwner, CO_OWNER);
    await db.joinBoundary(tree.boundaries.middle, coOwner, OWNER);

    const before = await preview(coOwner, tree.top, tree.memberId);
    const after = await send("run", coOwner, tree.top, tree.memberId, {
      planId: before.planId,
    });

    expect(after).toEqual(before);
    expect(after.counts).toEqual({ set: 1, alreadyHeld: 1 });
    expect(after.groups.map((group) => [group.TierId, group.depth, group.company])).toEqual([
      [tree.top, 0, null],
      [tree.middle, 1, null],
    ]);
  });

  test("ends on a company whose parentId loops back", async () => {
    const tree = await threeLevels();
    await db.Tier.update({ parentId: tree.bottom }, { where: { id: tree.top } });

    const result = await preview(tree.admin, tree.top, tree.memberId);

    expect(result.groups.map((group) => group.TierId)).toEqual([
      tree.top,
      tree.middle,
      tree.bottom,
    ]);
  });
});

describe("a run", () => {
  test("by an Admin writes the role on every company and boundary of a three-level tree", async () => {
    const tree = await threeLevels();

    const result = await run(tree.admin, tree.top, tree.memberId);

    expect(result.counts).toEqual({ set: 5, alreadyHeld: 0 });
    for (const boundary of Object.values(tree.boundaries)) {
      expect(await boundaryRole(boundary, tree.memberId)).toBe(EDITOR);
    }
    expect(await companyRole(tree.middle, tree.memberId)).toBe(EDITOR);
    expect(await companyRole(tree.bottom, tree.memberId)).toBe(EDITOR);
    expect(outcomeOf(result, "Boundary", tree.boundaries.bottom)).toMatchObject({
      outcome: "set",
      roleBefore: null,
      roleWritten: EDITOR,
    });
  });

  test("never lowers an equal or stronger role the member holds", async () => {
    const tree = await threeLevels();
    await db.joinBoundary(tree.boundaries.top, tree.memberId, CO_OWNER);
    await db.joinCompany(tree.middle, tree.memberId, EDITOR);

    const result = await run(tree.admin, tree.top, tree.memberId);

    expect(await boundaryRole(tree.boundaries.top, tree.memberId)).toBe(CO_OWNER);
    expect(outcomeOf(result, "Boundary", tree.boundaries.top)).toMatchObject({
      outcome: "alreadyHeld",
      roleBefore: CO_OWNER,
      roleWritten: null,
    });
    expect(outcomeOf(result, "Tier", tree.middle).outcome).toBe("alreadyHeld");
  });

  test("raises a weaker role and gives the role held before in the result and the entry", async () => {
    const tree = await threeLevels();
    await db.joinBoundary(tree.boundaries.middle, tree.memberId, REVIEWER);

    const result = await run(tree.admin, tree.top, tree.memberId);

    expect(await boundaryRole(tree.boundaries.middle, tree.memberId)).toBe(EDITOR);
    expect(outcomeOf(result, "Boundary", tree.boundaries.middle)).toMatchObject({
      outcome: "set",
      roleBefore: REVIEWER,
      roleWritten: EDITOR,
    });
    const [entry] = await entriesFor(tree.top, tree.memberId);
    expect(entry.detail.changed).toContainEqual({
      type: "Boundary",
      id: tree.boundaries.middle,
      name: expect.any(String),
      roleBefore: REVIEWER,
    });
  });

  test("writes a company Owner as Co-owner and leaves each Owner below in place", async () => {
    const tree = await threeLevels(OWNER);
    const boundaryOwner = await db.addUser();
    await db.joinBoundary(tree.boundaries.middle, boundaryOwner, OWNER);

    const result = await run(tree.admin, tree.top, tree.memberId);

    expect(result.roleToWrite).toBe(CO_OWNER);
    expect(await boundaryRole(tree.boundaries.middle, tree.memberId)).toBe(CO_OWNER);
    expect(await companyRole(tree.bottom, tree.memberId)).toBe(CO_OWNER);
    expect(await boundaryRole(tree.boundaries.middle, boundaryOwner)).toBe(OWNER);
    const written = Object.values(outcomes(result)).map((target) => target.roleWritten);
    expect(written).not.toContain(OWNER);
  });

  test("leaves out a target the actor cannot manage members on and reaches what is below it", async () => {
    const top = await db.addCompany();
    const managed = await db.addCompany(top);
    const unmanaged = await db.addCompany(top);
    const below = await db.addCompany(unmanaged);
    const managedBoundary = await db.addBoundaryTo(managed, false);
    const unmanagedBoundary = await db.addBoundaryTo(unmanaged, false);
    const member = await db.companyMember(top, EDITOR);
    const actor = await db.companyMember(top, CO_OWNER);
    await db.joinCompany(managed, actor, CO_OWNER);
    await db.joinBoundary(managedBoundary, actor, CO_OWNER);
    await db.joinCompany(below, actor, CO_OWNER);
    const editorThere = await db.addUser();
    await db.joinBoundary(unmanagedBoundary, editorThere, EDITOR);
    const hidden = {
      ids: [`Tier ${unmanaged}`, `Boundary ${unmanagedBoundary}`],
      names: [
        (await db.Tier.findByPk(unmanaged))!.name,
        (await db.Boundary.findByPk(unmanagedBoundary))!.name,
      ],
    };

    const before = await preview(actor, top, member);
    const result = await send("run", actor, top, member, { planId: before.planId });

    expect(result).toEqual(before);
    expect(Object.keys(outcomes(result)).sort()).toEqual(
      [`Tier ${managed}`, `Boundary ${managedBoundary}`, `Tier ${below}`].sort(),
    );
    expect(result.counts).toEqual({ set: 3, alreadyHeld: 0 });
    expect(result.groups.find((group) => group.TierId === below)).toMatchObject({
      parentId: top,
      depth: 1,
    });
    expect(await companyRole(unmanaged, member)).toBeNull();
    expect(await boundaryRole(unmanagedBoundary, member)).toBeNull();
    expect(await companyRole(managed, member)).toBe(EDITOR);
    expect(await companyRole(below, member)).toBe(EDITOR);

    const [entry] = await entriesFor(top, member);
    expect(entry.targetLabel).toBe((await db.Tier.findByPk(top))!.name);
    for (const shown of [before, result, entry.detail]) {
      const text = JSON.stringify(shown);
      for (const name of hidden.names) expect(text).not.toContain(`"${name}"`);
      for (const id of hidden.ids) expect(idsIn(shown)).not.toContain(id);
    }
  });

  test("with nothing below that the actor can manage returns no groups and still records the run", async () => {
    const top = await db.addCompany();
    const boundary = await db.addBoundaryTo(top, false);
    const member = await db.companyMember(top, REVIEWER);
    const actor = await db.companyMember(top, OWNER);
    await db.joinBoundary(boundary, actor, EDITOR);

    const result = await run(actor, top, member);

    expect(result.groups).toEqual([]);
    expect(result.counts).toEqual({ set: 0, alreadyHeld: 0 });
    const [entry] = await entriesFor(top, member);
    expect(entry.targetLabel).toBe((await db.Tier.findByPk(top))!.name);
    expect(entry.detail).toMatchObject({ counts: { set: 0, alreadyHeld: 0 }, changed: [] });
  });

  test("a run that changes nothing writes an entry that says so", async () => {
    const tree = await threeLevels();
    await run(tree.admin, tree.top, tree.memberId);

    const again = await run(tree.admin, tree.top, tree.memberId);

    expect(again.counts).toEqual({ set: 0, alreadyHeld: 5 });
    const entries = await entriesFor(tree.top, tree.memberId);
    expect(entries).toHaveLength(2);
    expect(entries[1].detail).toMatchObject({ counts: { set: 0, alreadyHeld: 5 }, changed: [] });
  });

  test("reaches through the actor's inherited role and gives an explicit row where the member only inherits", async () => {
    const top = await db.addCompany();
    const child = await db.addCompany(top, true);
    const inheriting = await db.addBoundaryTo(child, true);
    const closed = await db.addBoundaryTo(child, false);
    const member = await db.companyMember(top, EDITOR);
    const owner = await db.companyMember(top, OWNER);

    const result = await run(owner, top, member);

    expect(outcomeOf(result, "Tier", child)).toMatchObject({ outcome: "set", roleBefore: null });
    expect(outcomeOf(result, "Boundary", inheriting)).toMatchObject({
      outcome: "set",
      roleBefore: null,
    });
    expect(outcomeOf(result, "Boundary", closed)).toBeUndefined();
    expect(await companyRole(child, member)).toBe(EDITOR);
    expect(await boundaryRole(inheriting, member)).toBe(EDITOR);
    expect(await boundaryRole(closed, member)).toBeNull();
  });

  test("leaves a boundary created after it alone", async () => {
    const tree = await threeLevels();
    await run(tree.admin, tree.top, tree.memberId);

    const later = await db.addBoundaryTo(tree.middle, false);

    expect(await boundaryRole(later, tree.memberId)).toBeNull();
  });

  test("writes one audit entry with the changed targets and the role each held before", async () => {
    const tree = await threeLevels();
    await db.joinBoundary(tree.boundaries.top, tree.memberId, CO_OWNER);
    await db.joinCompany(tree.bottom, tree.memberId, REVIEWER);

    await run(tree.admin, tree.top, tree.memberId);

    const entries = await entriesFor(tree.top, tree.memberId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorUserId: tree.admin,
      targetType: "Tier",
      targetUserId: tree.memberId,
    });
    expect(entries[0].detail).toMatchObject({
      TierRoleId: EDITOR,
      roleWritten: EDITOR,
      counts: { set: 4, alreadyHeld: 1 },
    });
    expect(
      entries[0].detail.changed.map(({ type, id, roleBefore }: any) => [type, id, roleBefore]),
    ).toEqual([
      ["Tier", tree.middle, null],
      ["Boundary", tree.boundaries.middle, null],
      ["Tier", tree.bottom, REVIEWER],
      ["Boundary", tree.boundaries.bottom, null],
    ]);
  });

  test("of two overlapping runs one writes each row once and the other is refused", async () => {
    const tree = await threeLevels();
    const { planId } = await preview(tree.admin, tree.top, tree.memberId);

    const outcomes = await Promise.allSettled([
      send("run", tree.admin, tree.top, tree.memberId, { planId }),
      send("run", tree.admin, tree.top, tree.memberId, { planId }),
    ]);

    const done = outcomes.flatMap((outcome) =>
      outcome.status === "fulfilled" ? [outcome.value] : [],
    );
    const refused = outcomes.flatMap((outcome) =>
      outcome.status === "rejected" ? [outcome.reason.data?.code] : [],
    );
    expect(done.map((result) => result.counts)).toEqual([{ set: 5, alreadyHeld: 0 }]);
    expect(refused).toEqual(["CONFLICT"]);
    expect(await db.Boundary_User.count({ where: { UserId: tree.memberId } })).toBe(3);
    expect(await entriesFor(tree.top, tree.memberId)).toHaveLength(1);
  });

  test("still runs when a target is renamed after the preview", async () => {
    const tree = await threeLevels();
    const second = await db.addBoundaryTo(tree.top, false);
    await db.Boundary.update({ name: "A first" }, { where: { id: tree.boundaries.top } });
    await db.Boundary.update({ name: "B second" }, { where: { id: second } });
    const { planId } = await preview(tree.admin, tree.top, tree.memberId);
    await db.Boundary.update({ name: "Z last" }, { where: { id: tree.boundaries.top } });
    const fresh = await preview(tree.admin, tree.top, tree.memberId);

    const result = await send("run", tree.admin, tree.top, tree.memberId, { planId });

    expect(fresh.groups[0].boundaries.map((boundary) => boundary.id)).toEqual([
      second,
      tree.boundaries.top,
    ]);
    expect(result).toEqual(fresh);
    expect(await boundaryRole(tree.boundaries.top, tree.memberId)).toBe(EDITOR);
  });

  test("refuses when a target was added after the preview and writes nothing", async () => {
    const tree = await threeLevels();
    const { planId } = await preview(tree.admin, tree.top, tree.memberId);
    const added = await db.addBoundaryTo(tree.middle, false);

    expect(await refusal(send("run", tree.admin, tree.top, tree.memberId, { planId }))).toEqual({
      statusCode: 409,
      code: "CONFLICT",
    });
    expect(await boundaryRole(added, tree.memberId)).toBeNull();
    expect(await boundaryRole(tree.boundaries.top, tree.memberId)).toBeNull();
    expect(await entriesFor(tree.top, tree.memberId)).toEqual([]);
  });

  test("refuses when the member's company role changed after the preview and writes nothing", async () => {
    const tree = await threeLevels();
    const { planId } = await preview(tree.admin, tree.top, tree.memberId);
    await db.Tier_User.update(
      { TierRoleId: REVIEWER },
      { where: { TierId: tree.top, UserId: tree.memberId } },
    );

    expect(await refusal(send("run", tree.admin, tree.top, tree.memberId, { planId }))).toEqual({
      statusCode: 409,
      code: "CONFLICT",
    });
    expect(await boundaryRole(tree.boundaries.top, tree.memberId)).toBeNull();
    expect(await entriesFor(tree.top, tree.memberId)).toEqual([]);
  });

  test("rolls back every write when a role it raises changed during the run", async () => {
    const tree = await threeLevels();
    await db.joinBoundary(tree.boundaries.bottom, tree.memberId, REVIEWER);
    const { planId } = await preview(tree.admin, tree.top, tree.memberId);
    const update = db.Boundary_User.update.bind(db.Boundary_User);
    vi.spyOn(db.Boundary_User, "update").mockImplementationOnce((async (
      values: any,
      options: any,
    ) => {
      await update({ BoundaryRoleId: CO_OWNER }, options);
      return update(values, options);
    }) as never);

    expect(await refusal(send("run", tree.admin, tree.top, tree.memberId, { planId }))).toEqual({
      statusCode: 409,
      code: "CONFLICT",
    });
    expect(await boundaryRole(tree.boundaries.bottom, tree.memberId)).toBe(REVIEWER);
    expect(await boundaryRole(tree.boundaries.top, tree.memberId)).toBeNull();
    expect(await entriesFor(tree.top, tree.memberId)).toEqual([]);
  });
});

describe("who may run it", () => {
  test("someone who does not manage the company's members is refused", async () => {
    const tree = await threeLevels();
    const editor = await db.companyMember(tree.top, EDITOR);
    const stranger = await db.addUser();

    expect(await refusal(preview(editor, tree.top, tree.memberId))).toEqual({
      statusCode: 403,
      code: "FORBIDDEN",
    });
    expect(await refusal(run(stranger, tree.top, tree.memberId))).toEqual({
      statusCode: 403,
      code: "FORBIDDEN",
    });
  });

  test("a user with no membership of their own on the company is not found", async () => {
    const top = await db.addCompany();
    const child = await db.addCompany(top, true);
    const inheritedOnly = await db.companyMember(top, EDITOR);
    const admin = await db.addUser(ADMIN);

    expect(await refusal(preview(admin, child, inheritedOnly))).toEqual({
      statusCode: 404,
      code: "NOT_FOUND",
    });
    expect(await refusal(preview(admin, 2_000_000_000, inheritedOnly))).toEqual({
      statusCode: 404,
      code: "NOT_FOUND",
    });
  });

  test("a malformed id is a validation error", async () => {
    const admin = await db.addUser(ADMIN);
    caller.id = admin;
    const { default: handler } = (await routes.preview()) as { default: Handler };

    expect(await refusal(handler(eventFor("preview", "abc", 1)))).toEqual({
      statusCode: 400,
      code: "VALIDATION_ERROR",
    });
  });
});

describe("the plan", () => {
  async function chain(depth: number) {
    const companies = [await db.addCompany()];
    for (let level = 1; level < depth; level++) {
      companies.push(await db.addCompany(companies.at(-1)!, true));
    }
    for (const company of companies) await db.addBoundaryTo(company, true);
    const member = await db.companyMember(companies[0], EDITOR);
    const owner = await db.companyMember(companies[0], OWNER);
    return { top: companies[0], member, owner };
  }

  test("takes the same number of queries for a deep tree as for a shallow one", async () => {
    const shallow = await chain(2);
    const deep = await chain(7);
    const queriesFor = ({ top, member, owner }: Awaited<ReturnType<typeof chain>>) =>
      db.countQueries(() => planPropagation({ userId: owner, isAdmin: false }, top, member));

    const shallowQueries = await queriesFor(shallow);
    const deepQueries = await queriesFor(deep);

    expect(deepQueries).toBe(shallowQueries);
    expect(deepQueries).toBeLessThanOrEqual(12);
  });
});
