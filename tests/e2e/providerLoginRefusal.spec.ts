import type { Browser, Page } from "@playwright/test";
import { acceptLoginBanner, expect, test, waitForHydration } from "./fixtures";

test.describe.configure({ mode: "serial" });
test.use({ screenshot: "off" });

const GENERIC = "The sign-in could not be completed. Sign in again or sign in another way.";
const UNREACHABLE =
  "The sign-in provider could not be reached. Try again later or sign in another way.";
const TURNED_OFF =
  "This sign-in provider is turned off. Sign in another way or ask an administrator.";
const NO_ACCOUNT = "No account exists for this login. Ask an administrator to create one.";

type Provider = { id: string; label: string; enable: boolean; [key: string]: unknown };
type Settings = { oidc: Provider[]; [key: string]: unknown };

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

async function saveLoginBanner(page: Page, banner: { mode: string; html: string; title: string }) {
  const status = await page.evaluate(async (body) => {
    const response = await fetch("/api/config/loginBanner", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return response.status;
  }, banner);
  expect(status).toBe(200);
}

async function withoutProvider(page: Page, id: string) {
  const settings = await loadSettings(page);
  if (!settings.oidc.some((p) => p.id === id)) return;
  await saveSettings(page, { ...settings, oidc: settings.oidc.filter((p) => p.id !== id) });
}

function unreachableProvider(id: string, label: string, enable: boolean) {
  return {
    id,
    label,
    enable,
    url: "http://127.0.0.1:1",
    clientId: "tir-e2e",
    secretSet: false,
    callback: "http://127.0.0.1:1/api/auth/callback",
    groupMappings: "",
    groupClaimType: "scope",
    groupClaimPath: "",
    sslInsecure: false,
    requireVerifiedEmail: true,
    createAccounts: false,
  };
}

async function visitor(browser: Browser) {
  const context = await browser.newContext();
  return { context, page: await context.newPage() };
}

async function expectRefusal(page: Page, message: string) {
  await waitForHydration(page);
  const dialog = page.getByRole("dialog", { name: "Login Unsuccessful" });
  const heading = dialog.getByRole("heading", { name: "Login Unsuccessful" });
  const modalBanner = page.getByRole("dialog").getByRole("button", { name: "OK", exact: true });
  await expect(heading.or(modalBanner).first()).toBeVisible();
  if (!(await heading.isVisible())) await modalBanner.click();
  await expect(heading).toBeVisible();
  await expect(dialog.getByText(message, { exact: true })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === "/" && !url.searchParams.has("refused"));
  return dialog;
}

test("the login page shows the message for a refusal code and drops the code", async ({ page }) => {
  await page.goto("/?refused=accountCreationOff");

  const dialog = await expectRefusal(page, NO_ACCOUNT);
  await dialog.getByRole("button", { name: "Go back to login" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("an unknown or edited code shows only the generic message", async ({ page }) => {
  const injected = "Your account is locked. Call 555-0100 <b>now</b>";
  for (const query of ["?refused=nope", `?refused=${encodeURIComponent(injected)}`]) {
    await page.goto(`/${query}`);

    const dialog = await expectRefusal(page, GENERIC);
    await expect(page.getByText("555-0100")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Go back to login" }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test("a callback opened directly lands on the login page", async ({ page }) => {
  await page.goto("/api/auth/callback?error=access_denied&error_description=Call%20555-0100");

  await expectRefusal(page, GENERIC);
  await expect(page.getByText("555-0100")).toHaveCount(0);
});

test("a provider that cannot be reached or is turned off sends the visitor back to the login page", async ({
  adminPage,
  browser,
}) => {
  const stamp = Date.now();
  const id = `oidc-e2e-${stamp}`;
  const label = `e2e-unreachable-${stamp}`;
  const settings = await loadSettings(adminPage);
  const { context, page } = await visitor(browser);

  try {
    await saveSettings(adminPage, {
      ...settings,
      oidc: [...settings.oidc, unreachableProvider(id, label, true)],
    });

    await page.goto("/");
    await waitForHydration(page);
    await acceptLoginBanner(page);
    await page.getByRole("button", { name: label }).click();
    await expectRefusal(page, UNREACHABLE);

    const current = await loadSettings(adminPage);
    await saveSettings(adminPage, {
      ...current,
      oidc: current.oidc.map((p) => (p.id === id ? { ...p, enable: false } : p)),
    });

    await page.goto(`/api/auth/login/oidc?provider=${id}`);
    await expectRefusal(page, TURNED_OFF);
    await expect(page.getByRole("button", { name: label })).toHaveCount(0);
  } finally {
    await context.close();
    await withoutProvider(adminPage, id);
  }
});

test("with the login banner as a modal the refusal waits until the banner is accepted", async ({
  adminPage,
  browser,
}) => {
  const title = `e2e-banner-${Date.now()}`;
  const saved = await adminPage.evaluate(async () =>
    (await fetch("/api/config/loginBanner")).json(),
  );
  const { context, page } = await visitor(browser);

  try {
    await saveLoginBanner(adminPage, { mode: "modal", html: "e2e consent text", title });

    await page.goto("/?refused=accountCreationOff");
    await waitForHydration(page);
    const banner = page.getByRole("dialog", { name: title });
    await expect(banner.getByRole("button", { name: "OK" })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Login Unsuccessful" })).toHaveCount(0);
    await expect(page).toHaveURL((url) => url.searchParams.get("refused") === "accountCreationOff");

    await page.reload();
    await waitForHydration(page);
    await banner.getByRole("button", { name: "OK" }).click();
    await expect(banner).toHaveCount(0);

    const dialog = await expectRefusal(page, NO_ACCOUNT);
    await dialog.getByRole("button", { name: "Go back to login" }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await context.close();
    await saveLoginBanner(adminPage, {
      mode: saved?.mode ?? "none",
      html: saved?.html ?? "",
      title: saved?.title ?? "",
    });
  }
});
