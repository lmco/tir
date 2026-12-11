import { beforeEach, describe, expect, test, vi } from "vitest";
import { createError } from "h3";

const directory = vi.hoisted(() => ({ entries: [] as Record<string, unknown>[] }));
let fry: Record<string, unknown>;
vi.hoisted(() =>
  Object.assign(globalThis, {
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
    requireAdmin: () => Promise.resolve(),
  }),
);

vi.mock("ldapts", () => ({
  Client: class {
    bind = () => Promise.resolve();

    search = () => Promise.resolve({ searchEntries: directory.entries });

    unbind = () => Promise.resolve();

    startTLS = () => Promise.resolve();
  },
}));
vi.mock("../../../server/utils/logger", () => ({
  logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock("~/server/utils/config/authConfig", () => ({
  loadAuthConfig: () => Promise.resolve({ ldap: [] }),
  storedLDAPPassword: () => Promise.resolve(undefined),
}));

vi.stubGlobal("createError", createError);
const testLogin = (await import("../../../server/api/auth/test/ldap-login.post")).default as any;

const UUID = "8a4c4b2e-6f1d-103f-9b2c-7d5e1c0a9f31";
const run = (body: Record<string, unknown> = {}) =>
  testLogin({
    body: {
      id: "ldap-1",
      url: "ldap://ldap.example.com",
      bindDn: "cn=admin",
      password: "bind-password",
      baseDn: "ou=people",
      template: "openldap",
      groupMappings: "",
      username: "fry",
      testPassword: "pw",
      ...body,
    },
  });

beforeEach(() => {
  fry = { dn: "uid=fry,ou=people", mail: "fry@planetexpress.com" };
  directory.entries = [fry];
});

describe("LDAP Test Login", () => {
  test("shows the identifier a login would be keyed on", async () => {
    fry.entryUUID = Buffer.from(UUID);

    const result = await run();

    expect(result.identifier).toEqual({ attribute: "entryUUID", value: UUID });
    expect(result.warning).toBeUndefined();
  });

  test("on Active Directory shows the objectGUID as a GUID string", async () => {
    fry.objectGUID = Buffer.from("e004253f894fd3119a0c0305e82c3301", "hex");

    expect((await run({ template: "msad" })).identifier).toEqual({
      attribute: "objectGUID",
      value: "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
    });
  });

  test("warns when the entry has no value for the attribute the provider names", async () => {
    fry.entryUUID = Buffer.from(UUID);

    const result = await run({ keyAttribute: "nsUniqueId" });

    expect(result.identifier).toEqual({ attribute: "nsUniqueId", value: null });
    expect(result.warning).toBe(
      "The entry has no single nsUniqueId value. A login through this provider is refused until the Identifier Attribute names an attribute every entry holds.",
    );
  });
});
