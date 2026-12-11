import { beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidCredentialsError } from "ldapts";
import { LDAPAuthProvider, NO_DIRECTORY_KEY_REFUSAL } from "../../../server/auth/ldapAuthProvider";
import { OAuthAuthProvider } from "../../../server/auth/oauthAuthProvider";
import { OIDCAuthProvider } from "../../../server/auth/oidcAuthProvider";
import { audit } from "../../../server/audit/audit";

const directory = vi.hoisted(() => ({
  entries: [] as Record<string, unknown>[],
  connect: vi.fn(),
  bind: vi.fn(),
  search: vi.fn(),
}));
const generalLog = vi.hoisted(() => {
  const logger = { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warning: vi.fn() };
  Object.assign(globalThis, { logger, getQuery: () => ({}) });
  return logger;
});

vi.mock("ldapts", () => ({
  InvalidCredentialsError: class extends Error {},
  Client: class {
    constructor() {
      directory.connect();
    }

    bind = directory.bind;
    search = directory.search;
    unbind = () => Promise.resolve();
    startTLS = () => Promise.resolve();
  },
}));
vi.mock("~/server/audit/audit", () => ({
  audit: vi.fn(() => Promise.resolve()),
  auditSessionStart: vi.fn(),
  SYSTEM: Symbol("system"),
}));
vi.mock("../../../server/utils/logger", () => ({ logger: generalLog }));
vi.mock("../../../db/models", () => ({ User: {}, Session: {}, UserRole: {} }));
vi.mock("../../../db/models/identity", () => ({ utcNow: () => new Date().toISOString() }));
vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: vi.fn(),
}));

const event = { node: { req: { headers: {} } }, context: {} } as any;
const FRY = {
  dn: "cn=fry,ou=people",
  entryUUID: Buffer.from("8a4c4b2e-6f1d-103f-9b2c-7d5e1c0a9f31"),
  objectGUID: Buffer.from("e004253f894fd3119a0c0305e82c3301", "hex"),
  givenName: "Philip",
  sn: "Fry",
  mail: "fry@planetexpress.com",
  memberOf: ["cn=ship_crew"],
};

function ldap(overrides: Record<string, unknown> = {}) {
  return new LDAPAuthProvider({
    id: "ldap-1",
    label: "Directory",
    template: "openldap",
    url: "ldap://ldap.example.com",
    bindDn: "cn=admin",
    password: "bind-password",
    baseDn: "ou=people",
    groupMappings: "",
    ...overrides,
  } as any);
}

const refusals = () =>
  vi.mocked(audit).mock.calls.map(([, entry]: any[]) => ({
    event: `${entry.action} ${entry.outcome}`,
    name: entry.target.label,
    ...entry.detail,
  }));
const signIn = (provider: LDAPAuthProvider, password = "fry") =>
  provider.authenticate(event, { username: "fry", password });

beforeEach(() => {
  vi.mocked(audit).mockClear();
  Object.values(generalLog).forEach((line) => line.mockClear());
  directory.connect.mockReset();
  directory.bind.mockReset().mockResolvedValue(undefined);
  directory.search
    .mockReset()
    .mockImplementation(() => Promise.resolve({ searchEntries: directory.entries }));
  directory.entries = [FRY];
});

