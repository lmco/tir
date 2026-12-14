import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { verifyLocalSecret } from "../../../server/auth/localSecret";
import {
  ADMIN,
  USER,
  UTC_ISO,
  authConfig,
  meetAtProviderCheck,
  openIdentityDb,
  type IdentityDb,
} from "../helpers/identityDb";

type AccountCreationModule = typeof import("../../../server/auth/accountCreation");

const SECRET_KEY = "unit-test-pepper";
const OIDC = { kind: "oidc" as const, uid: "uid-oidc" };
const LDAP_OFF = { kind: "ldap" as const, uid: "uid-ldap", enable: false };
const CONFIG = authConfig([OIDC, LDAP_OFF]);
const ANN = {
  firstName: "Ann",
  lastName: "Example",
  email: "ann@test",
  UserRoleId: USER,
  TimezoneId: 1,
};

let db: IdentityDb;
let accounts: AccountCreationModule;

beforeAll(async () => {
  db = await openIdentityDb();
  accounts = await import("../../../server/auth/accountCreation");
});

beforeEach(() => db.clear());

afterAll(() => db.close());

const withPlaceholder = (
  account = ANN,
  placeholder = { providerUid: OIDC.uid, email: account.email },
) =>
  db.inTransaction((transaction) =>
    accounts.createAccountWithPlaceholder(account, placeholder, CONFIG, transaction),
  );

const withPassword = (account = ANN, password = "Correct-Horse-1!") =>
  db.inTransaction((transaction) =>
    accounts.createAccountWithPassword(account, password, SECRET_KEY, transaction),
  );

const counts = async () => ({
  users: await db.User.count(),
  identities: await db.Identity.count(),
});

const holderOf = async (address: string) => {
  const holder = await db.addUser({ email: "holder@test" });
  await db.Identity.create({
    UserId: holder.id,
    kind: "oidc",
    placeholder: true,
    placeholderEmail: address,
    pinnedProviderUids: [OIDC.uid],
    providerUid: OIDC.uid,
    externalKey: "sub-bound",
  });
  return holder;
};

