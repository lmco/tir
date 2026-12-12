import { describe, expect, test } from "vitest";
import {
  decideLogin,
  loginAddresses,
  roleAfterLogin,
  type LoginFacts,
  type PlaceholderFact,
} from "../../../server/auth/loginDecision";

const PROVIDER = "uid-oidc-main";
const OTHER_PROVIDER = "uid-oidc-added-later";
const ALICE = 10;
const BOB = 20;
const CAROL = 30;

const login = (overrides: Record<string, unknown> = {}) => ({
  providerUid: PROVIDER,
  externalKey: "sub-alice",
  email: "alice@example.org" as string | string[],
  ...overrides,
});

const placeholder = (overrides: Partial<PlaceholderFact> = {}): PlaceholderFact => ({
  id: 1,
  UserId: ALICE,
  placeholderEmail: "alice@example.org",
  externalKey: null,
  pinnedProviderUids: [PROVIDER],
  rejectedKeys: [],
  ...overrides,
});

const facts = (overrides: Partial<LoginFacts> = {}): LoginFacts => ({
  knownIdentity: null,
  placeholders: [],
  emailOwners: [],
  requireVerifiedEmail: true,
  createAccounts: true,
  ...overrides,
});

const alice = { id: ALICE, email: "alice@example.org" };
const bind = (identityId: number, userId: number) => ({ outcome: "bind", identityId, userId });
const connectTo = (userId: number) => ({ outcome: "connectRequired", userId });
const rejected = (reason: string) => ({ outcome: "rejected", reason });

describe("known: provider and key already resolve to an Identity", () => {
  const knownIdentity = { id: 7, UserId: ALICE };

  test("signs in to that Identity's User", () => {
    expect(decideLogin(login(), facts({ knownIdentity }))).toEqual({
      outcome: "known",
      identityId: 7,
      userId: ALICE,
    });
  });

  test("binds no placeholder, also when its email matches an unbound one", () => {
    const unbound = placeholder({ id: 2, UserId: BOB });
    const decision = decideLogin(login(), facts({ knownIdentity, placeholders: [unbound] }));
    expect(decision).toEqual({ outcome: "known", identityId: 7, userId: ALICE });
  });

  test("still resolves when the email now belongs to another User", () => {
    const decision = decideLogin(
      login({ email: "renamed@example.org" }),
      facts({ knownIdentity, emailOwners: [{ id: BOB, email: "renamed@example.org" }] }),
    );
    expect(decision).toEqual({ outcome: "known", identityId: 7, userId: ALICE });
  });

  test("signs in when the provider reports the address unverified, with the setting on", () => {
    const decision = decideLogin(login({ emailVerified: false }), facts({ knownIdentity }));
    expect(decision).toEqual({ outcome: "known", identityId: 7, userId: ALICE });
  });
});

