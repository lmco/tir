import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { requestsCompanyChange } from "~/server/utils/companyMove";

const { boundaryFindByPk, tierFindByPk, userCheck, caller } = vi.hoisted(() => ({
  boundaryFindByPk: vi.fn(),
  tierFindByPk: vi.fn(),
  userCheck: vi.fn(),
  caller: { value: {} as Record<string, unknown> },
}));
vi.mock("~/db/models", () => ({
  Boundary: { findByPk: boundaryFindByPk },
  Tier: { findByPk: tierFindByPk },
  Boundary_User: {},
  Tier_User: {},
  User: {},
  UserRole: {},
}));
vi.mock("~/server/utils/controls", () => ({ createControlRecordsForPolicyDocument: vi.fn() }));
vi.mock("~/server/audit/audit", () => ({ audit: vi.fn() }));

const OWNER = { BoundaryRoleId: 1, TierRoleId: 1, UserRoleId: 2, user: { email: "a@tir.local" } };
const ADMIN = { UserRoleId: 1, user: { email: "admin@tir.local" } };

beforeEach(() => {
  caller.value = OWNER;
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: { body: unknown }) => Promise.resolve(event.body));
  userCheck.mockImplementation(() => Promise.resolve(caller.value));
  vi.stubGlobal("userCheck", userCheck);
  vi.stubGlobal("isRmfVersion", () => Promise.resolve(true));
  vi.stubGlobal("logger", { info: vi.fn(), error: vi.fn() });
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function storedRow<T extends Record<string, unknown>>(values: T) {
  const row = {
    ...values,
    dataValues: { ...values } as Record<string, unknown>,
    setDataValue: vi.fn((key: string, value: unknown) => {
      row.dataValues[key] = value;
    }),
    save: vi.fn(() => Promise.resolve()),
  };
  return row;
}

const editBoundary = async (body: Record<string, unknown>) => {
  const { default: handler } = await import("~/server/api/boundaries/edit.put");
  return handler({ body } as never);
};

const editCompany = async (body: Record<string, unknown>) => {
  const { default: handler } = await import("~/server/api/tiers/edit.put");
  return handler({ body } as never);
};

describe("a company change in an edit request", () => {
  test.each([
    [undefined, 7, false],
    [7, 7, false],
    [null, null, false],
    [8, 7, true],
    [null, 7, true],
    [7, null, true],
  ])("requested %j on a current %j is a change: %s", (requested, current, change) => {
    expect(requestsCompanyChange(requested, current)).toBe(change);
  });
});