describe("createAccountWithPlaceholder", () => {
  test("creates the account with one unbound placeholder pinned to the chosen provider", async () => {
    const result = await withPlaceholder({ ...ANN, UserRoleId: ADMIN });

    expect(result).toMatchObject({ outcome: "created" });
    if (result.outcome !== "created") throw new Error("unreachable");
    expect(result.user).toMatchObject({ ...ANN, UserRoleId: ADMIN });
    const identities = await db.Identity.findAll({ where: { UserId: result.user.id } });
    expect(identities).toHaveLength(1);
    expect(identities[0]).toMatchObject({
      id: result.identity.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "ann@test",
      pinnedProviderUids: [OIDC.uid],
      providerUid: null,
      externalKey: null,
      boundAt: null,
      secret: null,
    });
    expect(identities[0].creationDate).toMatch(UTC_ISO);
    expect(identities[0].lastUpdate).toMatch(UTC_ISO);
  });

  test("refuses a provider that is turned off", async () => {
    expect(await withPlaceholder(ANN, { providerUid: LDAP_OFF.uid, email: "ann@test" })).toEqual({
      outcome: "refused",
      reason: "providerDisabled",
    });
    expect(await counts()).toEqual({ users: 0, identities: 0 });
  });

  test("lets the placeholder hold an address other than the account's email", async () => {
    const result = await withPlaceholder(ANN, { providerUid: OIDC.uid, email: "ann@corp.test" });
    expect(result).toMatchObject({
      outcome: "created",
      user: { email: "ann@test" },
      identity: { placeholderEmail: "ann@corp.test" },
    });
  });

  test("refuses a provider that does not exist", async () => {
    expect(await withPlaceholder(ANN, { providerUid: "uid-deleted", email: "ann@test" })).toEqual({
      outcome: "refused",
      reason: "unknownProvider",
    });
    expect(await counts()).toEqual({ users: 0, identities: 0 });
  });

  test("refuses an account email that another account has", async () => {
    await db.addUser({ email: "ann@test" });
    const before = await counts();
    expect(await withPlaceholder(ANN, { providerUid: OIDC.uid, email: "ann@corp.test" })).toEqual({
      outcome: "refused",
      reason: "heldByAnAccount",
      address: "ann@test",
    });
    expect(await counts()).toEqual(before);
  });

  test("refuses an account email that another account's placeholder holds, bound or not", async () => {
    await holderOf("ann@test");
    const before = await counts();
    expect(await withPlaceholder(ANN, { providerUid: OIDC.uid, email: "ann@corp.test" })).toEqual({
      outcome: "refused",
      reason: "heldByAPlaceholder",
      address: "ann@test",
    });
    expect(await counts()).toEqual(before);
  });

  test("refuses a placeholder address that is another account's email or held by its placeholder", async () => {
    await db.addUser({ email: "taken@test" });
    await holderOf("reserved@test");
    const before = await counts();

    expect(await withPlaceholder(ANN, { providerUid: OIDC.uid, email: "taken@test" })).toEqual({
      outcome: "refused",
      reason: "heldByAnAccount",
      address: "taken@test",
    });
    expect(await withPlaceholder(ANN, { providerUid: OIDC.uid, email: "reserved@test" })).toEqual({
      outcome: "refused",
      reason: "heldByAPlaceholder",
      address: "reserved@test",
    });
    expect(await counts()).toEqual(before);
  });

  test("is undone when the caller's transaction rolls back", async () => {
    const failure = new Error("the audit entry could not be written");
    await expect(
      db.inTransaction(async (transaction) => {
        await accounts.createAccountWithPlaceholder(
          ANN,
          { providerUid: OIDC.uid, email: "ann@test" },
          CONFIG,
          transaction,
        );
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await counts()).toEqual({ users: 0, identities: 0 });
  });
});

describe("attachPlaceholder", () => {
  const OAUTH = { kind: "oauth" as const, uid: "uid-oauth" };
  const ATTACH_CONFIG = authConfig([OIDC, LDAP_OFF, OAUTH]);
  const attach = (userId: number, placeholder = { providerUid: OIDC.uid, email: "ann@test" }) =>
    db.inTransaction((transaction) =>
      accounts.attachPlaceholder(userId, placeholder, ATTACH_CONFIG, transaction),
    );
  const identitiesOf = async (userId: number) =>
    (await db.Identity.findAll({ where: { UserId: userId }, order: [["id", "ASC"]] })).map(
      (identity) => identity.get({ plain: true }),
    );

  test("gives an existing account an unbound placeholder pinned to the chosen provider", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    await db.Identity.create({ UserId: ann.id, kind: "local", secret: "phc" });

    const result = await attach(ann.id);

    expect(result).toMatchObject({ outcome: "attached", identity: { kind: "oidc" } });
    const identities = await identitiesOf(ann.id);
    expect(identities).toHaveLength(2);
    expect(identities[1]).toMatchObject({
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "ann@test",
      pinnedProviderUids: [OIDC.uid],
      providerUid: null,
      externalKey: null,
      boundAt: null,
    });
    expect(identities[1]?.creationDate).toMatch(UTC_ISO);
  });

  test("lets the placeholder hold an address other than the account's email", async () => {
    const ann = await db.addUser({ email: "ann@test" });

    expect(await attach(ann.id, { providerUid: OAUTH.uid, email: "ann@corp.test" })).toMatchObject({
      outcome: "attached",
      identity: { kind: "oauth", placeholderEmail: "ann@corp.test" },
    });
  });

  test("refuses a provider that does not exist or is disabled, and writes nothing", async () => {
    const ann = await db.addUser({ email: "ann@test" });

    expect(await attach(ann.id, { providerUid: "uid-deleted", email: "ann@test" })).toEqual({
      outcome: "refused",
      reason: "unknownProvider",
    });
    expect(await attach(ann.id, { providerUid: LDAP_OFF.uid, email: "ann@test" })).toEqual({
      outcome: "refused",
      reason: "providerDisabled",
    });
    expect(await identitiesOf(ann.id)).toEqual([]);
  });

  test("refuses a provider the account already holds a placeholder at, bound or not", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "ann@test",
      pinnedProviderUids: [OIDC.uid],
    });
    const bea = await db.addUser({ email: "bea@test" });
    await db.Identity.create({
      UserId: bea.id,
      kind: "oauth",
      placeholder: true,
      placeholderEmail: "bea@test",
      pinnedProviderUids: [OAUTH.uid],
      providerUid: OAUTH.uid,
      externalKey: "acct-7",
    });

    expect(await attach(ann.id)).toEqual({ outcome: "refused", reason: "providerAlreadyHeld" });
    expect(await attach(bea.id, { providerUid: OAUTH.uid, email: "bea@corp.test" })).toEqual({
      outcome: "refused",
      reason: "providerAlreadyHeld",
    });
  });

  test("refuses a provider the account signed in through at its first login", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      providerUid: OIDC.uid,
      externalKey: "sub-1",
    });

    expect(await attach(ann.id)).toEqual({ outcome: "refused", reason: "providerAlreadyHeld" });
  });

  test("allows a provider a placeholder was pinned to but bound elsewhere", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    await db.Identity.create({
      UserId: ann.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: "ann@test",
      pinnedProviderUids: [OIDC.uid, "uid-oidc-2"],
      providerUid: "uid-oidc-2",
      externalKey: "sub-1",
    });

    expect(await attach(ann.id)).toMatchObject({ outcome: "attached" });
  });

  test("refuses an address another account holds as its email or by a placeholder, bound or not", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    await db.addUser({ email: "taken@test" });
    await holderOf("reserved@test");

    expect(await attach(ann.id, { providerUid: OIDC.uid, email: "taken@test" })).toEqual({
      outcome: "refused",
      reason: "heldByAnAccount",
      address: "taken@test",
    });
    expect(await attach(ann.id, { providerUid: OIDC.uid, email: "reserved@test" })).toEqual({
      outcome: "refused",
      reason: "heldByAPlaceholder",
      address: "reserved@test",
    });
    expect(await identitiesOf(ann.id)).toEqual([]);
  });

  test("allows an address the account's own placeholder at another provider holds", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    await db.Identity.create({
      UserId: ann.id,
      kind: "oauth",
      placeholder: true,
      placeholderEmail: "ann@corp.test",
      pinnedProviderUids: [OAUTH.uid],
    });

    expect(await attach(ann.id, { providerUid: OIDC.uid, email: "ann@corp.test" })).toMatchObject({
      outcome: "attached",
    });
  });
});