describe("bind: the first login through a pinned provider", () => {
  test("binds a migrated User's placeholder that holds their own email", () => {
    const decision = decideLogin(
      login(),
      facts({ placeholders: [placeholder()], emailOwners: [alice] }),
    );
    expect(decision).toEqual(bind(1, ALICE));
  });

  test("binds a placeholder whose address is nobody's account email", () => {
    const attached = placeholder({ placeholderEmail: "a.smith@idp.example" });
    const decision = decideLogin(
      login({ email: "a.smith@idp.example" }),
      facts({ placeholders: [attached] }),
    );
    expect(decision).toEqual(bind(1, ALICE));
  });

  test("binds whatever the create switch says", () => {
    const decision = decideLogin(
      login(),
      facts({ placeholders: [placeholder()], createAccounts: false }),
    );
    expect(decision).toEqual(bind(1, ALICE));
  });

  test("binds through any provider in the pin", () => {
    const pinnedToBoth = placeholder({ pinnedProviderUids: ["uid-first", PROVIDER] });
    expect(decideLogin(login(), facts({ placeholders: [pinnedToBoth] }))).toEqual(bind(1, ALICE));
  });

  test("picks the placeholder pinned to this provider when one User holds several under one address", () => {
    const elsewhere = placeholder({ id: 1, pinnedProviderUids: [OTHER_PROVIDER] });
    const here = placeholder({ id: 2 });
    const decision = decideLogin(login(), facts({ placeholders: [elsewhere, here] }));
    expect(decision).toEqual(bind(2, ALICE));
  });

  test("picks the lowest id when several of one User's placeholders could bind", () => {
    const decision = decideLogin(
      login(),
      facts({ placeholders: [placeholder({ id: 5 }), placeholder({ id: 3 })] }),
    );
    expect(decision).toEqual(bind(3, ALICE));
  });

  test("binds on an address the provider says nothing about", () => {
    const decision = decideLogin(
      login({ emailVerified: undefined }),
      facts({ placeholders: [placeholder()] }),
    );
    expect(decision).toEqual(bind(1, ALICE));
  });

  test("binds on an unverified address when the provider's verified-email setting is off", () => {
    const decision = decideLogin(
      login({ emailVerified: false }),
      facts({ placeholders: [placeholder()], requireVerifiedEmail: false }),
    );
    expect(decision).toEqual(bind(1, ALICE));
  });

  test("binds a reset placeholder under a key the reset did not clear", () => {
    const reset = placeholder({
      rejectedKeys: [{ providerUid: PROVIDER, externalKey: "sub-wrong-person" }],
    });
    expect(decideLogin(login(), facts({ placeholders: [reset] }))).toEqual(bind(1, ALICE));
  });

  test("binds the cleared key when it comes from another pinned provider", () => {
    const reset = placeholder({
      pinnedProviderUids: [PROVIDER, OTHER_PROVIDER],
      rejectedKeys: [{ providerUid: OTHER_PROVIDER, externalKey: "sub-alice" }],
    });
    expect(decideLogin(login(), facts({ placeholders: [reset] }))).toEqual(bind(1, ALICE));
  });
});

describe("no bind: the login presents a reserved address and is asked to sign in to its User", () => {
  test("a provider outside the pin, including one that reuses a deleted provider's config id", () => {
    const decision = decideLogin(
      login({ providerUid: OTHER_PROVIDER }),
      facts({ placeholders: [placeholder()], emailOwners: [alice] }),
    );
    expect(decision).toEqual(connectTo(ALICE));
  });

  test("an address the provider reports as unverified, with the setting on", () => {
    const decision = decideLogin(
      login({ emailVerified: false }),
      facts({ placeholders: [placeholder()] }),
    );
    expect(decision).toEqual(connectTo(ALICE));
  });

  test("a new key once the placeholder is bound", () => {
    const bound = placeholder({ externalKey: "sub-first-comer" });
    expect(decideLogin(login(), facts({ placeholders: [bound] }))).toEqual(connectTo(ALICE));
  });

  test("the key a reset cleared at this provider", () => {
    const reset = placeholder({
      rejectedKeys: [{ providerUid: PROVIDER, externalKey: "sub-alice" }],
    });
    expect(decideLogin(login(), facts({ placeholders: [reset] }))).toEqual(connectTo(ALICE));
  });

  test("creates no account whatever the create switch says", () => {
    const bound = placeholder({ externalKey: "sub-first-comer" });
    for (const createAccounts of [true, false]) {
      const decision = decideLogin(login(), facts({ placeholders: [bound], createAccounts }));
      expect(decision).toEqual(connectTo(ALICE));
    }
  });
});

describe("no bind: the email differs from the placeholder's", () => {
  test("a different address does not bind and is treated as unknown", () => {
    const decision = decideLogin(
      login({ email: "alice@other.example" }),
      facts({ placeholders: [placeholder()] }),
    );
    expect(decision).toEqual({ outcome: "create", email: "alice@other.example" });
  });

  test("a difference in letter case does not bind", () => {
    const decision = decideLogin(
      login({ email: "Alice@example.org" }),
      facts({ placeholders: [placeholder()], emailOwners: [alice] }),
    );
    expect(decision).toEqual({ outcome: "create", email: "Alice@example.org" });
  });
});

