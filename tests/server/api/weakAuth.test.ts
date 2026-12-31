import { afterEach, beforeEach, expect, test, vi } from "vitest";

const { userCheck, timezoneFindAll, statusFindAll } = vi.hoisted(() => ({
  userCheck: vi.fn(),
  timezoneFindAll: vi.fn(),
  statusFindAll: vi.fn(),
}));

vi.mock("~/db/models", () => ({
  Timezone: { findAll: timezoneFindAll },
  ComplianceStatus: { findAll: statusFindAll },
  ImplementationStatus: { findAll: statusFindAll },
  CommonControlProvider: { findAll: statusFindAll },
  SecurityControlDesignation: { findAll: statusFindAll },
  TestMethod: { findAll: statusFindAll },
  FrequencyType: { findAll: statusFindAll },
  ConMonMethod: { findAll: statusFindAll },
  RiskLevel: { findAll: statusFindAll },
}));

beforeEach(() => {
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("userCheck", userCheck);
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("does not return timezones when the session check fails", async () => {
  userCheck.mockRejectedValue(Object.assign(new Error("Unauthorized"), { statusCode: 401 }));
  const { default: handler } = await import("~/server/api/users/timezones.get");

  await expect(handler({} as never)).rejects.toMatchObject({ statusCode: 401 });
  expect(timezoneFindAll).not.toHaveBeenCalled();
});

test("does not return SCTM dropdowns without a session", async () => {
  userCheck.mockRejectedValue(Object.assign(new Error("Unauthorized"), { statusCode: 401 }));
  const { default: handler } = await import("~/server/api/control/dropdown.get");

  await expect(handler({} as never)).rejects.toMatchObject({ statusCode: 401 });
  expect(statusFindAll).not.toHaveBeenCalled();
});