describe("two attaches at one provider to one account at once", () => {
  afterEach(() => vi.restoreAllMocks());

  test("attach one placeholder and refuse the other as a provider the account holds", async () => {
    const ann = await db.addUser({ email: "ann@test" });
    meetAtProviderCheck(db);
    const attach = (email: string) =>
      db.inTransaction((transaction) =>
        accounts.attachPlaceholder(ann.id, { providerUid: OIDC.uid, email }, CONFIG, transaction),
      );

    const results = await Promise.allSettled([attach("one@test"), attach("two@test")]);

    const outcomes = results.map((r) =>
      r.status === "fulfilled"
        ? r.value.outcome === "refused"
          ? r.value.reason
          : r.value.outcome
        : "error",
    );
    expect(outcomes.sort()).toEqual(["attached", "providerAlreadyHeld"]);
    expect(await db.Identity.count({ where: { UserId: ann.id } })).toBe(1);
  });
});

describe("createAccountWithPassword", () => {
  test("creates the account with a local Identity that verifies the password", async () => {
    const result = await withPassword();

    expect(result).toMatchObject({ outcome: "created", user: ANN, identity: { kind: "local" } });
    if (result.outcome !== "created") throw new Error("unreachable");
    const identities = await db.Identity.findAll({ where: { UserId: result.user.id } });
    expect(identities).toHaveLength(1);
    expect(verifyLocalSecret("Correct-Horse-1!", identities[0].secret, SECRET_KEY)).toBe(true);
    expect(identities[0].passwordChangedAt).toMatch(UTC_ISO);
  });

  test("refuses an email that an account or another account's placeholder holds", async () => {
    await db.addUser({ email: "taken@test" });
    await holderOf("reserved@test");
    const before = await counts();

    expect(await withPassword({ ...ANN, email: "taken@test" })).toEqual({
      outcome: "refused",
      reason: "heldByAnAccount",
      address: "taken@test",
    });
    expect(await withPassword({ ...ANN, email: "reserved@test" })).toEqual({
      outcome: "refused",
      reason: "heldByAPlaceholder",
      address: "reserved@test",
    });
    expect(await counts()).toEqual(before);
  });
});

describe("addressRefusal", () => {
  const refusal = (address: string, exceptUserId?: number) =>
    db.inTransaction((transaction) => accounts.addressRefusal(address, transaction, exceptUserId));

  test("is null for an address nobody holds, and compares in exact letter case", async () => {
    await db.addUser({ email: "Ann@test" });
    expect(await refusal("free@test")).toBeNull();
    expect(await refusal("ann@test")).toBeNull();
    expect(await refusal("Ann@test")).toBe("heldByAnAccount");
  });

  test("lets an account keep its own email and an address its own placeholder holds", async () => {
    const holder = await holderOf("reserved@test");
    const other = await db.addUser({ email: "other@test" });

    expect(await refusal("holder@test", holder.id)).toBeNull();
    expect(await refusal("reserved@test", holder.id)).toBeNull();
    expect(await refusal("holder@test", other.id)).toBe("heldByAnAccount");
    expect(await refusal("reserved@test", other.id)).toBe("heldByAPlaceholder");
  });

  test("does not count an address on an Identity that is not a placeholder", async () => {
    const user = await db.addUser({ email: "user@test" });
    await db.Identity.create({
      UserId: user.id,
      kind: "oidc",
      placeholder: false,
      placeholderEmail: "stray@test",
    });
    expect(await refusal("stray@test")).toBeNull();
  });
});
