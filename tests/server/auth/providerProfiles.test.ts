import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  NO_EMAIL_TEST_WARNING,
  NO_VERIFIED_EMAIL_TEST_WARNING,
  UNVERIFIED_EMAIL_TEST_WARNING,
} from "../../../server/auth/authProvider";
import { LDAPAuthProvider } from "../../../server/auth/ldapAuthProvider";
import { OAuthAuthProvider } from "../../../server/auth/oauthAuthProvider";
import { OIDCAuthProvider } from "../../../server/auth/oidcAuthProvider";

const directory = vi.hoisted(() => ({
  entries: [] as Record<string, unknown>[],
  searches: [] as Record<string, unknown>[],
}));
const idToken = vi.hoisted(() => ({ claims: {} as Record<string, unknown> }));
const userInfo = vi.hoisted(() => ({ body: {} as Record<string, unknown> }));
const generalLog = vi.hoisted(() => {
  const logger = { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warning: vi.fn() };
  Object.assign(globalThis, { logger });
  return logger;
});

vi.mock("ldapts", () => ({
  InvalidCredentialsError: class extends Error {},
  Client: class {
    bind = () => Promise.resolve();

    search = (_base: string, options: Record<string, unknown>) => {
      directory.searches.push(options);
      return Promise.resolve({ searchEntries: directory.entries });
    };

    unbind = () => Promise.resolve();
    startTLS = () => Promise.resolve();
  },
}));
vi.mock("openid-client", () => ({
  authorizationCodeGrant: () => Promise.resolve({ claims: () => idToken.claims }),
}));
vi.mock("~/server/audit/audit", () => ({
  audit: vi.fn(() => Promise.resolve()),
  SYSTEM: Symbol("system"),
}));
vi.mock("../../../server/utils/logger", () => ({ logger: generalLog }));
vi.mock("../../../db/models", () => ({ User: {}, Session: {}, UserRole: {} }));
vi.mock("../../../db/models/identity", () => ({ utcNow: () => new Date().toISOString() }));
vi.mock("~/server/utils/config/authConfig", () => ({ loadAuthConfig: vi.fn() }));

const DN = "uid=fry,ou=people,dc=planetexpress";
const UUID = "8a4c4b2e-6f1d-103f-9b2c-7d5e1c0a9f31";
const GUID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
const GUID_BYTES = Buffer.from("e004253f894fd3119a0c0305e82c3301", "hex");
const event = () =>
  ({
    node: { req: { headers: {}, url: "/api/auth/callback?code=c&state=S" } },
    path: "/api/auth/callback?code=c&state=S",
    context: { auth: { state: "S", nonce: "n", codeVerifier: "v" } },
  }) as any;

function finalizedLogin(provider: object) {
  const finalize = vi.spyOn(provider as any, "finalizeLogin").mockResolvedValue({});
  return () => finalize.mock.calls[0]?.slice(1);
}

