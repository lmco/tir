import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { requireAdmin } from "~/server/utils/permissionCheck";

const { validateSession, userFindByPk, getConfigValue, setConfigValue } = vi.hoisted(() => ({
  validateSession: vi.fn(),
  userFindByPk: vi.fn(),
  getConfigValue: vi.fn(),
  setConfigValue: vi.fn(),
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
vi.mock("~/server/utils/config/tirConfig", () => ({ getConfigValue, setConfigValue }));

const ADMIN_ROLE = 1;
const USER_ROLE = 2;

type Request = { method: string; cookies: Record<string, string>; body?: unknown };

beforeEach(() => {
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("logger", { warning: vi.fn() });
  vi.stubGlobal("getMethod", (event: Request) => event.method);
  vi.stubGlobal("getCookie", (event: Request, name: string) => event.cookies[name]);
  vi.stubGlobal("readBody", (event: Request) => Promise.resolve(event.body));
  vi.stubGlobal("createError", (error: { statusMessage?: string; message?: string }) =>
    Object.assign(new Error(error.statusMessage ?? error.message), error),
  );
  vi.stubGlobal("requireAdmin", requireAdmin);
  getConfigValue.mockResolvedValue("");
  setConfigValue.mockResolvedValue(undefined);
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

const routes = [
  {
    name: "siteBanner",
    load: () => import("~/server/api/config/siteBanner"),
    body: { visible: true, html: "<b>Maintenance</b>", color: "#000000" },
    storedKeys: 3,
  },
  {
    name: "loginBanner",
    load: () => import("~/server/api/config/loginBanner"),
    body: { mode: "modal", html: "<p>Notice</p>", title: "Notice" },
    storedKeys: 3,
  },
  {
    name: "notification",
    load: () => import("~/server/api/config/notification"),
    body: { timeout: 5000 },
    storedKeys: 1,
  },
];

describe.each(routes)("$name", ({ load, body, storedKeys }) => {
  const request = async (method: string, cookies: Record<string, string>) => {
    const { default: handler } = await load();
    return handler({ method, cookies, body } as never);
  };

  test("GET without a session is answered", async () => {
    await expect(request("GET", {})).resolves.toBeTypeOf("object");
    expect(validateSession).not.toHaveBeenCalled();
  });

  test("PUT without a session answers 401", async () => {
    await expect(request("PUT", {})).rejects.toMatchObject({ statusCode: 401 });
    expect(setConfigValue).not.toHaveBeenCalled();
  });

  test("PUT with an expired session answers 401", async () => {
    validateSession.mockResolvedValue(null);

    await expect(request("PUT", { tirsession: "expired" })).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(setConfigValue).not.toHaveBeenCalled();
  });

  test("PUT as a User answers 403", async () => {
    await expect(request("PUT", signedInAs(USER_ROLE))).rejects.toMatchObject({
      statusCode: 403,
      statusMessage: "Administrator role required.",
    });
    expect(setConfigValue).not.toHaveBeenCalled();
  });

  test("PUT as an Admin stores the settings", async () => {
    await expect(request("PUT", signedInAs(ADMIN_ROLE))).resolves.toEqual({ success: true });
    expect(setConfigValue).toHaveBeenCalledTimes(storedKeys);
  });
});
