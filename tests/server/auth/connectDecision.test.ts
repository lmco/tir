import { describe, expect, test } from "vitest";
import {
  decideConnectSession,
  decidePendingConnect,
  decideSignedInConnect,
  pendingConnectExpiry,
  type ProviderState,
} from "../../../server/auth/connectDecision";
import type { LoginFacts, PlaceholderFact } from "../../../server/auth/loginDecision";

const OIDC = "uid-oidc";
const LDAP = "uid-ldap";
const ANN = 10;
const BOB = 20;

describe("pendingConnectExpiry", () => {
  test("is ten minutes later, in UTC", () => {
    expect(pendingConnectExpiry(new Date("2026-12-11T10:00:00.000Z"))).toBe(
      "2026-12-11T10:10:00.000Z",
    );
  });
});

describe("decidePendingConnect", () => {
  const now = new Date("2026-12-11T10:05:00.000Z");
  const pending = { UserId: ANN, expiresAt: "2026-12-11T10:10:00.000Z" };
  const decide = (
    overrides: Partial<{
      pending: typeof pending;
      signedIn: number;
      keyHolder: number | null;
      provider: ProviderState;
      holdsProvider: boolean;
      now: Date;
    }> = {},
  ) =>
    decidePendingConnect(
      overrides.pending ?? pending,
      overrides.signedIn ?? ANN,
      {
        keyHolderUserId: overrides.keyHolder ?? null,
        provider: overrides.provider ?? "enabled",
        accountHoldsProvider: overrides.holdsProvider ?? false,
      },
      overrides.now ?? now,
    );

  test("attaches when the named account signs in within the hold", () => {
    expect(decide()).toEqual({ outcome: "attach" });
  });

  test("attaches nothing when another account signs in", () => {
    expect(decide({ signedIn: BOB })).toEqual({ outcome: "refused", reason: "otherAccount" });
  });

  test("attaches nothing once the hold has run out, at the instant included", () => {
    const at = new Date(pending.expiresAt);
    const later = new Date("2026-12-11T10:10:00.001Z");
    expect(decide({ now: at })).toEqual({ outcome: "refused", reason: "expired" });
    expect(decide({ now: later })).toEqual({ outcome: "refused", reason: "expired" });
  });

  test("an expired hold is refused as expired even for another account", () => {
    const later = new Date("2026-12-11T11:00:00.000Z");
    expect(decide({ now: later, signedIn: BOB })).toMatchObject({ reason: "expired" });
  });

  test("compares instants, not text, when the expiry carries an offset", () => {
    const offset = { UserId: ANN, expiresAt: "2026-12-11T05:10:00.000-05:00" };
    expect(decide({ pending: offset })).toEqual({ outcome: "attach" });
  });

  test("does nothing when the key already belongs to the account", () => {
    expect(decide({ keyHolder: ANN })).toEqual({ outcome: "alreadyConnected" });
  });

  test("refuses when the key reached another account meanwhile", () => {
    expect(decide({ keyHolder: BOB })).toEqual({
      outcome: "refused",
      reason: "keyHeldByAnotherAccount",
    });
  });

  test("refuses when the provider was deleted meanwhile", () => {
    expect(decide({ provider: "gone" })).toEqual({
      outcome: "refused",
      reason: "providerGone",
    });
  });

  test("refuses when the provider was turned off meanwhile", () => {
    expect(decide({ provider: "disabled" })).toEqual({
      outcome: "refused",
      reason: "providerDisabled",
    });
  });

  test("refuses a second sign-in through a provider the account already holds", () => {
    expect(decide({ holdsProvider: true })).toEqual({
      outcome: "refused",
      reason: "providerAlreadyHeld",
    });
  });

  test("a key already on the account is reported before the held provider", () => {
    expect(decide({ keyHolder: ANN, holdsProvider: true })).toEqual({
      outcome: "alreadyConnected",
    });
  });
});

