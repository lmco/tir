import { ensureBoundaryPrerequisites } from "./boundaryData";
import { expect, test, waitForHydration } from "./fixtures";
import { pageRequest } from "./pageRequest";

const NON_COMPLIANT = 2;

type SctmEntry = { id: number; abbreviation: string };
type ControlRow = { number: string; ControlRecordItemId: number };

type Request = ReturnType<typeof pageRequest>;

async function post<T>(request: Request, url: string, json: unknown): Promise<T> {
  const response = await request(url, { method: "POST", json });
  expect(response.status, `POST ${url}: ${JSON.stringify(response.body)}`).toBe(200);
  return response.body as T;
}

async function findControlItem(user: Request, BoundaryId: number, number: string) {
  const summary = await user(`/api/boundaries/summary?BoundaryId=${BoundaryId}`);
  const sctmView = (summary.body?.sctmView ?? []) as SctmEntry[];
  const family = sctmView.find((entry) => entry.abbreviation === number.split("-")[0]);
  if (!family) return undefined;
  const rows = await user(
    `/api/control/getSummary?BoundaryId=${BoundaryId}&controlRecordId=${family.id}`,
  );
  return (rows.body as ControlRow[]).find((row) => row.number === number)?.ControlRecordItemId;
}

const COMPANY = "e2e compare";

async function removeCompanyOfEarlierRun(user: Request) {
  const companies = await post<{ id: number; name: string }[]>(user, "/api/tiers/list", {
    parentId: null,
  });
  for (const company of companies.filter(({ name }) => name === COMPANY)) {
    const boundaries = await post<{ id: number }[]>(user, "/api/boundaries/list", {
      TierId: company.id,
    });
    for (const { id } of boundaries) await post(user, "/api/boundaries/delete", { id });
    await post(user, "/api/tiers/remove", { id: company.id });
  }
}

test.use({ screenshot: "off" });

test("comparing two boundaries shows a control that differs", async ({ adminPage, userPage }) => {
  test.setTimeout(15 * 60 * 1000);
  const user = pageRequest(userPage);
  await removeCompanyOfEarlierRun(user);
  const prerequisites = await ensureBoundaryPrerequisites(adminPage);
  const company = await post<{ id: number }>(user, "/api/tiers/create", {
    name: COMPANY,
    parentId: null,
  });
  const boundaryIds: number[] = [];

  let targetItem: number | undefined;
  await expect
    .poll(
      async () => {
        for (const id of boundaryIds.splice(0)) {
          const deleted = await user("/api/boundaries/delete", { method: "POST", json: { id } });
          expect.soft(deleted.status, `delete boundary ${id}`).toBe(200);
        }
        for (const side of ["reference", "target"]) {
          const boundary = await post<{ id: number }>(user, "/api/boundaries/create", {
            name: `${COMPANY} ${side}`,
            caveats: "",
            TierId: company.id,
            ...prerequisites,
          });
          boundaryIds.push(boundary.id);
        }
        const referenceItem = await findControlItem(user, boundaryIds[0], "AC-2");
        targetItem = await findControlItem(user, boundaryIds[1], "AC-2");
        return Boolean(referenceItem && targetItem);
      },
      {
        message: "new boundaries get a control record for AC-2",
        timeout: 3 * 60 * 1000,
        intervals: [10_000],
      },
    )
    .toBe(true);
  const updated = await user("/api/control/controlRecordItems/updateItem", {
    method: "PUT",
    json: { ControlRecordItemId: targetItem, ComplianceStatusId: NON_COMPLIANT },
  });
  expect(updated.status).toBe(200);

  await userPage.goto(`/company-boundary/compare?target=${boundaryIds[1]}`);
  await waitForHydration(userPage);
  await expect(userPage.getByLabel("Target boundary")).toHaveValue(String(boundaryIds[1]));
  await userPage.getByLabel("Reference boundary").selectOption({ label: `${COMPANY} reference` });
  await userPage.getByLabel("Differences only").check();
  await expect(userPage).toHaveURL(
    `/company-boundary/compare?reference=${boundaryIds[0]}&target=${boundaryIds[1]}&differences=1`,
  );

  const family = userPage.getByRole("button", { name: /^ACCESS CONTROL/ });
  await expect(family).toContainText("1 difference");
  await expect(family).toHaveAttribute("aria-expanded", "false");
  await family.click();
  await expect(family).toHaveAttribute("aria-expanded", "true");
  const difference = userPage
    .getByRole("row")
    .filter({ has: userPage.getByRole("rowheader", { name: /^AC-2 ACCOUNT MANAGEMENT$/ }) });
  await expect(difference).toHaveCount(1);
  await expect(difference.getByRole("cell").nth(0)).toHaveText("Not Reviewed");
  await expect(difference.getByRole("cell").nth(1)).toHaveText("Non-Compliant");
});