describe.each(["openldap", "msad"])("an LDAP login on the %s template", (template) => {
  test("with a name the directory does not hold is refused as an audit event", async () => {
    directory.entries = [];

    expect(await signIn(ldap({ template }))).toBeNull();

    expect(refusals()).toEqual([
      {
        event: "auth.login denied",
        name: "fry",
        authMethod: "ldap",
        reason: "directory entry not found or not unique",
      },
    ]);
    expect(generalLog.info).not.toHaveBeenCalled();
  });

  test("with a wrong password is refused as an audit event and not in the general log", async () => {
    directory.bind
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new InvalidCredentialsError("Invalid credentials"));

    expect(await signIn(ldap({ template }), "wrong")).toBeNull();

    expect(refusals()).toMatchObject([
      { event: "auth.login denied", name: "fry", reason: "invalid credentials" },
    ]);
    expect(generalLog.info).not.toHaveBeenCalled();
    expect(generalLog.error).not.toHaveBeenCalled();
  });

  test("when the user bind fails for another reason is refused, and the cause stays in the general log", async () => {
    directory.bind
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("socket hang up"));

    expect(await signIn(ldap({ template }))).toBeNull();

    expect(refusals()).toMatchObject([{ reason: "user bind failed" }]);
    expect(generalLog.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("socket hang up") }),
    );
  });

  test("outside the mapped groups is refused as an audit event", async () => {
    const provider = ldap({ template, groupMappings: "cn=admin_staff:1" });

    await expect(signIn(provider)).rejects.toThrow("permitted groups");

    expect(refusals()).toMatchObject([
      { event: "auth.login denied", reason: "not in a permitted group" },
    ]);
  });

  test("when the directory cannot be searched is refused, and the cause stays in the general log", async () => {
    directory.bind.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));

    expect(await signIn(ldap({ template }))).toBeNull();

    expect(refusals()).toMatchObject([{ reason: "directory lookup failed" }]);
    expect(generalLog.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("connect ECONNREFUSED") }),
    );
  });

  test("with a URL the client rejects is refused, and the cause stays in the general log", async () => {
    directory.connect.mockImplementationOnce(() => {
      throw new Error("ftp://ldap.example.com is an invalid LDAP URL (protocol)");
    });

    expect(await signIn(ldap({ template, url: "ftp://ldap.example.com" }))).toBeNull();

    expect(refusals()).toEqual([
      {
        event: "auth.login denied",
        name: "fry",
        authMethod: "ldap",
        reason: "directory lookup failed",
      },
    ]);
    expect(generalLog.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("invalid LDAP URL") }),
    );
  });

  test("with an incomplete provider is refused as an audit event", async () => {
    await expect(signIn(ldap({ template, baseDn: "" }))).rejects.toThrow("incomplete");

    expect(refusals()).toMatchObject([{ reason: "provider configuration incomplete" }]);
  });

  test.each([
    ["no identifier", {}],
    [
      "two identifier values",
      { entryUUID: ["a", "b"], objectGUID: [Buffer.alloc(16), Buffer.alloc(16, 1)] },
    ],
  ])(
    "with %s is refused before the Identity lookup, with the cause for the Admin",
    async (_case, key) => {
      directory.entries = [{ ...FRY, entryUUID: [], objectGUID: [], ...key }];
      const provider = ldap({ template });
      const finalize = vi.spyOn(provider as any, "finalizeLogin");
      const attribute = template === "msad" ? "objectGUID" : "entryUUID";

      await expect(signIn(provider)).rejects.toThrow(NO_DIRECTORY_KEY_REFUSAL);

      expect(finalize).not.toHaveBeenCalled();
      expect(refusals()).toEqual([
        {
          event: "auth.login denied",
          name: "fry",
          authMethod: "ldap",
          reason: "directory entry has no identifier",
          cause: `no single ${attribute} value on cn=fry,ou=people`,
        },
      ]);
      expect(generalLog.error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(`cn=fry,ou=people has no single ${attribute} value`),
        }),
      );
    },
  );

  test("an error from finalizeLogin reaches the caller and is not written as a refused login", async () => {
    const provider = ldap({ template });
    const databaseError = new Error("SQLITE_BUSY: database is locked");
    vi.spyOn(provider as any, "finalizeLogin").mockRejectedValue(databaseError);

    await expect(signIn(provider)).rejects.toBe(databaseError);

    expect(audit).not.toHaveBeenCalled();
    expect(generalLog.error).not.toHaveBeenCalled();
  });
});

test("a disabled Active Directory account is refused as an audit event", async () => {
  directory.entries = [{ ...FRY, userAccountControl: "514" }];

  expect(await signIn(ldap({ template: "msad" }))).toBeNull();

  expect(refusals()).toMatchObject([
    { event: "auth.login denied", reason: "directory account disabled" },
  ]);
});

test("an OIDC callback the provider rejects is refused as an audit event with the cause", async () => {
  const provider = new OIDCAuthProvider({
    id: "oidc-1",
    label: "OIDC",
    url: "https://idp.example.com",
    groupMappings: "",
  } as any);
  (provider as any).cachedMetadata = {};

  await expect(provider.handleCallback(event)).rejects.toThrow("Missing state");

  expect(refusals()).toEqual([
    {
      event: "auth.login denied",
      name: "",
      authMethod: "oidc",
      reason: "callback rejected",
      cause: "Missing state",
    },
  ]);
});

test("an OAuth callback the provider rejects is refused as an audit event with the cause", async () => {
  const provider = new OAuthAuthProvider({
    id: "oauth-1",
    label: "OAuth",
    providerType: "custom",
    groupMappings: "",
  } as any);

  await expect(provider.handleCallback(event)).rejects.toThrow("Missing state");

  expect(refusals()).toEqual([
    {
      event: "auth.login denied",
      name: "",
      authMethod: "oauth",
      reason: "callback rejected",
      cause: "Missing state in OAuth callback.",
    },
  ]);
});
