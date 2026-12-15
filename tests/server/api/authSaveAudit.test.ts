import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createError } from "h3";
import { hashLocalSecret } from "../../../server/auth/localSecret";
import { ADMIN as ADMIN_ROLE, openIdentityDb, type IdentityDb } from "../helpers/identityDb";

vi.hoisted(() => {
  Object.assign(globalThis, {
    defineEventHandler: (handler: unknown) => handler,
    readBody: (event: any) => Promise.resolve(event.body),
  });
});

vi.mock("../../../server/audit/settings", () => ({
  auditSettings: () => ({ failurePolicy: "strict", trustedProxyDepth: 0, problems: [] }),
}));
vi.mock("~/server/auth/authServiceManager", () => ({
  getAuthServiceManager: () => ({ reload: () => Promise.resolve() }),
}));

const CLIENT_SECRET = "keycloak-client-secret-value";
const BIND_PASSWORD = "GoodNewsEveryone";
const ADMIN = { id: 0, email: "admin@example.com" };

let db: IdentityDb;
let saveAuthSettings: any;
let setAuditActor: typeof import("../../../server/audit/audit").setAuditActor;
let auditLogger: typeof import("../../../server/audit/auditLogger").auditLogger;
let loadAuthConfig: typeof import("../../../server/utils/config/authConfig").loadAuthConfig;
let TirConfig: typeof import("../../../db/models/tirConfig").TirConfig;
let AuditLog: typeof import("../../../db/models").AuditLog;

beforeAll(async () => {
  db = await openIdentityDb();
  await db.addAuditAndSessionTables();
  ({ AuditLog } = await import("../../../db/models"));
  ({ TirConfig } = await import("../../../db/models/tirConfig"));
  ({ setAuditActor } = await import("../../../server/audit/audit"));
  ({ auditLogger } = await import("../../../server/audit/auditLogger"));
  ({ loadAuthConfig } = await import("../../../server/utils/config/authConfig"));
  saveAuthSettings = (await import("../../../server/api/config/authSave.post")).default;
  const admin = await db.addUser({ email: ADMIN.email, UserRoleId: ADMIN_ROLE });
  ADMIN.id = admin.id;
  await db.Identity.create({
    UserId: admin.id,
    kind: "local",
    secret: hashLocalSecret("Correct-Horse-1!", "pepper"),
  });
  vi.stubGlobal("createError", createError);
});

const ADMIN_SESSION = "a".repeat(64);

async function save(body: Record<string, unknown>) {
  const event = {
    node: {
      req: {
        headers: { cookie: `tirsession=${ADMIN_SESSION}` },
        method: "POST",
        socket: { remoteAddress: "10.0.0.9" },
      },
    },
    path: "/api/config/authSave",
    body,
  } as any;
  await db.Session.findOrCreate({
    where: { id: ADMIN_SESSION },
    defaults: { id: ADMIN_SESSION, UserId: ADMIN.id, authMethod: "local", expiresAt: "2999-01-01" },
  });
  vi.stubGlobal("requireAdmin", () => {
    setAuditActor(event, ADMIN, { id: ADMIN_SESSION, authMethod: "local" });
    return Promise.resolve({ user: ADMIN, UserRoleId: ADMIN_ROLE, credential: "session" });
  });
  return saveAuthSettings(event);
}

const oidc = (overrides: Record<string, unknown> = {}) => ({
  id: "oidc-1",
  label: "Keycloak",
  enable: true,
  url: "https://idp.example.com",
  clientId: "tir",
  sslInsecure: false,
  ...overrides,
});
const entries = () => db.auditEntries();
const everythingWritten = async () =>
  JSON.stringify([await entries(), vi.mocked(auditLogger.info).mock.calls]);
const entryCannotBeWritten = () =>
  vi.spyOn(AuditLog, "create").mockRejectedValue(new Error("disk full"));

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(auditLogger, "info").mockImplementation(() => auditLogger);
  vi.spyOn(auditLogger, "error").mockImplementation(() => auditLogger);
  await db.clearAuditAndSessions();
  await TirConfig.destroy({ where: {} });
});

