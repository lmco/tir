import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const { userCheck, boundaryFindByPk, boundaryCount, tierFindByPk, tierFindAll, destroy } =
  vi.hoisted(() => ({
    userCheck: vi.fn(),
    boundaryFindByPk: vi.fn(),
    boundaryCount: vi.fn(),
    tierFindByPk: vi.fn(),
    tierFindAll: vi.fn(),
    destroy: vi.fn(),
  }));
vi.mock("~/db/models", () => ({
  Boundary: { findByPk: boundaryFindByPk, count: boundaryCount },
  Tier: { findByPk: tierFindByPk, findAll: tierFindAll },
}));

const ADMIN = 1;
const USER = 2;
const memberRoles = { Owner: 1, "Co-owner": 2, Editor: 3, Reviewer: 4 };

beforeEach(() => {
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: { body: unknown }) => Promise.resolve(event.body));
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
  vi.stubGlobal("logger", { info: vi.fn(), error: vi.fn() });
  vi.stubGlobal("userCheck", userCheck);
  boundaryFindByPk.mockResolvedValue({ id: 5, name: "Enclave", destroy });
  tierFindByPk.mockResolvedValue({ id: 5, name: "Company", destroy });
  tierFindAll.mockResolvedValue([]);
  boundaryCount.mockResolvedValue(0);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const endpoints = [
  {
    name: "boundary delete",
    load: () => import("~/server/api/boundaries/delete.post"),
    asMember: (roleId: number | null) => ({ UserRoleId: USER, BoundaryRoleId: roleId }),
  },
  {
    name: "company remove",
    load: () => import("~/server/api/tiers/remove.post"),
    asMember: (roleId: number | null) => ({ UserRoleId: USER, TierRoleId: roleId }),
  },
];

describe.each(endpoints)("$name", ({ load, asMember }) => {
  const request = async (checkResult: Record<string, unknown>) => {
    userCheck.mockResolvedValue({ user: { email: "someone@tir.local" }, ...checkResult });
    const { default: handler } = await load();
    return handler({ body: { id: 5 } } as never);
  };

  test.each(["Co-owner", "Editor", "Reviewer"] as const)(
    "a %s is refused and nothing is deleted",
    async (role) => {
      await expect(request(asMember(memberRoles[role]))).rejects.toMatchObject({
        statusCode: 403,
      });
      expect(destroy).not.toHaveBeenCalled();
    },
  );

  test("a User who is not a member is refused and nothing is deleted", async () => {
    await expect(request(asMember(null))).rejects.toMatchObject({ statusCode: 403 });
    expect(destroy).not.toHaveBeenCalled();
  });

  test("the Owner deletes", async () => {
    await expect(request(asMember(memberRoles.Owner))).resolves.toEqual({ success: 1 });
    expect(destroy).toHaveBeenCalledOnce();
  });

  test("an Admin who is not a member deletes", async () => {
    await expect(request({ UserRoleId: ADMIN })).resolves.toEqual({ success: 1 });
    expect(destroy).toHaveBeenCalledOnce();
  });

  test("an Admin deleting a record that does not exist gets 404", async () => {
    boundaryFindByPk.mockResolvedValue(null);
    tierFindByPk.mockResolvedValue(null);

    await expect(request({ UserRoleId: ADMIN })).rejects.toMatchObject({ statusCode: 404 });
  });

  test.each([
    ["no body", undefined],
    ["a missing id", {}],
    ["a non-integer id", { id: 5.5 }],
    ["an id that is not positive", { id: 0 }],
    ["an id past the Postgres integer range", { id: 2147483648 }],
    ["an id sent as a string", { id: "5" }],
    ["an extra field", { id: 5, cascade: true }],
  ])("%s is refused with 400 before any lookup", async (_case, body) => {
    const { default: handler } = await load();

    await expect(handler({ body, context: {} } as never)).rejects.toMatchObject({
      statusCode: 400,
      data: { code: "VALIDATION_ERROR" },
    });
    expect(userCheck).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
  });
});

describe("company remove refusals", () => {
  const removeAs = async (checkResult: Record<string, unknown>) => {
    userCheck.mockResolvedValue({ user: { email: "someone@tir.local" }, ...checkResult });
    const { default: handler } = await import("~/server/api/tiers/remove.post");
    return handler({ body: { id: 5 } } as never);
  };
  const callers = [
    ["the Owner", { UserRoleId: USER, TierRoleId: memberRoles.Owner }],
    ["an Admin", { UserRoleId: ADMIN }],
  ] as const;

  test.each(callers)(
    "%s is refused with 409 while the company has a boundary and nothing is deleted",
    async (_caller, checkResult) => {
      boundaryCount.mockResolvedValue(1);

      await expect(removeAs(checkResult)).rejects.toMatchObject({
        statusCode: 409,
        statusMessage: "Please remove any Boundaries within the Company you are trying to delete.",
      });
      expect(boundaryCount).toHaveBeenCalledWith({ where: { TierId: 5 } });
      expect(destroy).not.toHaveBeenCalled();
    },
  );

  test.each(callers)(
    "%s deletes once the company has no boundary",
    async (_caller, checkResult) => {
      boundaryCount.mockResolvedValue(0);

      await expect(removeAs(checkResult)).resolves.toEqual({ success: 1 });
      expect(destroy).toHaveBeenCalledOnce();
    },
  );

  test("a company with a sub-company is refused with 409 and nothing is deleted", async () => {
    tierFindAll.mockResolvedValue([{ id: 6 }]);

    await expect(removeAs({ UserRoleId: ADMIN })).rejects.toMatchObject({ statusCode: 409 });
    expect(destroy).not.toHaveBeenCalled();
  });
});
