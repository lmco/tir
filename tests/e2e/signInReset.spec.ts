import type { Page } from "@playwright/test";
import { expect, test, waitForHydration } from "./fixtures";

test.use({ screenshot: "off" });

const STILL_WAITING =
  "This sign-in is still waiting for its first sign-in, so there is nothing to reset.";
const NOT_A_PLACEHOLDER = "Only a sign-in an administrator added can be reset.";
const CHANGED = "This sign-in changed since you opened the dialog. Close it and check again.";

type Settings = { ldap: { id: string; uid?: string; label: string }[]; [key: string]: unknown };
type Answer = { status: number; body: { statusMessage?: string } };

function call(page: Page, path: string, init: { method?: string; body?: unknown } = {}) {
  return page.evaluate(
    async ({ path, method, body }) => {
      const response = await fetch(path, {
        method: method ?? "GET",
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : {} };
    },
    { path, ...init },
  ) as Promise<Answer>;
}

async function loadSettings(page: Page): Promise<Settings> {
  const loaded = await call(page, "/api/config/authLoad");
  expect(loaded.status).toBe(200);
  return loaded.body as unknown as Settings;
}

async function accountId(page: Page, email: string): Promise<number | undefined> {
  const users = (await call(page, "/api/users")).body as unknown as { id: number; email: string }[];
  return users.find((user) => user.email === email)?.id;
}

async function removeAccount(page: Page, email: string) {
  const id = await accountId(page, email);
  if (id !== undefined) await call(page, "/api/users/delete", { method: "POST", body: { id } });
}

async function removeProvider(page: Page, id: string) {
  const settings = await loadSettings(page);
  if (!settings.ldap.some((provider) => provider.id === id)) return;
  const ldap = settings.ldap.filter((provider) => provider.id !== id);
  await call(page, "/api/config/authSave", { method: "POST", body: { ...settings, ldap } });
}

function directoryProvider(id: string, label: string) {
  return {
    id,
    label,
    template: "openldap",
    enable: true,
    url: "ldap://e2e.invalid",
    bindDn: "",
    passwordSet: false,
    baseDn: "ou=people,dc=e2e,dc=invalid",
    ssl: false,
    sslInsecure: false,
    sslCa: "",
    groupAttribute: "memberOf",
    groupMappings: "",
  };
}

test("a sign-in that never connected or a password cannot be reset", async ({
  adminPage,
  userPage,
}) => {
  const stamp = Date.now();
  const providerId = `ldap-e2e-reset-${stamp}`;
  const label = `e2e-reset-${stamp}`;
  const email = `e2e-reset-${stamp}@test.local`;
  const settings = await loadSettings(adminPage);

  const saved = await call(adminPage, "/api/config/authSave", {
    method: "POST",
    body: { ...settings, ldap: [...settings.ldap, directoryProvider(providerId, label)] },
  });
  try {
    expect(saved.status).toBe(200);
    const { uid } = (await loadSettings(adminPage)).ldap.find((p) => p.id === providerId)!;
    const created = await call(adminPage, "/api/users/create", {
      method: "POST",
      body: {
        firstName: "Reset",
        lastName: "Refused",
        email,
        UserRoleId: 2,
        TimezoneName: "America/Chicago",
        password: `Aa1!${crypto.randomUUID()}`,
      },
    });
    expect(created.status).toBeLessThan(300);
    const userId = (await accountId(adminPage, email))!;
    const attached = await call(adminPage, `/api/users/${userId}/identities`, {
      method: "POST",
      body: { providerUid: uid },
    });
    expect(attached.status).toBeLessThan(300);
    const identities = (await call(adminPage, `/api/users/${userId}/identities`))
      .body as unknown as { id: number; kind: string }[];
    const waiting = identities.find((identity) => identity.kind === "ldap")!;
    const password = identities.find((identity) => identity.kind === "local")!;

    await adminPage.goto("/administration/team-members");
    await waitForHydration(adminPage);
    const row = adminPage.locator("tbody tr").filter({ hasText: email });
    await expect(row).toContainText("unbound");
    await row.getByRole("button", { name: "Open options" }).click();
    await adminPage.getByRole("menuitem", { name: "Edit" }).click();
    const signIns = adminPage.getByTestId("editor-sign-ins");
    await expect(signIns).toContainText("unbound");
    await expect(signIns.getByRole("listitem")).toHaveCount(2);
    await expect(signIns.getByRole("button", { name: "Remove" })).toHaveCount(2);
    await expect(signIns.getByRole("button", { name: "Reset" })).toHaveCount(0);

    const resetPath = (identityId: number) => `/api/users/${userId}/identities/${identityId}/reset`;
    const previewed = await call(adminPage, resetPath(waiting.id));
    expect(previewed).toMatchObject({ status: 400, body: { statusMessage: STILL_WAITING } });
    const neverPreviewed = {
      keep: [],
      providerUid: providerId,
      externalKey: "uid=never-previewed",
      boundAt: new Date().toISOString(),
      addedSinceBindIds: [],
    };
    const reset = await call(adminPage, resetPath(waiting.id), {
      method: "POST",
      body: neverPreviewed,
    });
    expect(reset).toMatchObject({ status: 409, body: { statusMessage: CHANGED } });
    expect(await call(adminPage, resetPath(waiting.id))).toMatchObject({
      status: 400,
      body: { statusMessage: STILL_WAITING },
    });
    const local = await call(adminPage, resetPath(password.id));
    expect(local).toMatchObject({ status: 400, body: { statusMessage: NOT_A_PLACEHOLDER } });
    const unknown = await call(adminPage, resetPath(999999999));
    expect(unknown).toMatchObject({ status: 404, body: { statusMessage: "Sign-in not found." } });
    expect((await call(userPage, resetPath(waiting.id))).status).toBe(403);
    const byUser = await call(userPage, resetPath(waiting.id), {
      method: "POST",
      body: neverPreviewed,
    });
    expect(byUser.status).toBe(403);
  } finally {
    await removeAccount(adminPage, email);
    await removeProvider(adminPage, providerId);
  }
});