afterAll(() => db.close());

describe("saving the sign-in settings", () => {
  test("writes provider.create under the uid the save assigned, and never the secret", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });

    const { uid } = (await loadAuthConfig()).oidc[0]!;
    expect(await entries()).toMatchObject([
      {
        action: "provider.create",
        outcome: "success",
        actorUserId: ADMIN.id,
        targetType: "AuthProvider",
        targetId: uid,
        targetLabel: "Keycloak",
        detail: {
          kind: "oidc",
          id: "oidc-1",
          to: { url: "https://idp.example.com", clientId: "tir", enable: true },
          secretEntered: true,
        },
      },
    ]);
    expect(await everythingWritten()).not.toContain(CLIENT_SECRET);
  });

  test("writes provider.update with the old and new values and notes a secret entered again", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });
    const { uid } = (await loadAuthConfig()).oidc[0]!;

    await save({
      oidc: [oidc({ url: "https://other.example.com", secret: `${CLIENT_SECRET}-2` })],
    });

    expect((await entries())[1]).toMatchObject({
      action: "provider.update",
      targetId: uid,
      detail: {
        from: { url: "https://idp.example.com" },
        to: { url: "https://other.example.com" },
        secretEntered: true,
        secretRemoved: false,
      },
    });
    expect(await everythingWritten()).not.toContain(CLIENT_SECRET);
  });

  test("loads a stored provider saved without the create-accounts switch as on", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });

    expect(await TirConfig.findOne({ where: { key: "auth:oidc:oidc-1:createAccounts" } })).toBe(
      null,
    );
    expect((await loadAuthConfig()).oidc[0]).toMatchObject({ createAccounts: true });
  });

  test("writes provider.update with the create-accounts switch turned off", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });

    await save({ oidc: [oidc({ secretSet: true, createAccounts: false })] });

    expect((await entries())[1]).toMatchObject({
      action: "provider.update",
      detail: { from: { createAccounts: true }, to: { createAccounts: false } },
    });
    expect((await loadAuthConfig()).oidc[0]).toMatchObject({ createAccounts: false });
  });

  test("writes no entry for a provider that is sent back unchanged", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });

    await save({ oidc: [oidc({ secretSet: true })] });

    expect((await entries()).map((entry) => entry.action)).toEqual(["provider.create"]);
  });

  test("writes provider.delete under the uid the provider had", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });
    const { uid } = (await loadAuthConfig()).oidc[0]!;

    await save({ oidc: [] });

    expect((await entries())[1]).toMatchObject({
      action: "provider.delete",
      targetId: uid,
      targetLabel: "Keycloak",
      detail: { kind: "oidc", id: "oidc-1", accounts: 0, withoutOtherSignIn: 0 },
    });
  });

  test("writes in provider.delete how many accounts signed in through it and had no other working sign-in", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });
    const { uid } = (await loadAuthConfig()).oidc[0]!;
    const bound = await db.addUser({ email: "bound@example.com" });
    await db.Identity.create({
      UserId: bound.id,
      kind: "oidc",
      providerUid: uid,
      externalKey: "k",
    });
    const waiting = await db.addUser({ email: "waiting@example.com" });
    await db.Identity.create({
      UserId: waiting.id,
      kind: "oidc",
      placeholder: true,
      placeholderEmail: waiting.email,
      pinnedProviderUids: [uid],
    });
    await db.Identity.create({
      UserId: waiting.id,
      kind: "local",
      secret: hashLocalSecret("Correct-Horse-1!", "pepper"),
    });

    try {
      await save({ oidc: [] });

      expect((await entries())[1]).toMatchObject({
        action: "provider.delete",
        detail: { accounts: 2, withoutOtherSignIn: 1 },
      });
    } finally {
      await db.User.destroy({ where: { id: [bound.id, waiting.id] } });
    }
  });

  test("writes in provider.delete the accounts left with nothing by every provider the same save deletes", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET }), oidc({ id: "oidc-2", secret: "s2" })] });
    const [first, second] = (await loadAuthConfig()).oidc.map((provider) => provider.uid!);
    const both = await db.addUser({ email: "both@example.com" });
    await db.Identity.bulkCreate([
      { UserId: both.id, kind: "oidc", providerUid: first, externalKey: "k1" },
      { UserId: both.id, kind: "oidc", providerUid: second, externalKey: "k2" },
    ]);

    try {
      await save({ oidc: [] });

      const deletes = (await entries()).filter((entry) => entry.action === "provider.delete");
      expect(deletes).toMatchObject([
        { detail: { accounts: 1, withoutOtherSignIn: 1 } },
        { detail: { accounts: 1, withoutOtherSignIn: 1 } },
      ]);
    } finally {
      await db.User.destroy({ where: { id: both.id } });
    }
  });

  test("writes in provider.delete an account whose password the same save turns off", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET }), oidc({ id: "oidc-2", secret: "s2" })] });
    const [doomed, kept] = (await loadAuthConfig()).oidc.map((provider) => provider.uid!);
    const adminLogin = await db.Identity.create({
      UserId: ADMIN.id,
      kind: "oidc",
      providerUid: kept,
      externalKey: "sub-admin",
    });
    const user = await db.addUser({ email: "password@example.com" });
    await db.Identity.bulkCreate([
      { UserId: user.id, kind: "oidc", providerUid: doomed, externalKey: "k1" },
      { UserId: user.id, kind: "local", secret: hashLocalSecret("Correct-Horse-1!", "pepper") },
    ]);

    try {
      await save({ local: { enable: false }, oidc: [oidc({ id: "oidc-2", secretSet: true })] });

      expect((await entries()).find((entry) => entry.action === "provider.delete")).toMatchObject({
        targetId: doomed,
        detail: { accounts: 1, withoutOtherSignIn: 1 },
      });
    } finally {
      await adminLogin.destroy();
      await db.User.destroy({ where: { id: user.id } });
    }
  });

  test("refuses to delete the last enabled provider while Local sign-in is off", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });
    const { uid } = (await loadAuthConfig()).oidc[0]!;
    const adminLogin = await db.Identity.create({
      UserId: ADMIN.id,
      kind: "oidc",
      providerUid: uid,
      externalKey: "sub-admin",
    });

    try {
      await save({ local: { enable: false } });

      await expect(save({ oidc: [] })).rejects.toMatchObject({
        statusCode: 400,
        message: "At least one authentication provider must be enabled.",
      });
      expect((await loadAuthConfig()).oidc.map((provider) => provider.uid)).toEqual([uid]);
    } finally {
      await adminLogin.destroy();
    }
  });

  test("writes an LDAP provider without its bind password", async () => {
    await save({
      ldap: [
        {
          id: "ldap-1",
          label: "Directory",
          enable: true,
          url: "ldaps://ldap.example.com",
          bindDn: "cn=admin",
          password: BIND_PASSWORD,
        },
      ],
    });

    expect((await entries())[0]).toMatchObject({
      action: "provider.create",
      detail: { secretEntered: true },
    });
    expect(await everythingWritten()).not.toContain(BIND_PASSWORD);
  });

  test("writes a change to the local settings as provider.update on local", async () => {
    await save({ local: { passwordLength: 20 } });

    expect(await entries()).toMatchObject([
      {
        action: "provider.update",
        targetId: "local",
        detail: { from: { passwordLength: 15 }, to: { passwordLength: 20 } },
      },
    ]);
  });

  test("is refused, and saves nothing, when an entry cannot be written", async () => {
    entryCannotBeWritten();

    await expect(save({ oidc: [oidc({ secret: CLIENT_SECRET })] })).rejects.toMatchObject({
      statusCode: 503,
    });

    expect(await TirConfig.count()).toBe(0);
  });

  test("that would leave no Admin able to sign in is refused and leaves a denied entry", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });

    await expect(save({ local: { enable: false } })).rejects.toMatchObject({ statusCode: 400 });

    expect((await loadAuthConfig()).local.enable).toBe(true);
    expect((await entries())[1]).toMatchObject({
      action: "provider.update",
      outcome: "denied",
      actorUserId: ADMIN.id,
      detail: { reason: "lockout guard", from: { local: true }, to: { local: false } },
    });
  });

  test("switches Local sign-in off when an Admin has a working Identity at an enabled provider", async () => {
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })] });
    const { uid } = (await loadAuthConfig()).oidc[0]!;
    const identity = await db.Identity.create({
      UserId: ADMIN.id,
      kind: "oidc",
      providerUid: uid,
      externalKey: "sub-admin",
    });

    await save({ local: { enable: false } });

    expect((await loadAuthConfig()).local.enable).toBe(false);
    await identity.destroy();
  });

  test("refuses to disable the only provider an Admin can sign in through", async () => {
    const ldap = {
      id: "ldap-1",
      label: "Directory",
      enable: true,
      url: "ldaps://ldap.example.com",
      bindDn: "cn=admin",
      password: BIND_PASSWORD,
    };
    await save({ oidc: [oidc({ secret: CLIENT_SECRET })], ldap: [ldap] });
    const stored = await loadAuthConfig();
    const [uid, ldapUid] = [stored.oidc[0]!.uid, stored.ldap[0]!.uid];
    const identity = await db.Identity.create({
      UserId: ADMIN.id,
      kind: "oidc",
      providerUid: uid,
      externalKey: "sub-admin",
    });
    await save({ local: { enable: false } });

    await expect(save({ oidc: [oidc({ enable: false, secretSet: true })] })).rejects.toMatchObject({
      statusCode: 400,
      message: "This change would leave no administrator able to sign in.",
    });

    expect((await loadAuthConfig()).oidc[0]!.enable).toBe(true);
    expect((await entries()).at(-1)).toMatchObject({
      action: "provider.update",
      outcome: "denied",
      detail: {
        reason: "lockout guard",
        from: { providerUids: [ldapUid, uid].sort() },
        to: { providerUids: [ldapUid] },
      },
    });
    await identity.destroy();
  });
});