describe("the boundary edit", () => {
  test.each([
    ["an Owner", OWNER],
    ["an Admin", ADMIN],
  ])("refuses %s moving a boundary to another company", async (_, role) => {
    caller.value = role;
    const boundary = storedRow({ id: 3, name: "B", TierId: 7, PolicyDocumentId: 1 });
    boundaryFindByPk.mockResolvedValue(boundary);

    await expect(editBoundary({ id: 3, TierId: 9 })).rejects.toMatchObject({
      statusCode: 422,
      statusMessage: "A boundary cannot be moved to another company.",
    });
    expect(boundary.save).not.toHaveBeenCalled();
    expect(boundary.dataValues.TierId).toBe(7);
  });

  test("saves an edit that names the boundary's own company", async () => {
    const boundary = storedRow({ id: 3, name: "B", TierId: 7, PolicyDocumentId: 1 });
    boundaryFindByPk.mockResolvedValue(boundary);

    await editBoundary({ id: 3, name: "B renamed", TierId: 7, PolicyDocumentId: 1 });

    expect(boundary.save).toHaveBeenCalledOnce();
    expect(boundary.dataValues).toMatchObject({ name: "B renamed", TierId: 7 });
    expect(boundary.setDataValue).not.toHaveBeenCalledWith("TierId", expect.anything());
  });

  test("answers an Editor's move with 401, not with the move refusal", async () => {
    caller.value = { BoundaryRoleId: 3, UserRoleId: 2, user: { email: "e@tir.local" } };
    boundaryFindByPk.mockResolvedValue(storedRow({ id: 3, name: "B", TierId: 7 }));

    await expect(editBoundary({ id: 3, TierId: 9 })).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe("the company edit", () => {
  test.each([
    ["under another company", { parentId: 9 }, null],
    ["under itself", { parentId: 4 }, null],
    ["under its own child", { parentId: 5 }, null],
    ["to the top level", { parentId: null }, 2],
    ["by an Admin", { parentId: 9 }, 2, ADMIN],
  ])("refuses a move %s", async (_, request, parentId, role = OWNER) => {
    caller.value = role;
    const company = storedRow({ id: 4, name: "X", parentId });
    tierFindByPk.mockResolvedValue(company);

    await expect(editCompany({ id: 4, ...request })).rejects.toMatchObject({
      statusCode: 422,
      statusMessage: "A company cannot be moved under another company.",
    });
    expect(company.save).not.toHaveBeenCalled();
    expect(company.parentId).toBe(parentId);
  });

  test("renames a company and writes nothing else from the request", async () => {
    const company = storedRow({ id: 4, name: "X", parentId: 2, creationDate: "2026-01-01" });
    tierFindByPk.mockResolvedValue(company);

    const result = await editCompany({ id: 4, name: "X renamed", parentId: 2 });

    expect(result).toEqual({ error: false });
    expect(company.save).toHaveBeenCalledOnce();
    expect(company).toMatchObject({ name: "X renamed", parentId: 2, creationDate: "2026-01-01" });
    expect(company.setDataValue).not.toHaveBeenCalled();
  });

  test("saves the body the company edit dialog sends", async () => {
    const company = storedRow({ id: 4, name: "X", parentId: null });
    tierFindByPk.mockResolvedValue(company);

    await expect(editCompany({ id: 4, name: "X renamed" })).resolves.toEqual({ error: false });
    expect(company.name).toBe("X renamed");
  });
});

const invalidBody = (path: string) => ({
  statusCode: 400,
  data: { code: "VALIDATION_ERROR", issues: [expect.objectContaining({ path })] },
});

describe("an invalid boundary edit request", () => {
  test.each([
    ["no id", { name: "B" }, "body.id"],
    ["an id as a string", { id: "3" }, "body.id"],
    ["a fractional id", { id: 3.5 }, "body.id"],
    ["an id past the integer column", { id: 2147483648 }, "body.id"],
    ["a name that is a number", { id: 3, name: 5 }, "body.name"],
    ["an empty name", { id: 3, name: "" }, "body.name"],
    ["a company id as a string", { id: 3, TierId: "7" }, "body.TierId"],
    ["no company", { id: 3, TierId: null }, "body.TierId"],
    ["a policy document id as a string", { id: 3, PolicyDocumentId: "1" }, "body.PolicyDocumentId"],
    ["caveats that are a number", { id: 3, caveats: 1 }, "body.caveats"],
    ["an unknown key", { id: 3, lastUpdate: "1999-01-01" }, "body"],
  ])("is refused with 400 for %s, before any lookup", async (_, body, path) => {
    await expect(editBoundary(body)).rejects.toMatchObject(invalidBody(path));
    expect(userCheck).not.toHaveBeenCalled();
    expect(boundaryFindByPk).not.toHaveBeenCalled();
  });

  test("is refused with 400 when there is no body", async () => {
    await expect(editBoundary(undefined as never)).rejects.toMatchObject(invalidBody("body"));
  });

  test("saves the body the boundary edit dialog sends, with no caveats", async () => {
    const boundary = storedRow({ id: 3, name: "B", TierId: 7, PolicyDocumentId: 1, caveats: "c" });
    boundaryFindByPk.mockResolvedValue(boundary);

    await editBoundary({
      id: 3,
      name: "B",
      TierId: 7,
      StigLibraryId: 2,
      ClassificationId: 1,
      caveats: null,
      PolicyDocumentId: 1,
    });

    expect(boundary.save).toHaveBeenCalledOnce();
    expect(boundary.dataValues).toMatchObject({
      StigLibraryId: 2,
      ClassificationId: 1,
      caveats: null,
    });
  });
});

describe("an invalid company edit request", () => {
  test.each([
    ["no id", { name: "X" }, "body.id"],
    ["an id as a string", { id: "4" }, "body.id"],
    ["a fractional id", { id: 4.5 }, "body.id"],
    ["a name that is a number", { id: 4, name: 5 }, "body.name"],
    ["an empty name", { id: 4, name: "" }, "body.name"],
    ["a parent id as a string", { id: 4, parentId: "2" }, "body.parentId"],
    ["an unknown key", { id: 4, creationDate: "1999-01-01" }, "body"],
  ])("is refused with 400 for %s, before any lookup", async (_, body, path) => {
    await expect(editCompany(body)).rejects.toMatchObject(invalidBody(path));
    expect(userCheck).not.toHaveBeenCalled();
    expect(tierFindByPk).not.toHaveBeenCalled();
  });
});
