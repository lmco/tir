import { expect, test } from "./fixtures";

test("a refused boundary sends the user to the home page", async ({ userPage }) => {
  const response = await userPage.goto("/company-boundary/999999999");
  expect(response?.status()).toBe(200);
  await expect(userPage).toHaveURL(/\/home$/);
  await expect(userPage.getByRole("heading", { name: "Test Ingest Repository." })).toBeVisible();
});