describe("changing the directory type of an LDAP provider", () => {
  const ldap = (overrides: Record<string, unknown> = {}) => ({
    id: "ldap-1",
    label: "Directory",
    enable: true,
    url: "ldaps://ldap.example.com",
    bindDn: "cn=admin",
    ssl: false,
    sslInsecure: false,
    sslCa: "",
    passwordSet: true,
    ...overrides,
  });

  async function adminBoundThroughLdap() {
    await save({ ldap: [ldap({ password: BIND_PASSWORD })] });
    const { uid } = (await loadAuthConfig()).ldap[0]!;
    return db.Identity.create({
      UserId: ADMIN.id,
      kind: "ldap",
      providerUid: uid,
      externalKey: "entry-uuid-admin",
    });
  }

  test("is refused when it strands the last Admin who can sign in", async () => {
    const identity = await adminBoundThroughLdap();
    await save({ local: { enable: false } });

    await expect(save({ ldap: [ldap({ template: "msad" })] })).rejects.toMatchObject({
      statusCode: 400,
      message: "This change would leave no administrator able to sign in.",
    });

    expect((await loadAuthConfig()).ldap[0]!.template).toBe("openldap");
    expect((await entries()).at(-1)).toMatchObject({
      action: "provider.update",
      outcome: "denied",
      detail: { reason: "lockout guard" },
    });
    await identity.destroy();
  });

  test("is allowed while another Admin sign-in still works", async () => {
    const identity = await adminBoundThroughLdap();

    await save({ ldap: [ldap({ template: "msad" })] });

    expect((await loadAuthConfig()).ldap[0]!.template).toBe("msad");
    await identity.destroy();
  });

  test("does not apply to a save that keeps the type", async () => {
    const identity = await adminBoundThroughLdap();
    await save({ local: { enable: false } });

    await save({ ldap: [ldap({ label: "Renamed" })] });

    expect((await loadAuthConfig()).ldap[0]!.label).toBe("Renamed");
    await identity.destroy();
  });
});
