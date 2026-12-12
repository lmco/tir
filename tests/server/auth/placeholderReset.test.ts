import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { isWorkingIdentity, signInAvailability } from "../../../server/auth/identityGuard";
import {
  ADMIN,
  USER,
  authConfig,
  openIdentityDb,
  previewedBind,
  type IdentityDb,
} from "../helpers/identityDb";

type ResetModule = typeof import("../../../server/auth/placeholderReset");
type ExternalLoginModule = typeof import("../../../server/auth/externalLogin");
type LocalLoginModule = typeof import("../../../server/auth/localLogin");
type Profile = import("../../../server/auth/externalLogin").ExternalLoginProfile;
type User = import("../../../db/models").User;

const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };
const LDAP = { kind: "ldap" as const, uid: "uid-ldap" };
const CONFIG = authConfig([OIDC, LDAP]);
const SECRET_KEY = "unit-test-pepper";
const PASSWORD = "Correct-Horse-1!";
const SECRET = "$pbkdf2-sha256$i=600000,pepper=hmac-sha256$c2FsdA$aGFzaA";

const BOUND_AT = "2026-12-10T15:00:00.000Z";
const BEFORE = "2026-12-10T14:00:00.000Z";
const SINCE = "2026-12-10T16:00:00.000Z";
const SINCE_IN_DENVER_TEXT_SORTS_BEFORE = "2026-12-10T09:30:00.000-07:00";
const BEFORE_IN_BERLIN_TEXT_SORTS_AFTER = "2026-12-10T16:30:00.000+02:00";
const LATER = "2026-12-31T00:00:00.000Z";

let db: IdentityDb;
let reset: ResetModule;
let externalLogin: ExternalLoginModule;
let localLogin: LocalLoginModule;

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addAuditAndSessionTables();
  await db.addConnectTables();
  await db.addTokenTable();
  reset = await import("../../../server/auth/placeholderReset");
  externalLogin = await import("../../../server/auth/externalLogin");
  localLogin = await import("../../../server/auth/localLogin");
});

beforeEach(async () => {
  await db.Token.destroy({ where: {} });
  await db.PendingConnect.destroy({ where: {} });
  await db.ConnectIntent.destroy({ where: {} });
  await db.clearAuditAndSessions();
  await db.clear();
});

afterAll(() => db.close());

const wronglyBoundPlaceholder = (user: User, fields: Record<string, unknown> = {}) =>
  db.Identity.create({
    UserId: user.id,
    kind: "oidc",
    placeholder: true,
    placeholderEmail: user.email,
    pinnedProviderUids: [OIDC.uid],
    providerUid: OIDC.uid,
    externalKey: "sub-wrong-person",
    boundAt: BOUND_AT,
    claimName: "Wrong Person",
    claimGroups: ["wrong-group"],
    grantedRoleId: USER,
    lastLogin: SINCE,
    ...fields,
  });

const connectedAt = async (user: User, creationDate: string, externalKey: string) => {
  const identity = await db.Identity.create({
    UserId: user.id,
    kind: "ldap",
    providerUid: LDAP.uid,
    externalKey,
    boundAt: creationDate,
  });
  await identity.update({ creationDate });
  return identity;
};

const localAt = async (user: User, creationDate: string, passwordChangedAt: string | null) => {
  const identity = await db.Identity.create({
    UserId: user.id,
    kind: "local",
    secret: SECRET,
    passwordChangedAt,
  });
  await identity.update({ creationDate });
  return identity;
};

let nextToken = 0;
const tokenAt = (user: User, creationDate: string) => {
  nextToken++;
  return db.Token.create({
    UserId: user.id,
    name: `token ${nextToken}`,
    prefix: `tir_${nextToken}`,
    tokenHash: `hash-${nextToken}`,
    expiresAt: LATER,
    creationDate,
    lastUpdate: creationDate,
  });
};

const sessionOf = (user: User, id = `session-${user.id}`) =>
  db.Session.create({ id, UserId: user.id, expiresAt: LATER, authMethod: "oidc" });

const pendingFor = (user: User, id: string, purpose: "signIn" | "profile" = "signIn") =>
  db.PendingConnect.create({
    id,
    UserId: user.id,
    purpose,
    kind: "oidc",
    providerUid: OIDC.uid,
    externalKey: `sub-${id}`,
    email: user.email,
    expiresAt: LATER,
  });

