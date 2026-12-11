import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { ADMIN, authConfig, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

type GuardState = typeof import("../../../server/auth/identityGuardState");

const SECRET = "$pbkdf2-sha256$i=600000,pepper=hmac-sha256$c2FsdA$aGFzaA";
const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };
const LDAP = { kind: "ldap" as const, uid: "uid-ldap" };

let db: IdentityDb;
let guard: GuardState;

beforeAll(async () => {
  db = await openIdentityDb();
  guard = await import("../../../server/auth/identityGuardState");
});

beforeEach(() => db.clear());

afterAll(() => db.close());

const localAdmin = async () => {
  const admin = await db.addUser({ UserRoleId: ADMIN });
  const identity = await db.Identity.create({ UserId: admin.id, kind: "local", secret: SECRET });
  return { admin, identity };
};

const oidcAdmin = async () => {
  const admin = await db.addUser({ UserRoleId: ADMIN });
  const identity = await db.Identity.create({
    UserId: admin.id,
    kind: "oidc",
    providerUid: OIDC.uid,
    externalKey: `sub-${admin.id}`,
  });
  return { admin, identity };
};

const locksOut = (
  change: Parameters<GuardState["changeLocksOut"]>[0],
  config = authConfig([OIDC]),
) => db.inTransaction((transaction) => guard.changeLocksOut(change, config, transaction));

describe("loadAdmins", () => {
  test("returns only Admins, each with what the working test reads", async () => {
    const { admin } = await localAdmin();
    const user = await db.addUser();
    await db.Identity.create({ UserId: user.id, kind: "local", secret: SECRET });
    const bare = await db.addUser({ UserRoleId: ADMIN });
    await db.Identity.create({
      UserId: bare.id,
      kind: "ldap",
      placeholder: true,
      placeholderEmail: bare.email,
      pinnedProviderUids: [LDAP.uid],
    });

    const admins = await db.inTransaction(guard.loadAdmins);

    expect(admins.map((a) => a.id).sort()).toEqual([admin.id, bare.id].sort());
    expect(admins.find((a) => a.id === admin.id)!.Identities).toEqual([
      {
        id: expect.any(Number),
        kind: "local",
        providerUid: null,
        secret: SECRET,
        placeholder: false,
        pinnedProviderUids: [],
      },
    ]);
    expect(admins.find((a) => a.id === bare.id)!.Identities[0]).toMatchObject({
      placeholder: true,
      pinnedProviderUids: [LDAP.uid],
    });
  });

  test("an Admin with no Identity is returned with an empty list", async () => {
    const admin = await db.addUser({ UserRoleId: ADMIN });
    expect(await db.inTransaction(guard.loadAdmins)).toEqual([
      { id: admin.id, UserRoleId: ADMIN, Identities: [] },
    ]);
  });

  test("sees a change made earlier in the same transaction", async () => {
    const user = await db.addUser();
    await db.Identity.create({ UserId: user.id, kind: "local", secret: SECRET });
    const admins = await db.inTransaction(async (transaction) => {
      await user.update({ UserRoleId: ADMIN }, { transaction });
      return guard.loadAdmins(transaction);
    });
    expect(admins.map((a) => a.id)).toEqual([user.id]);
  });
});

