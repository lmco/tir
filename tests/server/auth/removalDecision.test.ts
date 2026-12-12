import { describe, expect, test } from "vitest";
import type { SignInAvailability } from "../../../server/auth/identityGuard";
import { decideRemoval, type OwnedIdentity } from "../../../server/auth/removalDecision";

const OIDC = "uid-oidc";
const LDAP = "uid-ldap";
const ANN = 10;
const BOB = 20;
const ADMIN_ROLE = 1;
const USER_ROLE = 2;

describe("decideRemoval", () => {
  const available: SignInAvailability = { local: true, enabledProviderUids: new Set([OIDC, LDAP]) };
  let nextId = 100;
  const identity = (UserId: number, overrides: Partial<OwnedIdentity> = {}): OwnedIdentity => ({
    id: nextId++,
    UserId,
    kind: "oidc",
    providerUid: OIDC,
    secret: null,
    placeholder: false,
    pinnedProviderUids: [],
    ...overrides,
  });
  const local = (UserId: number) =>
    identity(UserId, { kind: "local", providerUid: null, secret: "x" });
  const asSelf = (userId: number) => ({ userId, asAdmin: false });
  const asAdmin = (userId: number) => ({ userId, asAdmin: true });
  const guard = (admins: { id: number; Identities: OwnedIdentity[] }[] = []) => ({
    admins: admins.map((admin) => ({ ...admin, UserRoleId: ADMIN_ROLE })),
    available,
  });
  const removed = { outcome: "remove" };
  const refused = (reason: string) => ({ outcome: "refused", reason });

  test("a person removes one of two working Identities", () => {
    const owned = [local(ANN), identity(ANN)];
    expect(decideRemoval(asSelf(ANN), owned[1].id, owned, guard())).toEqual(removed);
  });

  test("a person cannot remove their last working Identity", () => {
    const owned = [local(ANN), identity(ANN, { providerUid: "uid-gone" })];
    expect(decideRemoval(asSelf(ANN), owned[0].id, owned, guard())).toEqual(
      refused("lastWorkingIdentity"),
    );
  });

  test("a person can remove an Identity that does not work, even beside the last working one", () => {
    const owned = [local(ANN), identity(ANN, { providerUid: "uid-gone" })];
    expect(decideRemoval(asSelf(ANN), owned[1].id, owned, guard())).toEqual(removed);
  });

  test("a person cannot remove one that began as a placeholder, bound or not", () => {
    const bound = identity(ANN, { placeholder: true, pinnedProviderUids: [OIDC] });
    const unbound = identity(ANN, {
      placeholder: true,
      providerUid: null,
      pinnedProviderUids: [OIDC],
    });
    const owned = [local(ANN), bound, unbound];
    expect(decideRemoval(asSelf(ANN), bound.id, owned, guard())).toEqual(
      refused("beganAsPlaceholder"),
    );
    expect(decideRemoval(asSelf(ANN), unbound.id, owned, guard())).toEqual(
      refused("beganAsPlaceholder"),
    );
  });

  test("a person cannot remove another account's Identity", () => {
    const owned = [local(BOB), identity(BOB)];
    expect(decideRemoval(asSelf(ANN), owned[1].id, owned, guard())).toEqual(
      refused("notOwnIdentity"),
    );
  });

  test("an unknown Identity is not found", () => {
    expect(decideRemoval(asAdmin(ANN), 999_999, [local(BOB)], guard())).toEqual(
      refused("notFound"),
    );
  });

  test("an Admin removes another account's placeholder", () => {
    const placeholder = identity(BOB, { placeholder: true, pinnedProviderUids: [OIDC] });
    const owned = [local(BOB), placeholder];
    expect(decideRemoval(asAdmin(ANN), placeholder.id, owned, guard())).toEqual(removed);
  });

  test("an Admin cannot remove a placeholder from their own account", () => {
    const placeholder = identity(ANN, { placeholder: true, pinnedProviderUids: [OIDC] });
    const owned = [local(ANN), placeholder];
    const admins = [{ id: ANN, Identities: owned }];
    expect(decideRemoval(asAdmin(ANN), placeholder.id, owned, guard(admins))).toEqual(
      refused("ownPlaceholder"),
    );
  });

  test("an Admin removes another Admin's Identity and one of their own non-placeholders", () => {
    const bobs = [local(BOB), identity(BOB)];
    const anns = [local(ANN), identity(ANN)];
    const admins = [
      { id: ANN, Identities: anns },
      { id: BOB, Identities: bobs },
    ];
    expect(decideRemoval(asAdmin(ANN), bobs[1].id, bobs, guard(admins))).toEqual(removed);
    expect(decideRemoval(asAdmin(ANN), anns[1].id, anns, guard(admins))).toEqual(removed);
  });

  test("an Admin cannot remove an account's last working Identity", () => {
    const owned = [identity(BOB)];
    expect(decideRemoval(asAdmin(ANN), owned[0].id, owned, guard())).toEqual(
      refused("lastWorkingIdentity"),
    );
  });

  test("the guard check also runs, and refuses when the guard state alone shows a lockout", () => {
    const shared = identity(BOB);
    const bobs = [shared, identity(BOB, { providerUid: "uid-gone" })];
    const admins = [{ id: BOB, Identities: bobs }];
    const lockingGuard = {
      ...guard(admins),
      admins: [{ id: BOB, UserRoleId: ADMIN_ROLE, Identities: [shared] }],
    };
    const result = decideRemoval(asAdmin(ANN), shared.id, [...bobs, identity(BOB)], lockingGuard);
    expect(result).toEqual(refused("lockoutGuard"));
  });

  test("the lockout guard refuses nothing when no Admin can sign in before", () => {
    const owned = [local(BOB), identity(BOB)];
    const admins = [{ id: ANN, Identities: [identity(ANN, { providerUid: "uid-gone" })] }];
    expect(decideRemoval(asAdmin(ANN), owned[1].id, owned, guard(admins))).toEqual(removed);
  });

  test("a User role account is not counted by the guard", () => {
    const owned = [local(BOB), identity(BOB)];
    const users = { admins: [{ id: BOB, UserRoleId: USER_ROLE, Identities: owned }], available };
    expect(decideRemoval(asSelf(BOB), owned[1].id, owned, users)).toEqual(removed);
  });
});
