import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

type Named = { id: number; name: string };

async function postJson<T>(page: Page, url: string, data: unknown): Promise<T> {
  const response = await page.request.post(url, { data });
  expect(response.ok(), `POST ${url} answered ${response.status()}`).toBeTruthy();
  return response.json();
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const response = await page.request.get(url);
  expect(response.ok(), `GET ${url} answered ${response.status()}`).toBeTruthy();
  return response.json();
}

// The dialog's focus trap wraps Tab inside the dialog, so focus is placed on the toast directly.
test("a notification raised from an open dialog can be dismissed", async ({ userPage }) => {
  const rmfVersions = await getJson<Named[]>(userPage, "/api/boundaries/listRMFVersions");
  test.skip(
    rmfVersions.length === 0,
    "no policy document with controls, so no boundary can be created here (lmco/tir#309)",
  );
  const stamp = Date.now();
  const company = await postJson<Named>(userPage, "/api/tiers/create", {
    name: `E2E Notification Company ${stamp}`,
    parentId: null,
  });
  let boundary: Named | undefined;

  try {
    const [classifications, libraries] = await Promise.all([
      getJson<Named[]>(userPage, "/api/boundaries/listClassification"),
      getJson<Named[]>(userPage, "/api/stigLibrary"),
    ]);
    boundary = await postJson<Named>(userPage, "/api/boundaries/create", {
      name: `E2E Notification Boundary ${stamp}`,
      StigLibraryId: libraries[0]?.id ?? null,
      TierId: company.id,
      ClassificationId: classifications[0].id,
      caveats: "",
      PolicyDocumentId: rmfVersions[0].id,
    });

    await userPage.route("**/api/boundaries/*/exports/nessus**", (route) =>
      route.abort("connectionfailed"),
    );
    await userPage.goto(`/company-boundary/${boundary.id}`);
    const dialog = userPage.getByRole("dialog");
    const nessusTab = dialog.getByRole("link", { name: "Nessus" });
    // The link answers only once the page has hydrated, so retry the click until it opens.
    await expect(async () => {
      await userPage.getByRole("link", { name: "Export Data" }).click();
      await expect(nessusTab).toBeVisible({ timeout: 1000 });
    }).toPass();
    await nessusTab.click();
    const download = dialog.getByRole("button", { name: "Download" });

    const stack = userPage.locator('[aria-live="polite"]');
    const message = stack.getByText("Network Error");
    const close = stack.getByRole("button", { name: "Close" });

    await download.click();
    await expect(message).toBeVisible();
    expect(
      await stack.evaluate((el) => el.closest('[inert], [aria-hidden="true"]') === null),
      "the stack must stay outside the inert part of the page",
    ).toBe(true);
    await close.click();
    await expect(message).toBeHidden();
    await expect(download).toBeVisible();

    await download.click();
    await expect(message).toBeVisible();
    await close.focus();
    await expect(close).toBeFocused();
    await userPage.keyboard.press("Enter");
    await expect(message).toBeHidden();
    await expect(download).toBeVisible();
  } finally {
    if (boundary) {
      const deleted = await userPage.request.post("/api/boundaries/delete", {
        data: { id: boundary.id },
      });
      expect.soft(deleted.ok(), `boundary delete answered ${deleted.status()}`).toBeTruthy();
    }
    const removed = await userPage.request.post("/api/tiers/remove", { data: { id: company.id } });
    expect.soft(removed.ok(), `company remove answered ${removed.status()}`).toBeTruthy();
  }
});
