import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { requireAdmin } from "~/server/utils/permissionCheck";

const { validateSession, userFindByPk, loadLogConfig, savePartialAndReload } = vi.hoisted(() => ({
  validateSession: vi.fn(),
  userFindByPk: vi.fn(),
  loadLogConfig: vi.fn(),
  savePartialAndReload: vi.fn(),
}));
vi.mock("~/db/models", () => ({ User: { findByPk: userFindByPk } }));
vi.mock("~/server/auth/sessionService", () => ({
  SessionService: class {
    validateSession = validateSession;
  },
}));
vi.mock("~/server/utils/token", () => ({
  readBearerToken: () => undefined,
  requestContext: () => ({}),
}));
vi.mock("~/server/utils/config/logConfig", () => ({ loadLogConfig }));
vi.mock("~/server/utils/logger", () => ({ Logger: { savePartialAndReload } }));

const ADMIN_ROLE = 1;
const USER_ROLE = 2;
const stored = { consoleLogLevel: "info", syslogLogEnabled: false };
const change = { syslogLogEnabled: true, syslogTarget: "collector.example" };

type Request = { method: string; cookies: Record<string, string>; body?: unknown };

beforeEach(() => {
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("logger", { warning: vi.fn() });
  vi.stubGlobal("getCookie", (event: Request, name: string) => event.cookies[name]);
  vi.stubGlobal("readBody", (event: Request) => Promise.resolve(event.body));
  vi.stubGlobal("createError", (error: { statusMessage?: string; message?: string }) =>
    Object.assign(new Error(error.statusMessage ?? error.message), error),
  );
  vi.stubGlobal("requireAdmin", requireAdmin);
  loadLogConfig.mockResolvedValue(stored);
  savePartialAndReload.mockImplementation((partial) => Promise.resolve({ ...stored, ...partial }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const signedInAs = (UserRoleId: number) => {
  validateSession.mockResolvedValue({ UserId: 7 });
  userFindByPk.mockResolvedValue({ id: 7, UserRoleId });
  return { tirsession: "session-id" };
};

const request = async (method: string, cookies: Record<string, string>) => {
  const { default: handler } = await import("~/server/api/config/logConfig");
  return handler({ method, cookies, body: change } as never);
};

const expectNothingReadOrSaved = () => {
  expect(loadLogConfig).not.toHaveBeenCalled();
  expect(savePartialAndReload).not.toHaveBeenCalled();
};

test.each(["GET", "PUT", "POST"])("%s without a session answers 401", async (method) => {
  await expect(request(method, {})).rejects.toMatchObject({ statusCode: 401 });
  expectNothingReadOrSaved();
});

test.each(["GET", "PUT"])("%s with an expired session answers 401", async (method) => {
  validateSession.mockResolvedValue(null);

  await expect(request(method, { tirsession: "expired" })).rejects.toMatchObject({
    statusCode: 401,
  });
  expectNothingReadOrSaved();
});

test.each(["GET", "PUT"])("%s as a User answers 403", async (method) => {
  await expect(request(method, signedInAs(USER_ROLE))).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: "Administrator role required.",
  });
  expectNothingReadOrSaved();
});

test("GET as an Admin returns the stored settings", async () => {
  await expect(request("GET", signedInAs(ADMIN_ROLE))).resolves.toEqual(stored);
  expect(savePartialAndReload).not.toHaveBeenCalled();
});

test("PUT as an Admin saves the change and returns the settings in effect", async () => {
  await expect(request("PUT", signedInAs(ADMIN_ROLE))).resolves.toEqual({ ...stored, ...change });
  expect(savePartialAndReload).toHaveBeenCalledWith(change);
});

test("POST as an Admin answers 405", async () => {
  await expect(request("POST", signedInAs(ADMIN_ROLE))).rejects.toMatchObject({ statusCode: 405 });
  expectNothingReadOrSaved();
});
