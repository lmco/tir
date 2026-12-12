import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { ADMIN, authConfig, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

type RemovalModule = typeof import("../../../server/auth/identityRemoval");

const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };
const LDAP = { kind: "ldap" as const, uid: "uid-ldap" };
const CONFIG = authConfig([OIDC, LDAP]);
const SECRET = "$pbkdf2-sha256$i=600000,pepper=hmac-sha256$c2FsdA$aGFzaA";

let db: IdentityDb;
let removal: RemovalModule;

beforeAll(async () => {
  db = await openIdentityDb();
  removal = await import("../../../server/auth/identityRemoval");
});

beforeEach(() => db.clear());

afterAll(() => db.close());

const local = (UserId: number) => db.Identity.create({ UserId, kind: "local", secret: SECRET });
const bound = (
  UserId: number,
  providerUid = OIDC.uid,
  externalKey = `key-${UserId}-${providerUid}`,
) => db.Identity.create({ UserId, kind: "oidc", providerUid, externalKey });
const placeholder = (UserId: number, email: string, fields: Record<string, unknown> = {}) =>
  db.Identity.create({
    UserId,
    kind: "oidc",
    placeholder: true,
    placeholderEmail: email,
    pinnedProviderUids: [OIDC.uid],
    ...fields,
  });

const asSelf = (userId: number) => ({ userId, asAdmin: false });
const asAdmin = (userId: number) => ({ userId, asAdmin: true });
const ownerOf = async (identityId: number) =>
  (await db.Identity.findByPk(identityId, { attributes: ["UserId"] }))!.UserId;
const remove = async (
  by: { userId: number; asAdmin: boolean },
  identityId: number,
  config = CONFIG,
) => {
  const target = { userId: await ownerOf(identityId), identityId };
  return db.inTransaction((t) => removal.removeIdentity(by, target, config, t));
};
const removeFrom = (by: { userId: number; asAdmin: boolean }, userId: number, identityId: number) =>
  db.inTransaction((t) => removal.removeIdentity(by, { userId, identityId }, CONFIG, t));
const still = (identityId: number) => db.Identity.count({ where: { id: identityId } });

describe("removeIdentity by the account's own person", () => {
  test("removes one of two working Identities and reports what it removed", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    await local(ann.id);
    const sso = await bound(ann.id);

    const result = await remove(asSelf(ann.id), sso.id);

    expect(result).toEqual({
      outcome: "removed",
      identity: {
        id: sso.id,
        UserId: ann.id,
        kind: "oidc",
        providerUids: [OIDC.uid],
        placeholder: false,
        placeholderEmail: null,
        bound: true,
      },
    });
    expect(await still(sso.id)).toBe(0);
  });

  test("refuses the last working Identity", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    const password = await local(ann.id);
    await bound(ann.id, "uid-deleted");

    expect(await remove(asSelf(ann.id), password.id)).toEqual({
      outcome: "refused",
      reason: "lastWorkingIdentity",
      UserId: ann.id,
    });
    expect(await still(password.id)).toBe(1);
  });

  test("judges working by the stored configuration: a disabled provider does not count", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    const password = await local(ann.id);
    await bound(ann.id, LDAP.uid);
    const ldapOff = authConfig([OIDC, { ...LDAP, enable: false }]);
    expect(await remove(asSelf(ann.id), password.id, ldapOff)).toMatchObject({
      reason: "lastWorkingIdentity",
    });
    expect(await remove(asSelf(ann.id), password.id, CONFIG)).toMatchObject({
      outcome: "removed",
    });
  });

  test("refuses one that began as a placeholder, bound or not", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    await local(ann.id);
    const unbound = await placeholder(ann.id, "ann@test");
    const wasPlaceholder = await placeholder(ann.id, "ann@test", {
      providerUid: OIDC.uid,
      externalKey: "sub-ann",
    });

    expect(await remove(asSelf(ann.id), unbound.id)).toMatchObject({
      reason: "beganAsPlaceholder",
    });
    expect(await remove(asSelf(ann.id), wasPlaceholder.id)).toMatchObject({
      reason: "beganAsPlaceholder",
    });
  });

  test("refuses another account's Identity", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    const bob = await db.addUser({ email: "bob@test" });
    await local(bob.id);
    const bobs = await bound(bob.id);
    expect(await remove(asSelf(ann.id), bobs.id)).toMatchObject({ reason: "notOwnIdentity" });
    expect(await still(bobs.id)).toBe(1);
  });

  test("an unknown Identity is not found", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    expect(await removeFrom(asSelf(ann.id), ann.id, 4242)).toEqual({
      outcome: "refused",
      reason: "notFound",
      UserId: ann.id,
    });
  });

  test("an Identity of another account than the one named is not found", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    const bob = await db.addUser({ email: "bob@test" });
    await local(ann.id);
    await local(bob.id);
    const bobs = await bound(bob.id);
    expect(await removeFrom(asAdmin(ann.id), ann.id, bobs.id)).toMatchObject({
      reason: "notFound",
    });
    expect(await still(bobs.id)).toBe(1);
  });
});

