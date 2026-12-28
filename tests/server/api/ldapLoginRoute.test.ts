import { beforeEach, expect, test, vi } from "vitest";

const provider = vi.hoisted(() => ({ authenticate: vi.fn() }));
const generalLog = vi.hoisted(() => {
  const logger = { debug: vi.fn(), error: vi.fn() };
  Object.assign(globalThis, {
    logger,
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    getQuery: () => ({ provider: "ldap-1" }),
  });
  return logger;
});

vi.mock("~/server/auth/authServiceManager", () => ({
  getAuthServiceManager: () => ({ getProvider: () => provider, authenticate: provider.authenticate }),
}));

const ldapLogin = (await import("../../../server/api/auth/login/ldap.post")).default as any;
const attempt = () => ldapLogin({ body: { credentials: { username: "fry", password: "wrong" } } });

beforeEach(() => {
  generalLog.error.mockClear();
});

test("a login the provider refused is answered without a general log line", async () => {
  provider.authenticate.mockResolvedValue(null);

  expect(await attempt()).toEqual({ success: false, message: "Invalid LDAP credentials" });

  expect(generalLog.error).not.toHaveBeenCalled();
});

test("an error the provider throws still reaches the general log", async () => {
  provider.authenticate.mockRejectedValue(new Error("LDAP configuration is incomplete."));

  expect(await attempt()).toMatchObject({ success: false });

  expect(generalLog.error).toHaveBeenCalledTimes(1);
});

test("LDAP keeps the session identifier out of the response body", async () => {
  provider.authenticate.mockResolvedValue({ sessionId: "private", user: { id: 7 }, connect: null });
  expect(await attempt()).toEqual({
    success: true,
    message: "Authenticated via LDAP",
    userId: 7,
    connect: null,
  });
});

test("local login keeps the session identifier out of the response body", async () => {
  const localLogin = (await import("../../../server/api/auth/login/local.post")).default as any;
  provider.authenticate.mockResolvedValue({ sessionId: "private", userId: 7, connect: null });
  expect(await localLogin({ body: {} })).toEqual({ success: true, data: { userId: 7, connect: null } });
});
