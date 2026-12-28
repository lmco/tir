import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { pluginFindOne, userCheck } = vi.hoisted(() => ({
  pluginFindOne: vi.fn(),
  userCheck: vi.fn(),
}));
vi.mock("~/db/models", () => ({
  Boundary: {},
  EvaluationItem: {},
  Milestone: {},
  NessusPlugin_Boundary: {},
  System: {},
}));
vi.mock("~/db/models/cve", () => ({ Cve: {} }));
vi.mock("~/db/models/nessusOverride", () => ({ NessusOverride: {} }));
vi.mock("~/db/models/nessusPlugin", () => ({ NessusPlugin: { findOne: pluginFindOne } }));
vi.mock("~/db/models/nessusReport", () => ({ NessusReport: {} }));
vi.mock("~/db/models/nessusReportItem", () => ({ NessusReportItem: {} }));

beforeEach(() => {
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("getQuery", (event: { query: unknown }) => event.query);
  vi.stubGlobal("userCheck", userCheck);
  vi.stubGlobal("sequelize", { getDialect: () => "sqlite" });
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const getVuln = async () => {
  const { default: handler } = await import("~/server/api/vuln/vuln.get");
  return handler({ query: { BoundaryId: "2", VulnId: "7" } } as never);
};

test("answers 403 without reading the vulnerability when the caller has no role on the boundary", async () => {
  userCheck.mockResolvedValue({ BoundaryRoleId: null, user: { id: 42 } });

  await expect(getVuln()).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: "Insufficient Permissions.",
  });
  expect(userCheck).toHaveBeenCalledWith(expect.anything(), undefined, 2, undefined);
  expect(pluginFindOne).not.toHaveBeenCalled();
});

test("passes the 401 through without reading the vulnerability when there is no session", async () => {
  userCheck.mockRejectedValue(Object.assign(new Error("Unauthorized"), { statusCode: 401 }));

  await expect(getVuln()).rejects.toMatchObject({ statusCode: 401 });
  expect(pluginFindOne).not.toHaveBeenCalled();
});

test("answers 404 when the vulnerability is not in the boundary", async () => {
  userCheck.mockResolvedValue({ BoundaryRoleId: 4, user: { id: 42 } });
  pluginFindOne.mockResolvedValue(null);

  await expect(getVuln()).rejects.toMatchObject({
    statusCode: 404,
    statusMessage: "Vulnerability not found.",
  });
  expect(pluginFindOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 7 } }));
});

test("returns the vulnerability to a member of the boundary", async () => {
  userCheck.mockResolvedValue({ BoundaryRoleId: 4, user: { id: 42 } });
  pluginFindOne.mockResolvedValue({ id: 7 });

  await expect(getVuln()).resolves.toEqual({ id: 7 });
  expect(pluginFindOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 7 } }));
});