describe("decideSignedInConnect", () => {
  const login = (overrides: Record<string, unknown> = {}) => ({
    providerUid: OIDC,
    externalKey: "sub-ann-2",
    email: "ann.other@test" as string | string[],
    ...overrides,
  });
  const placeholder = (overrides: Partial<PlaceholderFact> = {}): PlaceholderFact => ({
    id: 5,
    UserId: ANN,
    placeholderEmail: "ann@test",
    externalKey: null,
    pinnedProviderUids: [OIDC],
    rejectedKeys: [],
    ...overrides,
  });
  const facts = (overrides: Partial<LoginFacts> = {}): LoginFacts => ({
    knownIdentity: null,
    placeholders: [],
    emailOwners: [],
    requireVerifiedEmail: true,
    createAccounts: false,
    ...overrides,
  });

  test("attaches a login with a different email", () => {
    expect(decideSignedInConnect(ANN, login(), facts(), false)).toEqual({ outcome: "attach" });
  });

  test("attaches a login whose email is another account's email: the key decides", () => {
    const owners = [{ id: BOB, email: "ann.other@test" }];
    expect(decideSignedInConnect(ANN, login(), facts({ emailOwners: owners }), false)).toEqual({
      outcome: "attach",
    });
  });

  test("does nothing when the key is already on the account", () => {
    const known = { knownIdentity: { id: 9, UserId: ANN } };
    expect(decideSignedInConnect(ANN, login(), facts(known), false)).toEqual({
      outcome: "alreadyConnected",
    });
  });

  test("refuses a key another account holds", () => {
    const known = { knownIdentity: { id: 9, UserId: BOB } };
    expect(decideSignedInConnect(ANN, login(), facts(known), false)).toEqual({
      outcome: "refused",
      reason: "keyHeldByAnotherAccount",
    });
  });

  test("binds the account's own unbound placeholder the login matches", () => {
    const own = placeholder();
    const result = decideSignedInConnect(
      ANN,
      login({ email: "ann@test" }),
      facts({ placeholders: [own], emailOwners: [{ id: ANN, email: "ann@test" }] }),
      true,
    );
    expect(result).toEqual({ outcome: "bindOwn", identityId: own.id });
  });

  test("refuses a login prepared for another account's placeholder", () => {
    const bobs = placeholder({ UserId: BOB, placeholderEmail: "bob@test" });
    const result = decideSignedInConnect(
      ANN,
      login({ email: "bob@test" }),
      facts({ placeholders: [bobs] }),
      false,
    );
    expect(result).toEqual({ outcome: "refused", reason: "preparedForAnotherAccount" });
  });

  test("attaches when the placeholder cannot bind: outside the pin or an unverified address", () => {
    const own = placeholder({ pinnedProviderUids: [LDAP] });
    const facts1 = facts({ placeholders: [own] });
    expect(decideSignedInConnect(ANN, login({ email: "ann@test" }), facts1, false)).toEqual({
      outcome: "attach",
    });
    const bobs = placeholder({ UserId: BOB, placeholderEmail: "bob@test" });
    const unverified = login({ email: "bob@test", emailVerified: false });
    expect(decideSignedInConnect(ANN, unverified, facts({ placeholders: [bobs] }), false)).toEqual({
      outcome: "attach",
    });
  });

  test("ignores the create switch: a connect never creates an account", () => {
    expect(decideSignedInConnect(ANN, login(), facts({ createAccounts: false }), false)).toEqual({
      outcome: "attach",
    });
  });

  test("refuses a new sign-in through a provider the account already holds", () => {
    expect(decideSignedInConnect(ANN, login(), facts(), true)).toEqual({
      outcome: "refused",
      reason: "providerAlreadyHeld",
    });
  });

  test("a key already on the account is reported before the held provider", () => {
    const known = { knownIdentity: { id: 9, UserId: ANN } };
    expect(decideSignedInConnect(ANN, login(), facts(known), true)).toEqual({
      outcome: "alreadyConnected",
    });
  });
});

describe("decideConnectSession", () => {
  const STARTED = { UserId: ANN, sessionHash: "session-a", expiresAt: "2026-12-11T10:10:00.000Z" };
  const NOW = new Date("2026-12-11T10:05:00.000Z");

  test("goes on for the account and session that started it", () => {
    expect(decideConnectSession(STARTED, { userId: ANN, sessionHash: "session-a" }, NOW)).toEqual({
      outcome: "continue",
    });
  });

  test("refuses another session, another account or no session", () => {
    const refused = { outcome: "refused", reason: "otherSession" };
    expect(decideConnectSession(STARTED, { userId: ANN, sessionHash: "session-b" }, NOW)).toEqual(
      refused,
    );
    expect(decideConnectSession(STARTED, { userId: BOB, sessionHash: "session-a" }, NOW)).toEqual(
      refused,
    );
    expect(decideConnectSession(STARTED, null, NOW)).toEqual(refused);
    expect(
      decideConnectSession(
        { ...STARTED, sessionHash: null },
        { userId: ANN, sessionHash: "" },
        NOW,
      ),
    ).toEqual(refused);
  });

  test("refuses once ten minutes have passed, at the instant included", () => {
    const at = new Date(STARTED.expiresAt);
    expect(decideConnectSession(STARTED, { userId: ANN, sessionHash: "session-a" }, at)).toEqual({
      outcome: "refused",
      reason: "expired",
    });
  });
});
