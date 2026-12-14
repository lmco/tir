import type { Page } from "@playwright/test";
import { expect, test, waitForHydration } from "./fixtures";

test.describe.configure({ mode: "serial" });
test.use({ screenshot: "off" });

type Provider = { id: string; uid?: string; label: string; createAccounts?: boolean };
type Settings = { ldap: Provider[]; [key: string]: unknown };

async function loadSettings(page: Page): Promise<Settings> {
  const loaded = await page.evaluate(async () => {
    const response = await fetch("/api/config/authLoad");
    return { status: response.status, body: await response.text() };
  });
  expect(loaded.status, loaded.body).toBe(200);
  return JSON.parse(loaded.body);
}

async function saveSettings(page: Page, settings: Settings) {
  const status = await page.evaluate(async (body) => {
    const response = await fetch("/api/config/authSave", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return response.status;
  }, settings);
  expect(status).toBe(200);
}

async function withoutProvider(page: Page, id: string) {
  const settings = await loadSettings(page);
  if (!settings.ldap.some((p) => p.id === id)) return;
  await saveSettings(page, { ...settings, ldap: settings.ldap.filter((p) => p.id !== id) });
}

async function withoutProviderLabelled(page: Page, label: string) {
  const saved = (await loadSettings(page)).ldap.find((p) => p.label === label);
  if (saved) await withoutProvider(page, saved.id);
}

async function addDirectoryCard(page: Page, label: string) {
  const switches = page.locator('[id^="ldap-"][id$="-create-accounts"]');
  const before = await switches.evaluateAll((found) => found.map((el) => el.id));
  await page.getByRole("button", { name: "Add Provider" }).click();
  await page.getByRole("button", { name: "LDAP", exact: true }).click();
  await expect(switches).toHaveCount(before.length + 1);
  const added = await switches.evaluateAll(
    (found, known) => found.map((el) => el.id).filter((id) => !known.includes(id)),
    before,
  );
  expect(added).toHaveLength(1);
  const switchById = page.locator(`[id="${added[0]}"]`);
  const card = page.locator("dd").filter({ has: switchById });
  await card.locator('input[id$="-label"]').fill(label);
  await expect(card.getByText(label, { exact: true })).toBeVisible();
  return { card, createSwitch: card.getByRole("switch").and(switchById) };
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

async function openSignInSettings(page: Page) {
  await page.goto("/administration/auth");
  await waitForHydration(page);
  await expect(page.getByText("Default Login Tab", { exact: true })).toBeVisible();
}

function createAccount(page: Page, account: Record<string, unknown>) {
  return page.evaluate(async (body) => {
    const response = await fetch("/api/users/create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return response.status;
  }, account);
}

function accountId(page: Page, email: string): Promise<number | undefined> {
  return page.evaluate(async (wanted) => {
    const users: { id: number; email: string }[] = await (await fetch("/api/users")).json();
    return users.find((user) => user.email === wanted)?.id;
  }, email);
}

async function deleteAccount(page: Page, email: string) {
  const id = await accountId(page, email);
  if (id === undefined) return;
  await page.evaluate(async (userId) => {
    await fetch("/api/users/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: userId }),
    });
  }, id);
}

test("a new provider creates accounts until an Admin turns the switch off", async ({
  adminPage,
}) => {
  const label = `e2e-create-${Date.now()}`;
  await openSignInSettings(adminPage);
  const before = new Set((await loadSettings(adminPage)).ldap.map((p) => p.id));

  const { createSwitch } = await addDirectoryCard(adminPage, label);
  await expect(createSwitch).toHaveAttribute("aria-checked", "true");
  await createSwitch.click();
  await expect(createSwitch).toHaveAttribute("aria-checked", "false");

  try {
    await adminPage.getByRole("button", { name: "Save changes" }).click();

    await expect
      .poll(async () => (await loadSettings(adminPage)).ldap.find((p) => p.label === label))
      .toMatchObject({ createAccounts: false });
    const saved = (await loadSettings(adminPage)).ldap.find((p) => p.label === label)!;
    expect(before.has(saved.id)).toBe(false);

    await openSignInSettings(adminPage);
    await expect(adminPage.locator(`#ldap-${saved.id}-create-accounts`)).toHaveAttribute(
      "aria-checked",
      "false",
    );
  } finally {
    await withoutProviderLabelled(adminPage, label);
  }
});

test("the remove dialog states how many accounts sign in through the provider", async ({
  adminPage,
}) => {
  const stamp = Date.now();
  const id = `ldap-e2e-${stamp}`;
  const label = `e2e-remove-${stamp}`;
  const waiting = `e2e-waiting-${stamp}@test.local`;
  const withPassword = `e2e-password-${stamp}@test.local`;
  await openSignInSettings(adminPage);
  const settings = await loadSettings(adminPage);

  try {
    await saveSettings(adminPage, {
      ...settings,
      ldap: [...settings.ldap, directoryProvider(id, label)],
    });
    const { uid } = (await loadSettings(adminPage)).ldap.find((p) => p.id === id)!;

    const base = { lastName: "Remove", UserRoleId: 2, TimezoneName: "America/Chicago" };
    expect(
      await createAccount(adminPage, {
        ...base,
        firstName: "Waiting",
        email: waiting,
        placeholder: { providerUid: uid },
      }),
    ).toBeLessThan(300);
    expect(
      await createAccount(adminPage, {
        ...base,
        firstName: "Password",
        email: withPassword,
        password: `Aa1!${crypto.randomUUID()}`,
      }),
    ).toBeLessThan(300);
    const passwordId = await accountId(adminPage, withPassword);
    const attached = await adminPage.evaluate(
      async ({ userId, providerUid }) =>
        (
          await fetch(`/api/users/${userId}/identities`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ providerUid }),
          })
        ).status,
      { userId: passwordId, providerUid: uid },
    );
    expect(attached).toBeLessThan(300);

    await openSignInSettings(adminPage);
    const section = adminPage
      .locator("dd")
      .filter({ has: adminPage.locator(`#ldap-${id}-create-accounts`) });
    await section.getByTitle("Remove provider").click();
    const dialog = adminPage.getByRole("dialog", { name: `Remove ${label}?` });
    await expect(dialog.getByTestId("provider-usage")).toHaveText(
      "2 accounts sign in through this provider, 1 of them has no other working sign-in.",
    );
    await expect(dialog.getByTestId("provider-usage-lockout")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();
  } finally {
    await deleteAccount(adminPage, waiting);
    await deleteAccount(adminPage, withPassword);
    await withoutProvider(adminPage, id);
  }
});

test("the remove dialog of a provider never saved shows 0 without asking the server", async ({
  adminPage,
}) => {
  await openSignInSettings(adminPage);
  const usageRequests: string[] = [];
  adminPage.on("request", (request) => {
    if (request.url().includes("/api/auth/providers/")) usageRequests.push(request.url());
  });

  const label = `e2e-unsaved-${Date.now()}`;
  const { card } = await addDirectoryCard(adminPage, label);
  await card.getByTitle("Remove provider").click();
  const dialog = adminPage.getByRole("dialog", { name: `Remove ${label}?` });
  await expect(dialog.getByTestId("provider-usage")).toHaveText(
    "0 accounts sign in through this provider.",
  );
  expect(usageRequests).toEqual([]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await adminPage.getByRole("button", { name: "Discard" }).click();
});
