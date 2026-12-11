import { describe, expect, test } from "vitest";
import {
  directoryKey,
  directoryKeyAttribute,
  fallbackEmail,
  ldapClientOptions,
} from "../../../server/auth/ldapUtils";

const GUID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
const GUID_BYTES = Buffer.from("e004253f894fd3119a0c0305e82c3301", "hex");
const UUID = "8a4c4b2e-6f1d-103f-9b2c-7d5e1c0a9f31";

describe("fallbackEmail", () => {
  test("uses a reserved address under the provider's identifier", () => {
    expect(fallbackEmail("jsmith", { id: "ldap-2", uid: "8e68eade-d508" })).toBe(
      "jsmith@8e68eade-d508.example.com",
    );
  });

  test("keeps two providers apart", () => {
    const a = fallbackEmail("jsmith", { id: "ldap-1", uid: "uid-a" });
    const b = fallbackEmail("jsmith", { id: "ldap-2", uid: "uid-b" });
    expect(a).not.toBe(b);
  });

  test("keeps the old address for the provider an upgrade carried over", () => {
    const carriedOver = { id: "openldap-1", uid: "uid-a", fallbackEmailDomain: "example.com" };
    expect(fallbackEmail("jsmith", carriedOver)).toBe("jsmith@example.com");
  });

  test("falls back to the config id when no identifier is known", () => {
    expect(fallbackEmail("jsmith", { id: "unsaved" })).toBe("jsmith@unsaved.example.com");
  });
});

describe("ldapClientOptions", () => {
  test("opens TLS at connect only for an ldaps:// url", () => {
    const opts = ldapClientOptions({ url: "ldaps://ldap.example.com:636", ssl: true }, 1000);
    expect(opts.tlsOptions).toEqual({});
  });

  test("leaves an ldap:// url in clear text at connect so StartTLS can upgrade it", () => {
    const opts = ldapClientOptions({ url: "ldap://ldap.example.com:389", ssl: true }, 1000);
    expect(opts.tlsOptions).toBeUndefined();
  });

  test("passes the CA or the skip switch through for ldaps://", () => {
    const url = "ldaps://ldap.example.com";
    expect(ldapClientOptions({ url, ssl: true, sslCa: "PEM" }, 1000).tlsOptions).toEqual({ ca: "PEM" });
    expect(ldapClientOptions({ url, ssl: true, sslInsecure: true }, 1000).tlsOptions).toEqual({
      rejectUnauthorized: false,
    });
  });

  test("sets no TLS options when the switch is off", () => {
    expect(ldapClientOptions({ url: "ldap://ldap.example.com", ssl: false }, 1000).tlsOptions).toBeUndefined();
  });
});

describe("directoryKeyAttribute", () => {
  test("is objectGUID on Active Directory and entryUUID on other directories", () => {
    expect(directoryKeyAttribute({ template: "msad" })).toBe("objectGUID");
    expect(directoryKeyAttribute({ template: "openldap", keyAttribute: "" })).toBe("entryUUID");
  });

  test("is the attribute the provider names, objectGUID in its own spelling", () => {
    expect(directoryKeyAttribute({ template: "openldap", keyAttribute: " nsUniqueId " })).toBe(
      "nsUniqueId",
    );
    expect(directoryKeyAttribute({ template: "openldap", keyAttribute: "objectguid" })).toBe(
      "objectGUID",
    );
  });
});

describe("directoryKey", () => {
  test("reads objectGUID as the GUID string Active Directory shows", () => {
    expect(directoryKey({ dn: "cn=fry", objectGUID: GUID_BYTES }, "objectGUID")).toBe(GUID);
  });

  test("leaves the entry's buffer as it was", () => {
    const bytes = Buffer.from(GUID_BYTES);
    directoryKey({ objectGUID: bytes }, "objectGUID");
    expect(bytes).toEqual(GUID_BYTES);
  });

  test("reads entryUUID whether the client returns text or bytes", () => {
    expect(directoryKey({ entryUUID: UUID }, "entryUUID")).toBe(UUID);
    expect(directoryKey({ entryUUID: Buffer.from(UUID) }, "entryUUID")).toBe(UUID);
  });

  test("finds the attribute whatever the letter case the directory returns it in", () => {
    expect(directoryKey({ entryuuid: Buffer.from(UUID) }, "entryUUID")).toBe(UUID);
  });

  test("reads another binary attribute as hex", () => {
    expect(directoryKey({ "msDS-ConsistencyGuid": GUID_BYTES }, "msDS-ConsistencyGuid")).toBe(
      GUID_BYTES.toString("hex"),
    );
  });

  test.each([
    ["no such attribute", { dn: "cn=fry" }, "entryUUID"],
    ["an empty value list", { entryUUID: [] }, "entryUUID"],
    ["an empty value", { entryUUID: Buffer.alloc(0) }, "entryUUID"],
    ["two values", { entryUUID: [Buffer.from(UUID), Buffer.from("other")] }, "entryUUID"],
    ["an objectGUID that is not 16 bytes", { objectGUID: Buffer.from("short") }, "objectGUID"],
    ["an objectGUID the client decoded as text", { objectGUID: "\uFFFD%?" }, "objectGUID"],
  ])("is null for %s", (_case, entry, attribute) => {
    expect(directoryKey(entry, attribute)).toBeNull();
  });
});
