import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  ADMIN,
  CO_OWNER,
  EDITOR,
  OWNER,
  openInheritanceDb,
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

let db: InheritanceDb;

beforeAll(async () => {
  db = await openInheritanceDb();
  const { userCheck } = await import("~/server/utils/permissionCheck");
  vi.stubGlobal("getCookie", () => "session-id");
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: { body: unknown }) => Promise.resolve(event.body));
  vi.stubGlobal("userCheck", userCheck);
}, 60_000);

afterAll(() => db?.close());

async function edit(as: number, body: Record<string, unknown>) {
  caller.id = as;
  const { default: handler } = await import("~/server/api/boundaries/edit.put");
  const event = {
    body,
    path: "/api/boundaries/edit",
    node: { req: { method: "PUT", headers: {}, socket: { remoteAddress: "127.0.0.1" } } },
  };
  return handler(event as never);
}

const optionOf = async (id: number) => (await db.Boundary.findByPk(id))!.inheritRoles;

const entriesFor = async (id: number) =>
  (
    await db.AuditLog.findAll({
      where: { action: "boundary.inheritance.change", targetId: String(id) },
      order: [["id", "ASC"]],
    })
  ).map((entry: any) => ({
    actorUserId: entry.actorUserId,
    detail: entry.detail,
    targetLabel: entry.targetLabel,
  }));

describe("turning the option on and off", () => {
  test("the Owner turns it on and the change is audited", async () => {
    const { boundary, owner } = await db.companyWithBoundary(false);
    const name = (await db.Boundary.findByPk(boundary))!.name;

    await edit(owner, { id: boundary, inheritRoles: true });

    expect(await optionOf(boundary)).toBe(true);
    expect(await entriesFor(boundary)).toEqual([
      {
        actorUserId: owner,
        detail: { from: { inheritRoles: false }, to: { inheritRoles: true } },
        targetLabel: name,
      },
    ]);
  });

  test("a request that repeats the current value writes no entry", async () => {
    const { boundary, owner } = await db.companyWithBoundary(true);

    await edit(owner, { id: boundary, inheritRoles: true });

    expect(await entriesFor(boundary)).toEqual([]);
  });

  test("two requests that turn it on at once write one entry", async () => {
    const { boundary, owner } = await db.companyWithBoundary(false);

    await Promise.all([
      edit(owner, { id: boundary, inheritRoles: true }),
      edit(owner, { id: boundary, inheritRoles: true, caveats: "second request" }),
    ]);

    expect(await optionOf(boundary)).toBe(true);
    expect((await db.Boundary.findByPk(boundary))!.caveats).toBe("second request");
    expect(await entriesFor(boundary)).toHaveLength(1);
  });

  test("a stale request leaves the option as a later request stored it", async () => {
    const { boundary, owner } = await db.companyWithBoundary(false);
    const onPostgres = db.sequelize.getDialect() === "postgres";
    const transaction = db.sequelize.transaction.bind(db.sequelize);
    const update = db.Boundary.update.bind(db.Boundary);
    vi.spyOn(db.sequelize, "transaction").mockImplementationOnce((async (work: any) => {
      await edit(owner, { id: boundary, inheritRoles: true });
      vi.spyOn(db.Boundary, "update").mockImplementationOnce((async (values: any, options: any) => {
        const result = await update(values, options);
        if (onPostgres) await edit(owner, { id: boundary, inheritRoles: false });
        // SQLite holds the write lock for this transaction, so the later change has to join it.
        else await update({ inheritRoles: false }, { ...options, where: { id: boundary } });
        return result;
      }) as never);
      return transaction(work);
    }) as never);

    const saved = await edit(owner, { id: boundary, inheritRoles: true, caveats: "stale request" });

    expect(await optionOf(boundary)).toBe(false);
    expect(saved.inheritRoles).toBe(false);
    expect((await db.Boundary.findByPk(boundary))!.caveats).toBe("stale request");
    const entries = await entriesFor(boundary);
    expect(entries.map((entry: any) => entry.detail.to.inheritRoles)).toEqual(
      onPostgres ? [true, false] : [true],
    );
  });

  test("an edit that leaves the option out writes no entry", async () => {
    const { boundary, owner } = await db.companyWithBoundary(false);

    await edit(owner, { id: boundary, caveats: "renamed caveats" });

    expect(await optionOf(boundary)).toBe(false);
    expect(await entriesFor(boundary)).toEqual([]);
  });

  test("a Co-owner who is a member turns it on", async () => {
    const { boundary } = await db.companyWithBoundary(false);
    const coOwner = await db.addUser();
    await db.joinBoundary(boundary, coOwner, CO_OWNER);

    await edit(coOwner, { id: boundary, inheritRoles: true });

    expect(await optionOf(boundary)).toBe(true);
  });

  test("an inherited Co-owner turns it off and is named in the entry", async () => {
    const { company, boundary } = await db.companyWithBoundary(true);
    const companyOwner = await db.companyMember(company, OWNER);

    await edit(companyOwner, { id: boundary, inheritRoles: false });

    expect(await optionOf(boundary)).toBe(false);
    expect((await entriesFor(boundary)).map((entry) => entry.actorUserId)).toEqual([companyOwner]);
  });

  test("an Admin who is not a member turns it on", async () => {
    const { boundary } = await db.companyWithBoundary(false);
    const admin = await db.addUser(ADMIN);

    await edit(admin, { id: boundary, inheritRoles: true });

    expect(await optionOf(boundary)).toBe(true);
  });

  test.each([
    ["an Editor who is a member", false],
    ["an inherited Editor", true],
  ])("%s is refused and nothing changes", async (_, inheriting) => {
    const { company, boundary } = await db.companyWithBoundary(inheriting);
    const editor = await db.companyMember(company, EDITOR);
    if (!inheriting) await db.joinBoundary(boundary, editor, EDITOR);

    await expect(edit(editor, { id: boundary, inheritRoles: !inheriting })).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(await optionOf(boundary)).toBe(inheriting);
    expect(await entriesFor(boundary)).toEqual([]);
  });

  test("a company member with the option off is refused", async () => {
    const { company, boundary } = await db.companyWithBoundary(false);
    const companyOwner = await db.companyMember(company, OWNER);

    await expect(edit(companyOwner, { id: boundary, inheritRoles: true })).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(await optionOf(boundary)).toBe(false);
  });

  test("a value that is not a boolean is refused before any lookup", async () => {
    const { boundary, owner } = await db.companyWithBoundary(false);

    await expect(edit(owner, { id: boundary, inheritRoles: "true" })).rejects.toMatchObject({
      statusCode: 400,
    });
  });
});
