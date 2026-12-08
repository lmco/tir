import { describe, expect, test } from "vitest";
import { summarizeIdentities } from "../../../server/auth/identitySummary";
import type { AuthConfig } from "../../../types/auth";

const SECRET = "$pbkdf2-sha256$i=600000,pepper=hmac-sha256$c2FsdA$aGFzaA";

const CONFIG = {
  local: { enable: true },
  ldap: [{ id: "1", uid: "uid-ldap", label: "Corp LDAP", enable: true }],
  oidc: [
    { id: "1", uid: "uid-oidc", label: "Keycloak", enable: true },
    { id: "2", uid: "uid-oidc-off", label: "Old SSO", enable: false },
  ],
  oauth: [],
} as unknown as Partial<AuthConfig>;

const identity = (fields: Record<string, unknown>) => ({
  id: 1,
  kind: "oidc",
  providerUid: null,
  externalKey: null,
  secret: null,
  placeholder: false,
  pinnedProviderUids: [],
  ...fields,
});

const summary = (fields: Record<string, unknown>, config = CONFIG) =>
  summarizeIdentities([identity(fields)], config)[0];

describe("summarizeIdentities", () => {
  test("a local Identity with a password works and names no provider", () => {
    expect(summary({ id: 7, kind: "local", secret: SECRET })).toEqual({
      id: 7,
      kind: "local",
      providerLabels: [],
      placeholder: false,
      bound: false,
      working: true,
    });
  });

  test("a local Identity does not work without a password or while Local sign-in is off", () => {
    expect(summary({ kind: "local" }).working).toBe(false);
    const localOff = { ...CONFIG, local: { enable: false } } as unknown as Partial<AuthConfig>;
    expect(summary({ kind: "local", secret: SECRET }, localOff).working).toBe(false);
  });

  test("a bound Identity names its provider and works while that provider is enabled", () => {
    expect(summary({ providerUid: "uid-oidc", externalKey: "sub-1" })).toMatchObject({
      providerLabels: ["Keycloak"],
      bound: true,
      working: true,
    });
    expect(summary({ providerUid: "uid-oidc-off", externalKey: "sub-1" })).toMatchObject({
      providerLabels: ["Old SSO"],
      bound: true,
      working: false,
    });
  });

  test("an Identity at a deleted provider names none and does not work", () => {
    expect(summary({ providerUid: "uid-deleted", externalKey: "sub-1" })).toMatchObject({
      providerLabels: [],
      bound: true,
      working: false,
    });
  });

  test("an unbound placeholder names the pinned providers that exist and works through an enabled one", () => {
    const pinned = { kind: "ldap", placeholder: true };
    expect(
      summary({ ...pinned, pinnedProviderUids: ["uid-ldap", "uid-deleted", "uid-oidc-off"] }),
    ).toMatchObject({
      providerLabels: ["Corp LDAP", "Old SSO"],
      placeholder: true,
      bound: false,
      working: true,
    });
    expect(summary({ ...pinned, pinnedProviderUids: ["uid-oidc-off"] }).working).toBe(false);
  });

  test("a bound placeholder stays marked as one", () => {
    expect(
      summary({ placeholder: true, providerUid: "uid-oidc", externalKey: "sub-1" }),
    ).toMatchObject({ placeholder: true, bound: true, providerLabels: ["Keycloak"] });
  });

  test("returns no key and no secret", () => {
    const fields = Object.keys(summary({ kind: "local", secret: SECRET, externalKey: "sub-1" }));
    expect(fields.sort()).toEqual(
      ["bound", "id", "kind", "placeholder", "providerLabels", "working"].sort(),
    );
  });
});
