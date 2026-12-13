import { beforeAll, describe, expect, test, vi } from "vitest";
import { loginRefusalOf, ProviderNotActiveError } from "../../../server/auth/loginRefusal";
import type { AuthService } from "../../../server/auth/authServiceManager";

vi.hoisted(() => {
  const logger = {
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    alert: vi.fn(),
  };
  Object.assign(globalThis, { logger });
});

vi.mock("../../../server/auth/authProviderRegistry", () => {
  const build = (cfg: unknown) => Promise.resolve({ cfg });
  return { authProviderRegistry: { local: build, ldap: build, oidc: build, oauth: build } };
});
vi.mock("~/server/utils/config/tirConfig", () => ({
  getRawConfigValue: () => Promise.resolve(""),
}));
vi.mock("~/server/utils/config/authConfig", () => ({
  hasEnabledProvider: () => true,
}));

const provider = (id: string, enable: boolean) => ({ id, label: id, enable }) as any;

let service: AuthService;

beforeAll(async () => {
  const { AuthService } = await import("../../../server/auth/authServiceManager");
  service = await AuthService.initWith({
    local: { enable: false } as any,
    ldap: [provider("dir", false)],
    oidc: [provider("sso", true), provider("old-sso", false)],
    oauth: [provider("git:hub", false)],
    defaultLoginProvider: "local",
  });
});

const refusalFor = (key: string) => {
  try {
    service.getProvider(key);
  } catch (error) {
    return { error, refusal: loginRefusalOf(error) };
  }
  throw new Error(`${key} was found`);
};

describe("looking up a sign-in provider", () => {
  test("returns a provider that is turned on", () => {
    expect(service.getProvider("oidc:sso")).toBeDefined();
  });

  test.each(["local", "ldap:dir", "oidc:old-sso", "oauth:git:hub"])(
    "refuses %s, stored but turned off, as turned off",
    (key) => {
      const { error, refusal } = refusalFor(key);

      expect(error).toBeInstanceOf(ProviderNotActiveError);
      expect(refusal).toBe("providerDisabled");
    },
  );

  test.each(["oidc:nope", "oauth:sso", "ldap:", "saml:sso", "nope"])(
    "refuses %s, not in the stored settings, with the generic code",
    (key) => {
      const { error, refusal } = refusalFor(key);

      expect(error).not.toBeInstanceOf(ProviderNotActiveError);
      expect(error).toMatchObject({ message: `Auth provider '${key}' not found or not active` });
      expect(refusal).toBe("failed");
    },
  );
});