const intentFor = (user: User, id: string) =>
  db.ConnectIntent.create({
    id,
    UserId: user.id,
    sessionHash: "a".repeat(64),
    providerKey: OIDC.uid,
    expiresAt: LATER,
  });

const request = (user: User, identityId: number, keep: number[] = []) => ({
  userId: user.id,
  identityId,
  keep,
});

const runReset = async (user: User, identityId: number, keep: number[] = [], config = CONFIG) => {
  const previewed = await previewedBind(db, identityId);
  return db.inTransaction((t) =>
    reset.resetPlaceholder({ ...request(user, identityId, keep), previewed }, config, t),
  );
};

const runPreview = (user: User, identityId: number, keep: number[] = [], config = CONFIG) =>
  db.inTransaction((t) => reset.previewReset(request(user, identityId, keep), config, t));

const oidcLogin = (fields: Partial<Profile> = {}): Profile => ({
  kind: "oidc",
  providerUid: OIDC.uid,
  externalKey: "sub-wrong-person",
  email: "ann@test",
  firstName: "Ann",
  lastName: "Example",
  ...fields,
});

const signInExternal = (login: Profile) =>
  db.inTransaction((t) =>
    externalLogin.signInExternal(
      login,
      {
        requireVerifiedEmail: true,
        createAccounts: true,
        available: signInAvailability(CONFIG),
        underLockoutGuardLock: true,
      },
      t,
    ),
  );

async function snapshot() {
  const plain = async (model: any) =>
    (await model.findAll({ order: [["id", "ASC"]] })).map((row: any) => row.get({ plain: true }));
  return {
    identities: await plain(db.Identity),
    tokens: await plain(db.Token),
    sessions: await plain(db.Session),
    pending: await plain(db.PendingConnect),
    intents: await plain(db.ConnectIntent),
    users: await plain(db.User),
  };
}

async function wrongBindScene() {
  const ann = await db.addUser({ email: "ann@test" });
  const placeholder = await wronglyBoundPlaceholder(ann);
  const olderLocal = await localAt(ann, BEFORE, BEFORE);
  const added = await connectedAt(ann, SINCE, "uid=wrong-second");
  const addedToKeep = await connectedAt(ann, SINCE, "uid=kept");
  const olderToken = await tokenAt(ann, BEFORE);
  const newerToken = await tokenAt(ann, SINCE);
  await sessionOf(ann);
  await pendingFor(ann, "held-for-ann");
  await pendingFor(ann, "profile-hold-of-ann", "profile");
  await intentFor(ann, "intent-of-ann");
  return { ann, placeholder, olderLocal, added, addedToKeep, olderToken, newerToken };
}

describe("previewReset", () => {
  test("states what the reset will do and writes nothing", async () => {
    const scene = await wrongBindScene();
    const before = await snapshot();

    const preview = await runPreview(scene.ann, scene.placeholder.id, [scene.addedToKeep.id]);

    expect(preview.outcome).toBe("reset");
    if (preview.outcome !== "reset") return;
    expect(preview.summary).toMatchObject({
      userId: scene.ann.id,
      identityId: scene.placeholder.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-wrong-person",
      boundAt: BOUND_AT,
      placeholderEmail: "ann@test",
      pinnedProviderUids: [OIDC.uid],
      sessionsEnded: 1,
      pendingConnectsDropped: 2,
      connectIntentsDropped: 1,
      workingSignInAfter: true,
    });
    expect(preview.summary.removed.map((i) => i.id)).toEqual([scene.added.id]);
    expect(preview.summary.kept.map((i) => i.id)).toEqual([scene.addedToKeep.id]);
    expect(preview.summary.passwordsCleared).toEqual([]);
    expect(preview.summary.tokensRevoked).toEqual([
      expect.objectContaining({ id: scene.newerToken.id, name: scene.newerToken.name }),
    ]);
    expect(await snapshot()).toEqual(before);
  });

  test("refuses what the reset would refuse, without writing", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    const local = await localAt(ann, BEFORE, BEFORE);
    const before = await snapshot();
    expect(await runPreview(ann, local.id)).toEqual({
      outcome: "refused",
      reason: "notPlaceholder",
    });
    expect(await snapshot()).toEqual(before);
  });
});

