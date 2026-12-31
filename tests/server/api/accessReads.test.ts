import { afterEach, beforeEach, expect, test, vi } from "vitest";

const {
  userCheck,
  assessmentFindOne,
  assessmentItemFindAll,
  stigFindAll,
  overrideFindAll,
  systemFindOne,
  boundaryFindOne,
} = vi.hoisted(() => ({
  userCheck: vi.fn(),
  assessmentFindOne: vi.fn(),
  assessmentItemFindAll: vi.fn(),
  stigFindAll: vi.fn(),
  overrideFindAll: vi.fn(),
  systemFindOne: vi.fn(),
  boundaryFindOne: vi.fn(),
}));

vi.mock("~/db/models", () => ({
  Assessment: { findOne: assessmentFindOne },
  AssessmentItem: { findAll: assessmentItemFindAll },
  Stig: { findAll: stigFindAll },
  System: { findOne: systemFindOne },
  Boundary: { findOne: boundaryFindOne },
  Override: { findAll: overrideFindAll },
  StigLibrary: {},
  SystemWithStigs: {},
}));

beforeEach(() => {
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("readBody", (event: { body: unknown }) => Promise.resolve(event.body));
  vi.stubGlobal("getQuery", (event: { query: unknown }) => event.query);
  vi.stubGlobal("userCheck", userCheck);
  vi.stubGlobal("sequelize", { fn: vi.fn(), col: vi.fn() });
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("evaluation count refuses a signed-in caller with no boundary role", async () => {
  userCheck.mockResolvedValue({ BoundaryRoleId: null, user: { id: 42 } });
  const { default: handler } = await import("~/server/api/evaluation/count.post");

  await expect(handler({ body: { SystemId: 7, StigId: 3 } } as never)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: "Insufficient Permissions.",
  });
  expect(userCheck).toHaveBeenCalledWith(expect.anything(), 7, undefined, undefined);
  expect(assessmentFindOne).not.toHaveBeenCalled();
});

test("evaluation list refuses a signed-in caller with no boundary role", async () => {
  userCheck.mockResolvedValue({ BoundaryRoleId: null, user: { id: 42 } });
  const { default: handler } = await import("~/server/api/evaluation/list.post");

  await expect(handler({ body: { BoundaryId: 2 } } as never)).rejects.toMatchObject({
    statusCode: 403,
  });
  expect(stigFindAll).not.toHaveBeenCalled();
});

test("system STIG list refuses a signed-in caller with no boundary role", async () => {
  userCheck.mockResolvedValue({ BoundaryRoleId: null, user: { id: 42 } });
  const { default: handler } = await import("~/server/api/systems/stig/list.post");

  await expect(handler({ body: { SystemId: 7 } } as never)).rejects.toMatchObject({
    statusCode: 403,
  });
  expect(systemFindOne).not.toHaveBeenCalled();
});

test("override list refuses a signed-in caller with no boundary role", async () => {
  userCheck.mockResolvedValue({ BoundaryRoleId: null, user: { id: 42 } });
  const { default: handler } = await import("~/server/api/override/list.get");

  await expect(handler({ query: { params1: "7", params2: "3" } } as never)).rejects.toMatchObject({
    statusCode: 403,
  });
  expect(overrideFindAll).not.toHaveBeenCalled();
});

test("evaluation list returns STIGs to a boundary member", async () => {
  userCheck.mockResolvedValue({ BoundaryRoleId: 3, user: { id: 42 } });
  stigFindAll.mockResolvedValue([{ id: 1, title: "RHEL" }]);
  const { default: handler } = await import("~/server/api/evaluation/list.post");

  await expect(handler({ body: { BoundaryId: 2 } } as never)).resolves.toEqual([
    { id: 1, title: "RHEL" },
  ]);
});