describe("an LDAP login", () => {
  const ldap = (template: string, overrides: Record<string, unknown> = {}) =>
    new LDAPAuthProvider({
      id: "ldap-1",
      uid: "uid-ldap",
      label: "Directory",
      template,
      url: "ldap://ldap.example.com",
      bindDn: "cn=admin",
      password: "bind-password",
      baseDn: "ou=people",
      groupMappings: "",
      createAccounts: true,
      ...overrides,
    } as any);

  beforeEach(() => {
    directory.searches = [];
  });

  test("passes the provider identifier, the entryUUID and every mail value", async () => {
    directory.entries = [
      {
        dn: DN,
        entryUUID: Buffer.from(UUID),
        cn: "Philip J. Fry",
        givenName: "Philip",
        sn: "Fry",
        mail: ["fry@planetexpress.com", "pjf@planetexpress.com"],
        memberOf: ["CN=Crew"],
      },
    ];
    const provider = ldap("openldap");
    const login = finalizedLogin(provider);

    await provider.authenticate(event(), { username: "fry", password: "pw" });

    expect(login()).toEqual([
      {
        kind: "ldap",
        providerUid: "uid-ldap",
        externalKey: UUID,
        email: ["fry@planetexpress.com", "pjf@planetexpress.com"],
        firstName: "Philip",
        lastName: "Fry",
        name: "Philip J. Fry",
        groups: ["cn=crew"],
        grantedRoleId: null,
      },
      { requireVerifiedEmail: false, createAccounts: true },
    ]);
  });

  test("passes the provider's create-accounts switch", async () => {
    directory.entries = [{ dn: DN, entryUUID: UUID, mail: "fry@planetexpress.com" }];
    const provider = ldap("openldap", { createAccounts: false });
    const login = finalizedLogin(provider);

    await provider.authenticate(event(), { username: "fry", password: "pw" });

    expect(login()?.[1]).toEqual({ requireVerifiedEmail: false, createAccounts: false });
  });

  test("asks for entryUUID by name as text, since a directory returns an operational attribute only then", async () => {
    directory.entries = [{ dn: DN, entryUUID: UUID, mail: "fry@planetexpress.com" }];
    const provider = ldap("openldap");
    const login = finalizedLogin(provider);

    await provider.authenticate(event(), { username: "fry", password: "pw" });

    expect(login()?.[0]).toMatchObject({ externalKey: UUID });
    expect(directory.searches[0]).toMatchObject({
      attributes: expect.arrayContaining(["entryUUID"]),
    });
    expect(directory.searches[0]!.explicitBufferAttributes).toBeUndefined();
  });

  test("on Active Directory passes every mail value and the objectGUID as a GUID string", async () => {
    directory.entries = [
      {
        dn: DN,
        objectGUID: GUID_BYTES,
        displayName: "Philip Fry",
        mail: ["fry@planetexpress.com", "pjf@planetexpress.com"],
        userPrincipalName: "fry@corp.planetexpress.com",
      },
    ];
    const provider = ldap("msad");
    const login = finalizedLogin(provider);

    await provider.authenticate(event(), { username: "fry", password: "pw" });

    expect(login()?.[0]).toMatchObject({
      externalKey: GUID,
      email: ["fry@planetexpress.com", "pjf@planetexpress.com"],
      name: "Philip Fry",
    });
    expect(directory.searches[0]).toMatchObject({
      attributes: expect.arrayContaining(["objectGUID"]),
      explicitBufferAttributes: ["objectGUID"],
    });
  });

  test("on Active Directory with no mail value passes the user principal name", async () => {
    directory.entries = [
      { dn: DN, objectGUID: GUID_BYTES, userPrincipalName: "fry@corp.planetexpress.com" },
    ];
    const provider = ldap("msad");
    const login = finalizedLogin(provider);

    await provider.authenticate(event(), { username: "fry", password: "pw" });

    expect(login()?.[0]).toMatchObject({ email: ["fry@corp.planetexpress.com"] });
  });

  test("outside the mapped groups never reaches the Identity lookup", async () => {
    directory.entries = [{ dn: DN, mail: "fry@planetexpress.com", memberOf: ["cn=crew"] }];
    const provider = ldap("openldap", { groupMappings: "cn=admins:1" });
    const login = finalizedLogin(provider);

    await expect(
      provider.authenticate(event(), { username: "fry", password: "pw" }),
    ).rejects.toThrow("permitted groups");

    expect(login()).toBeUndefined();
  });
});

describe("an OIDC login", () => {
  const oidc = (overrides: Record<string, unknown> = {}) => {
    const provider = new OIDCAuthProvider({
      id: "oidc-1",
      uid: "uid-oidc",
      label: "Keycloak",
      url: "https://idp.example.com",
      callback: "https://tir.example.com/api/auth/callback",
      groupMappings: "",
      groupClaimType: "claim",
      groupClaimPath: "groups",
      requireVerifiedEmail: true,
      createAccounts: true,
      ...overrides,
    } as any);
    (provider as any).cachedMetadata = {};
    return provider;
  };

  beforeEach(() => {
    idToken.claims = {
      sub: "sub-1",
      email: "fry@planetexpress.com",
      email_verified: true,
      given_name: "Philip",
      family_name: "Fry",
      name: "Philip J. Fry",
    };
  });

  test("passes the provider identifier, the subject and the verified flag", async () => {
    const provider = oidc();
    await provider.init();
    const login = finalizedLogin(provider);

    await provider.handleCallback(event());

    expect(login()).toEqual([
      {
        kind: "oidc",
        providerUid: "uid-oidc",
        externalKey: "sub-1",
        email: "fry@planetexpress.com",
        emailVerified: true,
        firstName: "Philip",
        lastName: "Fry",
        name: "Philip J. Fry",
        groups: [],
        grantedRoleId: null,
      },
      { requireVerifiedEmail: true, createAccounts: true },
    ]);
  });

  test("passes the provider's create-accounts switch", async () => {
    const provider = oidc({ createAccounts: false });
    await provider.init();
    const login = finalizedLogin(provider);

    await provider.handleCallback(event());

    expect(login()?.[1]).toEqual({ requireVerifiedEmail: true, createAccounts: false });
  });

  test("with no email claim still reaches the Identity lookup, which decides by the key", async () => {
    delete idToken.claims.email;
    const provider = oidc();
    await provider.init();
    const login = finalizedLogin(provider);

    await provider.handleCallback(event());

    expect(login()?.[0]).toMatchObject({ externalKey: "sub-1", email: "" });
  });

  test("in Test Login with no email claim warns that a first login cannot complete", async () => {
    delete idToken.claims.email;
    const provider = oidc();
    await provider.init();

    expect(await provider.handleTestCallback(event())).toMatchObject({
      denied: false,
      warning: NO_EMAIL_TEST_WARNING,
    });
  });

  test("in Test Login with an email claim gives no warning", async () => {
    const provider = oidc();
    await provider.init();

    const result = await provider.handleTestCallback(event());

    expect(result).toMatchObject({ email: "fry@planetexpress.com", denied: false });
    expect(result.warning).toBeUndefined();
  });
});