describe("removeIdentity by an Admin", () => {
  test("removes a placeholder from another account, an Admin's included", async () => {
    const me = await db.addUser({ email: "me@test", UserRoleId: ADMIN });
    await local(me.id);
    const other = await db.addUser({ email: "other@test", UserRoleId: ADMIN });
    await local(other.id);
    const theirs = await placeholder(other.id, "other@test");

    expect(await remove(asAdmin(me.id), theirs.id)).toMatchObject({
      outcome: "removed",
      identity: { placeholder: true, placeholderEmail: "other@test", bound: false },
    });
  });

  test("refuses a placeholder on the Admin's own account, bound or not", async () => {
    const me = await db.addUser({ email: "me@test", UserRoleId: ADMIN });
    await local(me.id);
    const mine = await placeholder(me.id, "me@test");
    expect(await remove(asAdmin(me.id), mine.id)).toMatchObject({ reason: "ownPlaceholder" });
  });

  test("removes an Admin's own Identity that did not begin as a placeholder", async () => {
    const me = await db.addUser({ email: "me@test", UserRoleId: ADMIN });
    await local(me.id);
    const sso = await bound(me.id);
    expect(await remove(asAdmin(me.id), sso.id)).toMatchObject({ outcome: "removed" });
  });

  test("refuses an account's last working Identity", async () => {
    const me = await db.addUser({ email: "me@test", UserRoleId: ADMIN });
    await local(me.id);
    const bob = await db.addUser({ email: "bob@test" });
    const only = await bound(bob.id);
    expect(await remove(asAdmin(me.id), only.id)).toMatchObject({
      reason: "lastWorkingIdentity",
      UserId: bob.id,
    });
  });

  test("refuses the only working login of the last Admin who can sign in", async () => {
    const me = await db.addUser({ email: "me@test", UserRoleId: ADMIN });
    const mine = await local(me.id);
    await bound(me.id, "uid-deleted");
    const bob = await db.addUser({ email: "bob@test", UserRoleId: ADMIN });
    await bound(bob.id, "uid-deleted");

    expect(await remove(asAdmin(me.id), mine.id)).toMatchObject({ outcome: "refused" });
    expect(await still(mine.id)).toBe(1);
  });

  test("removes an Identity at a deleted provider from any account", async () => {
    const me = await db.addUser({ email: "me@test", UserRoleId: ADMIN });
    await local(me.id);
    const bob = await db.addUser({ email: "bob@test" });
    await local(bob.id);
    const stale = await bound(bob.id, "uid-deleted");
    expect(await remove(asAdmin(me.id), stale.id)).toMatchObject({ outcome: "removed" });
  });

  test("removing a placeholder releases its address for another account", async () => {
    const me = await db.addUser({ email: "me@test", UserRoleId: ADMIN });
    await local(me.id);
    const bob = await db.addUser({ email: "bob@test" });
    await local(bob.id);
    const held = await placeholder(bob.id, "shared@test");
    await remove(asAdmin(me.id), held.id);
    const { addressRefusal } = await import("../../../server/auth/accountCreation");
    expect(await db.inTransaction((t) => addressRefusal("shared@test", t, me.id))).toBeNull();
  });
});
