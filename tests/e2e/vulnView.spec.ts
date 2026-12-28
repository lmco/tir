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

async function expectErrorPage(page: Page, path: string, status: number, message: string) {
  const response = await page.goto(path);
  expect(response?.status()).toBe(status);
  await expect(page.getByRole("heading", { name: String(status) })).toBeVisible();
  await expect(page.getByText(message)).toBeVisible();
}

// The vulnerability page must not crash when the API has nothing for it. A boundary the
// caller has no role on, including one that does not exist, answers 403 for anyone.
test("a boundary the caller has no role on shows the 403 page", async ({ userPage }) => {
  await expectErrorPage(
    userPage,
    "/company-boundary/999999/VulnView/999999",
    403,
    "Insufficient Permissions.",
  );
});

test("a vulnerability that is not in the boundary shows the 404 page", async ({
  userPage,
  adminPage,
}) => {
  const rmfVersions = await getJson<Named[]>(userPage, "/api/boundaries/listRMFVersions");
  test.skip(
    rmfVersions.length === 0,
    "no policy document with controls, so no boundary can be created here (lmco/tir#309)",
  );
  const stamp = Date.now();
  const company = await postJson<Named>(userPage, "/api/tiers/create", {
    name: `E2E Vuln Company ${stamp}`,
    parentId: null,
  });
  let boundary: Named | undefined;

  try {
    const [classifications, libraries] = await Promise.all([
      getJson<Named[]>(userPage, "/api/boundaries/listClassification"),
      getJson<Named[]>(userPage, "/api/stigLibrary"),
    ]);
    boundary = await postJson<Named>(userPage, "/api/boundaries/create", {
      name: `E2E Vuln Boundary ${stamp}`,
      StigLibraryId: libraries[0]?.id ?? null,
      TierId: company.id,
      ClassificationId: classifications[0].id,
      caveats: "",
      PolicyDocumentId: rmfVersions[0].id,
    });
    const missingVuln = `/company-boundary/${boundary.id}/VulnView/999999`;

    await expectErrorPage(userPage, missingVuln, 404, "Vulnerability not found.");
    await expectErrorPage(adminPage, missingVuln, 403, "Insufficient Permissions.");
  } finally {
    if (boundary)
      await userPage.request.post("/api/boundaries/delete", { data: { id: boundary.id } });
    await userPage.request.post("/api/tiers/remove", { data: { id: company.id } });
  }
});
