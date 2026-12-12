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

async function openSignInSettings(page: Page) {
  await page.goto("/administration/auth");
  await waitForHydration(page);
  await expect(page.getByText("Default Login Tab", { exact: true })).toBeVisible();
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
