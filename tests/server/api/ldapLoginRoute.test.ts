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
  getAuthServiceManager: () => ({ getProvider: () => provider }),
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