describe("resetPlaceholder", () => {
  test("unbinds the placeholder, clears its claims and remembers the cleared pair", async () => {
    const { ann, placeholder } = await wrongBindScene();

    const result = await runReset(ann, placeholder.id);

    expect(result.outcome).toBe("reset");
    const stored = await db.Identity.findByPk(placeholder.id, { rejectOnEmpty: true });
    expect(stored).toMatchObject({
      placeholder: true,
      placeholderEmail: "ann@test",
      pinnedProviderUids: [OIDC.uid],
      providerUid: null,
      externalKey: null,
      boundAt: null,
      claimName: null,
      claimGroups: [],
      grantedRoleId: null,
      lastLogin: null,
      rejectedKeys: [{ providerUid: OIDC.uid, externalKey: "sub-wrong-person" }],
    });
  });

  test("removes sign-ins added since the bind except the kept ones, and keeps older ones", async () => {
    const scene = await wrongBindScene();

    await runReset(scene.ann, scene.placeholder.id, [scene.addedToKeep.id]);

    const remaining = await db.Identity.findAll({
      where: { UserId: scene.ann.id },
      order: [["id", "ASC"]],
    });
    expect(remaining.map((i) => i.id)).toEqual([
      scene.placeholder.id,
      scene.olderLocal.id,
      scene.addedToKeep.id,
    ]);
  });

  test("keeps a password sign-in added since the bind without its password", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    const placeholder = await wronglyBoundPlaceholder(ann);
    const local = await localAt(ann, SINCE, SINCE);

    await runReset(ann, placeholder.id);

    const stored = await db.Identity.findByPk(local.id, { rejectOnEmpty: true });
    expect(stored).toMatchObject({ kind: "local", secret: null, passwordChangedAt: null });
  });

  test("clears an older password changed since the bind and leaves one set before alone", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    const annPlaceholder = await wronglyBoundPlaceholder(ann);
    const changed = await localAt(ann, BEFORE, SINCE_IN_DENVER_TEXT_SORTS_BEFORE);
    const bob = await db.addUser({ email: "bob@test" });
    const bobPlaceholder = await wronglyBoundPlaceholder(bob, { externalKey: "sub-other" });
    const untouched = await localAt(bob, BEFORE, BEFORE_IN_BERLIN_TEXT_SORTS_AFTER);

    await runReset(ann, annPlaceholder.id);
    await runReset(bob, bobPlaceholder.id);

    expect((await db.Identity.findByPk(changed.id))!.secret).toBeNull();
    expect((await db.Identity.findByPk(untouched.id))!.secret).toBe(SECRET);
  });

  test("deletes tokens created since the bind, judged by instant, and keeps older ones", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    const placeholder = await wronglyBoundPlaceholder(ann);
    const older = await tokenAt(ann, BEFORE_IN_BERLIN_TEXT_SORTS_AFTER);
    await tokenAt(ann, SINCE_IN_DENVER_TEXT_SORTS_BEFORE);
    const other = await db.addUser({ email: "other@test" });
    const othersNewToken = await tokenAt(other, SINCE);

    await runReset(ann, placeholder.id);

    const left = await db.Token.findAll({ order: [["id", "ASC"]] });
    expect(left.map((t) => t.id)).toEqual([older.id, othersNewToken.id]);
  });

  test("ends the account's sessions and drops its held connects, and no other account's", async () => {
    const scene = await wrongBindScene();
    const other = await db.addUser({ email: "other@test" });
    await sessionOf(other);
    await pendingFor(other, "held-for-other");
    await intentFor(other, "intent-of-other");

    await runReset(scene.ann, scene.placeholder.id);

    expect((await db.Session.findAll()).map((s) => s.UserId)).toEqual([other.id]);
    expect((await db.PendingConnect.findAll()).map((p) => p.id)).toEqual(["held-for-other"]);
    expect((await db.ConnectIntent.findAll()).map((i) => i.id)).toEqual(["intent-of-other"]);
  });

  test("leaves the account's role alone", async () => {
    const ann = await db.addUser({ email: "ann@test", UserRoleId: USER });
    const placeholder = await wronglyBoundPlaceholder(ann, { grantedRoleId: ADMIN });

    await runReset(ann, placeholder.id);

    expect((await db.User.findByPk(ann.id))!.UserRoleId).toBe(USER);
  });

  test("returns a summary of what it did", async () => {
    const scene = await wrongBindScene();

    const result = await runReset(scene.ann, scene.placeholder.id);

    if (result.outcome !== "reset") throw new Error("refused");
    expect(result.summary.removed.map((i) => i.externalKey)).toEqual([
      "uid=wrong-second",
      "uid=kept",
    ]);
    expect(result.summary.tokensRevoked.map((t) => t.id)).toEqual([scene.newerToken.id]);
    expect(result.summary.sessionsEnded).toBe(1);
  });

  test("refuses, and writes nothing, the only Admin's own reset at an enabled provider", async () => {
    const admin = await db.addUser({ email: "admin@test", UserRoleId: ADMIN });
    const placeholder = await wronglyBoundPlaceholder(admin);
    await sessionOf(admin);
    const before = await snapshot();

    expect(await runReset(admin, placeholder.id)).toEqual({
      outcome: "refused",
      reason: "lockoutGuard",
      keepable: [],
    });
    expect(await snapshot()).toEqual(before);
  });

  test("refuses, and writes nothing, when no Admin could sign in afterwards", async () => {
    const admin = await db.addUser({ email: "admin@test", UserRoleId: ADMIN });
    const placeholder = await wronglyBoundPlaceholder(admin, {
      pinnedProviderUids: ["uid-deleted"],
    });
    await localAt(admin, BEFORE, SINCE);
    await sessionOf(admin);
    const before = await snapshot();

    expect(await runReset(admin, placeholder.id)).toEqual({
      outcome: "refused",
      reason: "lockoutGuard",
      keepable: [],
    });
    expect(await snapshot()).toEqual(before);
  });
});

