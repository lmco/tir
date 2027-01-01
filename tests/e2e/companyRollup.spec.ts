import type { Page } from "@playwright/test";
import { accounts, expect, test, waitForHydration } from "./fixtures";

const EDITOR_ROLE_ID = 3;

async function post<T>(page: Page, path: string, data: object): Promise<T> {
  const response = await page.request.post(path, { data });
  expect(response.ok(), `${path} answered ${response.status()}`).toBe(true);
  return response.json();
}

async function listOf<T>(page: Page, path: string): Promise<T[]> {
  const response = await page.request.get(path);
  expect(response.ok(), `${path} answered ${response.status()}`).toBe(true);
  return response.json();
}

test("a company totals only the boundaries the user has a role on", async ({
  adminPage,
  userPage,
}) => {
  const [rmfVersion] = await listOf<{ id: number }>(adminPage, "/api/boundaries/listRMFVersions");
  const [stigLibrary] = await listOf<{ id: number }>(adminPage, "/api/stigLibrary");
  test.skip(
    !rmfVersion || !stigLibrary,
    "the instance has no CCI Matrix or STIG library, so no boundary can be created (lmco/tir#344)",
  );

  const users = await listOf<{ id: number; email: string }>(adminPage, "/api/users");
  const UserId = users.find(({ email }) => email === accounts.user.email)!.id;
  const run = Date.now();
  const names = {
    company: `Rollup ${run}`,
    child: `Child ${run}`,
    mine: `Mine ${run}`,
    hidden: `Hidden ${run}`,
  };
  const boundaryIds: number[] = [];
  const companyIds: number[] = [];
  const createBoundary = async (page: Page, name: string, TierId: number) => {
    const { id } = await post<{ id: number }>(page, "/api/boundaries/create", {
      name,
      TierId,
      caveats: "",
      StigLibraryId: stigLibrary!.id,
      PolicyDocumentId: rmfVersion!.id,
    });
    boundaryIds.push(id);
    return id;
  };

  const company = await post<{ id: number }>(adminPage, "/api/tiers/create", {
    name: names.company,
    parentId: null,
  });
  companyIds.push(company.id);
  try {
    await post(adminPage, "/api/tiers/users/add", {
      UserId,
      TierId: company.id,
      TierRoleId: EDITOR_ROLE_ID,
    });
    const hidden = await createBoundary(adminPage, names.hidden, company.id);
    const mine = await createBoundary(userPage, names.mine, company.id);
    const child = await post<{ id: number }>(userPage, "/api/tiers/create", {
      name: names.child,
      parentId: company.id,
    });
    companyIds.unshift(child.id);
    await createBoundary(userPage, `In ${names.child}`, child.id);

    const openedBoundaries: string[] = [];
    userPage.on("request", (request) => {
      const { pathname, searchParams } = new URL(request.url());
      if (pathname !== "/api/boundaries/summary") return;
      openedBoundaries.push(searchParams.get("BoundaryId")!);
    });

    await userPage.goto("/company-boundary");
    await waitForHydration(userPage);
    await expect(userPage.getByText(/Totals cover/)).toHaveCount(0);
    await userPage.getByRole("button", { name: names.company, exact: true }).click();

    await expect(userPage.getByRole("status").filter({ hasText: "Totals cover" })).toHaveText(
      /^Totals cover 2 of 3 .* in 2 /,
    );
    const mineRow = userPage.getByRole("row").filter({ hasText: names.mine });
    await expect(mineRow.getByRole("term")).toHaveCount(3);
    await expect(mineRow).toContainText("Open0, CAT I 0, CAT II 0, CAT III 0");
    await expect(mineRow).toContainText("Critical 0, High 0, Medium 0, Low 0, None 0");
    await expect(mineRow).not.toContainText("not included in totals");

    const childRow = userPage.getByRole("row").filter({ hasText: names.child });
    await expect(childRow).toContainText("1 of 1 ");
    await expect(childRow.getByRole("term")).toHaveCount(4);

    const hiddenRow = userPage.getByRole("row").filter({ hasText: names.hidden });
    await expect(hiddenRow).toContainText("No role, not included in totals");
    await expect(hiddenRow.getByRole("term")).toHaveCount(0);
    await expect(hiddenRow.getByRole("button", { name: names.hidden, exact: true })).toHaveCount(0);
    await hiddenRow.getByText(names.hidden, { exact: true }).click();

    await mineRow.getByRole("button", { name: names.mine, exact: true }).click();
    await expect(userPage).toHaveURL(new RegExp(`/company-boundary/${mine}$`));
    expect(openedBoundaries).toContain(String(mine));
    expect(openedBoundaries).not.toContain(String(hidden));
  } finally {
    for (const id of boundaryIds) await post(adminPage, "/api/boundaries/delete", { id });
    for (const id of companyIds) await post(adminPage, "/api/tiers/remove", { id });
  }
});