describe("connect required: the email matches an existing User", () => {
  test("asks for a sign-in to that User and links nothing", () => {
    expect(decideLogin(login(), facts({ emailOwners: [alice] }))).toEqual(connectTo(ALICE));
  });

  test("creates no account whatever the create switch says", () => {
    const decision = decideLogin(login(), facts({ emailOwners: [alice], createAccounts: false }));
    expect(decision).toEqual(connectTo(ALICE));
  });

  test("also when the provider reports the address unverified, with the setting on", () => {
    const decision = decideLogin(login({ emailVerified: false }), facts({ emailOwners: [alice] }));
    expect(decision).toEqual(connectTo(ALICE));
  });

  test("an unbound placeholder of one User and the email of another bind nothing and point at the other User", () => {
    const bobHoldsAlicesAddress = placeholder({ UserId: BOB });
    const decision = decideLogin(
      login(),
      facts({ placeholders: [bobHoldsAlicesAddress], emailOwners: [alice] }),
    );
    expect(decision).toEqual(connectTo(ALICE));
  });

  test("the account email wins over placeholders of two other Users", () => {
    const decision = decideLogin(
      login(),
      facts({
        placeholders: [placeholder({ id: 1, UserId: BOB }), placeholder({ id: 2, UserId: CAROL })],
        emailOwners: [alice],
      }),
    );
    expect(decision).toEqual(connectTo(ALICE));
  });
});

describe("rejected: placeholders of two Users hold the address", () => {
  const colliding = [placeholder({ id: 1, UserId: ALICE }), placeholder({ id: 2, UserId: BOB })];

  test("binds neither", () => {
    const decision = decideLogin(login(), facts({ placeholders: colliding }));
    expect(decision).toEqual(rejected("addressHeldByTwoUsers"));
  });

  test("also when only one of them is pinned to this provider", () => {
    const decision = decideLogin(
      login(),
      facts({
        placeholders: [colliding[0], { ...colliding[1], pinnedProviderUids: [OTHER_PROVIDER] }],
      }),
    );
    expect(decision).toEqual(rejected("addressHeldByTwoUsers"));
  });

  test("also when one of them is already bound", () => {
    const decision = decideLogin(
      login(),
      facts({ placeholders: [colliding[0], { ...colliding[1], externalKey: "sub-bob" }] }),
    );
    expect(decision).toEqual(rejected("addressHeldByTwoUsers"));
  });

  test("binds once an Admin has removed the colliding placeholder", () => {
    expect(decideLogin(login(), facts({ placeholders: [colliding[0]] }))).toEqual(bind(1, ALICE));
  });
});

describe("an unrecognised identity whose email matches nothing", () => {
  test("gets an account when the provider's create switch is on", () => {
    expect(decideLogin(login(), facts())).toEqual({
      outcome: "create",
      email: "alice@example.org",
    });
  });

  test("is rejected when the switch is off", () => {
    const decision = decideLogin(login(), facts({ createAccounts: false }));
    expect(decision).toEqual(rejected("accountCreationOff"));
  });

  test("is rejected with the switch on when the provider reports the address unverified, with the setting on", () => {
    const decision = decideLogin(login({ emailVerified: false }), facts());
    expect(decision).toEqual(rejected("addressUnverified"));
  });

  test("is rejected as unverified before the switch is looked at", () => {
    const decision = decideLogin(login({ emailVerified: false }), facts({ createAccounts: false }));
    expect(decision).toEqual(rejected("addressUnverified"));
  });

  test("gets an account on an unverified address when the provider's verified-email setting is off", () => {
    const decision = decideLogin(
      login({ emailVerified: false }),
      facts({ requireVerifiedEmail: false }),
    );
    expect(decision).toEqual({ outcome: "create", email: "alice@example.org" });
  });

  test("gets an account on an address the provider says nothing about", () => {
    const decision = decideLogin(login({ emailVerified: null }), facts());
    expect(decision).toEqual({ outcome: "create", email: "alice@example.org" });
  });

  test("is rejected when the profile has no email", () => {
    expect(decideLogin(login({ email: "" }), facts())).toEqual(rejected("noEmail"));
    expect(decideLogin(login({ email: [] }), facts())).toEqual(rejected("noEmail"));
  });
});