describe("an address the provider reports as unverified, with the setting on", () => {
  beforeEach(() => {
    idToken.claims = { sub: "sub-1", email: "fry@planetexpress.com", email_verified: false };
    userInfo.body = { sub: "acct-7", email: "fry@planetexpress.com", email_verified: false };
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve(
          new Response(
            JSON.stringify(url.includes("token") ? { access_token: "t" } : userInfo.body),
          ),
        ),
      ),
    );
  });

  const oidc = async (requireVerifiedEmail = true) => {
    const provider = new OIDCAuthProvider({
      id: "oidc-1",
      uid: "uid-oidc",
      label: "Keycloak",
      url: "https://idp.example.com",
      callback: "https://tir.example.com/api/auth/callback",
      groupMappings: "",
      groupClaimType: "claim",
      groupClaimPath: "groups",
      requireVerifiedEmail,
      createAccounts: true,
    } as any);
    (provider as any).cachedMetadata = {};
    await provider.init();
    return provider;
  };
  const customOauth = (requireVerifiedEmail = true) =>
    new OAuthAuthProvider({
      id: "oauth-1",
      uid: "uid-oauth",
      label: "Custom",
      providerType: "custom",
      tokenUrl: "https://idp.example.com/token",
      userInfoUrl: "https://idp.example.com/userinfo",
      groupMappings: "",
      groupClaimPath: "",
      requireVerifiedEmail,
      createAccounts: true,
    } as any);
  const gitlab = (requireVerifiedEmail = true) => {
    userInfo.body = { id: 7, email: "fry@planetexpress.com", confirmed_at: null, username: "fry" };
    return new OAuthAuthProvider({
      id: "oauth-2",
      uid: "uid-gitlab",
      label: "GitLab",
      providerType: "gitlab",
      baseUrl: "https://gitlab.example.com",
      groupMappings: "",
      groupClaimPath: "",
      requireVerifiedEmail,
      createAccounts: true,
    } as any);
  };

  test("passes an OIDC login on to the Identity lookup with the address marked unverified", async () => {
    const provider = await oidc();
    const login = finalizedLogin(provider);

    await provider.handleCallback(event());

    expect(login()).toEqual([
      expect.objectContaining({ externalKey: "sub-1", emailVerified: false }),
      { requireVerifiedEmail: true, createAccounts: true },
    ]);
  });

  test("passes a custom OAuth login on to the Identity lookup with the address marked unverified", async () => {
    const provider = customOauth();
    const login = finalizedLogin(provider);

    await provider.handleCallback(event());

    expect(login()).toEqual([
      expect.objectContaining({ externalKey: "acct-7", emailVerified: false }),
      { requireVerifiedEmail: true, createAccounts: true },
    ]);
  });

  test("passes a GitLab login whose address GitLab has not confirmed on to the Identity lookup", async () => {
    const provider = gitlab();
    const login = finalizedLogin(provider);

    await provider.handleCallback(event());

    expect(login()?.[0]).toMatchObject({ externalKey: "7", emailVerified: false });
  });

  test.each([
    ["OIDC", () => oidc()],
    ["custom OAuth", async () => customOauth()],
    ["GitLab", async () => gitlab()],
  ])("in %s Test Login warns a first login cannot create or connect", async (_name, provider) => {
    expect(await (await provider()).handleTestCallback(event())).toMatchObject({
      email: "fry@planetexpress.com",
      denied: false,
      warning: UNVERIFIED_EMAIL_TEST_WARNING,
    });
  });

  test.each([
    ["OIDC", () => oidc(false)],
    ["custom OAuth", async () => customOauth(false)],
    ["GitLab", async () => gitlab(false)],
  ])("in %s Test Login gives no warning with the setting off", async (_name, provider) => {
    const result = await (await provider()).handleTestCallback(event());

    expect(result.warning).toBeUndefined();
  });

  test("in Test Login with no email warns about the missing address only", async () => {
    delete userInfo.body.email;

    expect(await customOauth().handleTestCallback(event())).toMatchObject({
      warning: NO_EMAIL_TEST_WARNING,
    });
  });
});