describe("changeLocksOut", () => {
  test("disabling the provider of the only working Admin locks out", async () => {
    await oidcAdmin();
    const disabled = authConfig([{ ...OIDC, enable: false }]);
    expect(await locksOut({ type: "signInSettingsSaved", config: disabled })).toBe(true);
  });

  test("deleting that provider locks out, also when one with a new identifier replaces it", async () => {
    await oidcAdmin();
    expect(await locksOut({ type: "signInSettingsSaved", config: authConfig([]) })).toBe(true);
    const replaced = authConfig([{ kind: "oidc", uid: "uid-oidc-new" }], false);
    expect(await locksOut({ type: "signInSettingsSaved", config: replaced })).toBe(true);
  });

  test("deleting the last provider leaves an Admin with a password through the Local fallback", async () => {
    await oidcAdmin();
    await localAdmin();
    const stored = authConfig([OIDC], false);
    const nothingEnabled = authConfig([], false);
    expect(await locksOut({ type: "signInSettingsSaved", config: nothingEnabled }, stored)).toBe(
      false,
    );
  });

  test("switching Local sign-in off locks out when the only working Admin signs in with a password", async () => {
    await localAdmin();
    const localOff = authConfig([OIDC], false);
    expect(await locksOut({ type: "signInSettingsSaved", config: localOff })).toBe(true);
  });

  test("a settings change is allowed while another Admin keeps a working Identity", async () => {
    await oidcAdmin();
    await localAdmin();
    const disabled = authConfig([{ ...OIDC, enable: false }]);
    expect(await locksOut({ type: "signInSettingsSaved", config: disabled })).toBe(false);
  });

  test("an unbound placeholder counts through an enabled provider in its pin", async () => {
    const admin = await db.addUser({ UserRoleId: ADMIN });
    await db.Identity.create({
      UserId: admin.id,
      kind: "ldap",
      placeholder: true,
      placeholderEmail: admin.email,
      pinnedProviderUids: [LDAP.uid, "uid-ldap-2"],
    });
    const stored = authConfig([LDAP, { kind: "ldap", uid: "uid-ldap-2" }]);
    const oneLeft = authConfig([{ kind: "ldap", uid: "uid-ldap-2" }]);
    const noneLeft = authConfig([OIDC]);
    expect(await locksOut({ type: "signInSettingsSaved", config: oneLeft }, stored)).toBe(false);
    expect(await locksOut({ type: "signInSettingsSaved", config: noneLeft }, stored)).toBe(true);
  });

  test("changing the directory identifier of an LDAP provider strands the Admins bound through it", async () => {
    const admin = await db.addUser({ UserRoleId: ADMIN });
    await db.Identity.create({
      UserId: admin.id,
      kind: "ldap",
      providerUid: LDAP.uid,
      externalKey: "entry-uuid-1",
    });
    const stored = authConfig([LDAP], false);
    const withLdap = (settings: Record<string, string>) => {
      const config = authConfig([LDAP], false);
      Object.assign(config.ldap![0]!, settings);
      return { type: "signInSettingsSaved" as const, config };
    };

    expect(await locksOut(withLdap({ keyAttribute: "uid" }), stored)).toBe(true);
    expect(await locksOut(withLdap({ template: "msad" }), stored)).toBe(true);
    expect(await locksOut(withLdap({ keyAttribute: "entryUUID" }), stored)).toBe(false);
    expect(await locksOut(withLdap({ keyAttribute: " ENTRYUUID " }), stored)).toBe(false);
  });

  test("a new directory identifier is allowed while another Admin sign-in still works", async () => {
    const bound = await db.addUser({ UserRoleId: ADMIN });
    await db.Identity.create({
      UserId: bound.id,
      kind: "ldap",
      providerUid: LDAP.uid,
      externalKey: "entry-uuid-1",
    });
    const pinned = await db.addUser({ UserRoleId: ADMIN });
    await db.Identity.create({
      UserId: pinned.id,
      kind: "ldap",
      placeholder: true,
      placeholderEmail: pinned.email,
      pinnedProviderUids: [LDAP.uid],
    });
    const stored = authConfig([LDAP], false);
    const rekeyed = authConfig([LDAP], false);
    Object.assign(rekeyed.ldap![0]!, { keyAttribute: "uid" });

    expect(await locksOut({ type: "signInSettingsSaved", config: rekeyed }, stored)).toBe(false);
  });

  test("lowering the role of the last working Admin locks out", async () => {
    const { admin } = await oidcAdmin();
    expect(await locksOut({ type: "roleLowered", userId: admin.id })).toBe(true);
  });

  test("lowering a role is allowed while another working Admin remains", async () => {
    const { admin } = await oidcAdmin();
    await localAdmin();
    expect(await locksOut({ type: "roleLowered", userId: admin.id })).toBe(false);
  });

  test("an Admin whose only Identity does not work is not the one who remains", async () => {
    const { admin } = await oidcAdmin();
    const other = await db.addUser({ UserRoleId: ADMIN });
    await db.Identity.create({ UserId: other.id, kind: "local", secret: null });
    expect(await locksOut({ type: "roleLowered", userId: admin.id })).toBe(true);
    expect(await locksOut({ type: "roleLowered", userId: other.id })).toBe(false);
  });

  test("deleting the account of the last working Admin locks out", async () => {
    const { admin } = await localAdmin();
    const user = await db.addUser();
    expect(await locksOut({ type: "accountDeleted", userId: admin.id })).toBe(true);
    expect(await locksOut({ type: "accountDeleted", userId: user.id })).toBe(false);
  });

  test("removing the only working Identity of the last working Admin locks out", async () => {
    const { admin, identity } = await oidcAdmin();
    const local = await db.Identity.create({ UserId: admin.id, kind: "local", secret: SECRET });
    const localOff = authConfig([OIDC], false);
    expect(await locksOut({ type: "identityRemoved", identityId: identity.id }, localOff)).toBe(
      true,
    );
    expect(await locksOut({ type: "identityRemoved", identityId: local.id }, localOff)).toBe(false);
    expect(await locksOut({ type: "identityRemoved", identityId: identity.id })).toBe(false);
  });

  test("nothing is refused when no Admin can sign in to begin with", async () => {
    const { admin } = await oidcAdmin();
    const stored = authConfig([{ ...OIDC, enable: false }, LDAP]);
    expect(await locksOut({ type: "roleLowered", userId: admin.id }, stored)).toBe(false);
    expect(
      await locksOut({ type: "signInSettingsSaved", config: authConfig([LDAP]) }, stored),
    ).toBe(false);
  });
});

describe("removesLastWorkingIdentity", () => {
  const removesLast = (identityId: number, config = authConfig([OIDC])) =>
    db.inTransaction((transaction) =>
      guard.removesLastWorkingIdentity(identityId, config, transaction),
    );

  test("is true for the one working Identity of an account, Admin or not", async () => {
    const user = await db.addUser();
    const bound = await db.Identity.create({
      UserId: user.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-1",
    });
    const cleared = await db.Identity.create({ UserId: user.id, kind: "local", secret: null });
    expect(await removesLast(bound.id)).toBe(true);
    expect(await removesLast(cleared.id)).toBe(false);
  });

  test("is false while the account holds a second working Identity", async () => {
    const { admin, identity } = await oidcAdmin();
    const local = await db.Identity.create({ UserId: admin.id, kind: "local", secret: SECRET });
    expect(await removesLast(identity.id)).toBe(false);
    expect(await removesLast(local.id)).toBe(false);
    expect(await removesLast(identity.id, authConfig([OIDC], false))).toBe(true);
  });

  test("does not count the Identities of other accounts", async () => {
    const { identity } = await oidcAdmin();
    await localAdmin();
    expect(await removesLast(identity.id)).toBe(true);
  });

  test("is false for an Identity that does not exist", async () => {
    expect(await removesLast(999_999)).toBe(false);
  });
});