describe("an LDAP entry with several mail values", () => {
  const mails = ["alice@example.org", "a.smith@example.org"];

  test("binds a placeholder that holds a value other than the first", () => {
    const onSecondValue = placeholder({ placeholderEmail: "a.smith@example.org" });
    const decision = decideLogin(login({ email: mails }), facts({ placeholders: [onSecondValue] }));
    expect(decision).toEqual(bind(1, ALICE));
  });

  test("gives a new account the first value", () => {
    expect(decideLogin(login({ email: mails }), facts())).toEqual({
      outcome: "create",
      email: "alice@example.org",
    });
  });

  test("ignores an empty first value", () => {
    expect(loginAddresses(["", "alice@example.org"])).toEqual(["alice@example.org"]);
  });

  test("does not ask to connect because a later value is another User's email", () => {
    const decision = decideLogin(
      login({ email: mails }),
      facts({ emailOwners: [{ id: BOB, email: "a.smith@example.org" }] }),
    );
    expect(decision).toEqual({ outcome: "create", email: "alice@example.org" });
  });

  test("does not bind on a later value that is also another User's email", () => {
    const decision = decideLogin(
      login({ email: mails }),
      facts({
        placeholders: [placeholder({ placeholderEmail: "a.smith@example.org" })],
        emailOwners: [{ id: BOB, email: "a.smith@example.org" }],
      }),
    );
    expect(decision).toEqual({ outcome: "create", email: "alice@example.org" });
  });

  test("does not bind on a later value when the first value names another User", () => {
    const decision = decideLogin(
      login({ email: mails }),
      facts({
        placeholders: [placeholder({ UserId: BOB, placeholderEmail: "a.smith@example.org" })],
        emailOwners: [alice],
      }),
    );
    expect(decision).toEqual(connectTo(ALICE));
  });

  test("does not bind when the values would bind placeholders of two Users", () => {
    const decision = decideLogin(
      login({ email: mails }),
      facts({
        placeholders: [
          placeholder({ id: 1, UserId: ALICE }),
          placeholder({ id: 2, UserId: BOB, placeholderEmail: "a.smith@example.org" }),
        ],
      }),
    );
    expect(decision).toEqual(connectTo(ALICE));
  });
});

describe("roleAfterLogin", () => {
  const ADMIN = 1;
  const USER = 2;

  test("a login through a provider with no group mappings changes no role", () => {
    expect(roleAfterLogin(ADMIN, null, [USER])).toBe(ADMIN);
    expect(roleAfterLogin(USER, undefined, [ADMIN])).toBe(USER);
  });

  test("applies the granted role when no other Identity grants one", () => {
    expect(roleAfterLogin(USER, ADMIN, [])).toBe(ADMIN);
    expect(roleAfterLogin(ADMIN, USER, [null, undefined])).toBe(USER);
  });

  test("applies the granted role when every role-granting Identity agrees", () => {
    expect(roleAfterLogin(USER, ADMIN, [ADMIN, null])).toBe(ADMIN);
  });

  test("changes no role when another Identity's stored claims grant a different one", () => {
    expect(roleAfterLogin(USER, ADMIN, [USER])).toBe(USER);
    expect(roleAfterLogin(ADMIN, USER, [ADMIN, USER])).toBe(ADMIN);
  });
});