describe("after a reset", () => {
  test("the cleared key no longer binds, and the right person's login binds", async () => {
    const { ann, placeholder } = await wrongBindScene();
    await runReset(ann, placeholder.id);

    expect(await signInExternal(oidcLogin())).toEqual({
      outcome: "connectRequired",
      userId: ann.id,
    });
    const right = await signInExternal(oidcLogin({ externalKey: "sub-ann" }));
    expect(right).toMatchObject({ outcome: "bind", user: { id: ann.id } });
    expect((await db.Identity.findByPk(placeholder.id))!.externalKey).toBe("sub-ann");
  });

  test("a password the reset cleared does not sign in and does not count as working", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    const placeholder = await wronglyBoundPlaceholder(ann, { pinnedProviderUids: ["uid-gone"] });
    await db.inTransaction((t) => localLogin.setLocalPassword(ann.id, PASSWORD, SECRET_KEY, t));
    const local = await db.Identity.findOne({ where: { UserId: ann.id, kind: "local" } });
    await local!.update({ creationDate: SINCE, passwordChangedAt: SINCE });

    await runReset(ann, placeholder.id);

    const login = await db.inTransaction((t) =>
      localLogin.signInLocal(
        { email: "ann@test", password: PASSWORD },
        { secretKey: SECRET_KEY, available: signInAvailability(CONFIG) },
        t,
      ),
    );
    expect(login).toMatchObject({ outcome: "refused", reason: "noPassword" });
    const stored = await db.Identity.findByPk(local!.id, { rejectOnEmpty: true });
    expect(isWorkingIdentity(stored, signInAvailability(CONFIG))).toBe(false);
  });

  test("a reset confirmed from a preview of the cleared bind is refused once the right person bound it", async () => {
    const { ann, placeholder } = await wrongBindScene();
    const stale = await previewedBind(db, placeholder.id);
    await runReset(ann, placeholder.id);
    await signInExternal(oidcLogin({ externalKey: "sub-ann" }));
    const before = await snapshot();

    const again = await db.inTransaction((t) =>
      reset.resetPlaceholder({ ...request(ann, placeholder.id), previewed: stale }, CONFIG, t),
    );

    expect(again).toEqual({ outcome: "refused", reason: "changedSincePreview" });
    expect(await snapshot()).toEqual(before);
    expect((await db.Identity.findByPk(placeholder.id))!.externalKey).toBe("sub-ann");
  });

  test("a second reset of the same placeholder is refused because it is unbound", async () => {
    const { ann, placeholder } = await wrongBindScene();
    await runReset(ann, placeholder.id);
    expect(await runPreview(ann, placeholder.id)).toEqual({
      outcome: "refused",
      reason: "notBound",
    });
    expect(await runReset(ann, placeholder.id)).toEqual({
      outcome: "refused",
      reason: "changedSincePreview",
    });
  });
});