describe("a custom OAuth login", () => {
  beforeEach(() => {
    userInfo.body = { sub: "acct-7", email: "fry@planetexpress.com", name: "Philip Fry" };
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve(
          new Response(
            JSON.stringify(url.includes("token") ? { access_token: "t" } : userInfo.body),
          ),
        ),
      ),
    );
  });

  const oauth = (overrides: Record<string, unknown> = {}) =>
    new OAuthAuthProvider({
      id: "oauth-1",
      uid: "uid-oauth",
      label: "Custom",
      providerType: "custom",
      tokenUrl: "https://idp.example.com/token",
      userInfoUrl: "https://idp.example.com/userinfo",
      groupMappings: "",
      groupClaimPath: "",
      requireVerifiedEmail: false,
      createAccounts: true,
      ...overrides,
    } as any);

  test("passes the account id as the key", async () => {
    const provider = oauth();
    const login = finalizedLogin(provider);

    await provider.handleCallback(event());

    expect(login()).toEqual([
      {
        kind: "oauth",
        providerUid: "uid-oauth",
        externalKey: "acct-7",
        email: "fry@planetexpress.com",
        emailVerified: null,
        firstName: "Philip",
        lastName: "Fry",
        name: "Philip Fry",
        groups: [],
        grantedRoleId: null,
      },
      { requireVerifiedEmail: false, createAccounts: true },
    ]);
  });

  test("passes the provider's create-accounts switch", async () => {
    const provider = oauth({ createAccounts: false });
    const login = finalizedLogin(provider);

    await provider.handleCallback(event());

    expect(login()?.[1]).toEqual({ requireVerifiedEmail: false, createAccounts: false });
  });

  test("with no account id is refused before the Identity lookup", async () => {
    delete userInfo.body.sub;
    const provider = oauth();
    const login = finalizedLogin(provider);

    await expect(provider.handleCallback(event())).rejects.toThrow("no account id");

    expect(login()).toBeUndefined();
  });

  test("with no email still reaches the Identity lookup, which decides by the key", async () => {
    delete userInfo.body.email;
    const provider = oauth();
    const login = finalizedLogin(provider);

    await provider.handleCallback(event());

    expect(login()?.[0]).toMatchObject({ externalKey: "acct-7", email: "" });
  });

  test("in Test Login with no email warns that a first login cannot complete", async () => {
    delete userInfo.body.email;

    expect(await oauth().handleTestCallback(event())).toMatchObject({
      denied: false,
      warning: NO_EMAIL_TEST_WARNING,
    });
  });

  test("in Test Login with an email gives no warning", async () => {
    const result = await oauth().handleTestCallback(event());

    expect(result).toMatchObject({ email: "fry@planetexpress.com", denied: false });
    expect(result.warning).toBeUndefined();
  });
});

describe.each([
  {
    type: "github",
    user: { id: 583231, login: "fry", name: "Philip Fry" },
    emails: (email: string, verified: boolean) => [{ email, verified, primary: true }],
  },
  {
    type: "bitbucket",
    user: { uuid: "{3e1a7c2b-5d0f-4b8e-9a61-2c7f0d4e8b19}", display_name: "Philip Fry" },
    emails: (email: string, verified: boolean) => ({
      values: [{ email, is_confirmed: verified, is_primary: true }],
    }),
  },
])("in $type Test Login", ({ type, user, emails }) => {
  const reportsPrimary = (verified: boolean) =>
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        const body = url.includes("access_token")
          ? { access_token: "t" }
          : url.endsWith("/emails")
            ? emails("fry@planetexpress.com", verified)
            : user;
        return Promise.resolve(new Response(JSON.stringify(body)));
      }),
    );
  const oauth = (requireVerifiedEmail: boolean) =>
    new OAuthAuthProvider({
      id: "oauth-3",
      uid: `uid-${type}`,
      label: type,
      providerType: type,
      groupMappings: "",
      requireVerifiedEmail,
      createAccounts: true,
    } as any);

  test.each([true, false])(
    "with no verified primary address warns a first login cannot complete, with the setting %s",
    async (requireVerifiedEmail) => {
      reportsPrimary(false);

      expect(await oauth(requireVerifiedEmail).handleTestCallback(event())).toMatchObject({
        email: "",
        denied: false,
        warning: NO_VERIFIED_EMAIL_TEST_WARNING,
      });
    },
  );

  test("with a verified primary address gives no warning", async () => {
    reportsPrimary(true);

    const result = await oauth(true).handleTestCallback(event());

    expect(result.email).toBe("fry@planetexpress.com");
    expect(result.warning).toBeUndefined();
  });
});
