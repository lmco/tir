import type { Page } from "@playwright/test";
import { accounts, expect, submitLogin, test, waitForHydration } from "./fixtures";

const LAST_WORKING = "This is the account's last working sign-in.";

test.use({ screenshot: "off" });

async function confirmRemoval(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Remove this sign-in?" });
  const title = dialog.getByRole("heading", { name: "Remove this sign-in?" });
  await expect(title).toBeVisible();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(title).toBeHidden();
}

function connectAnswers(page: Page) {
  return page.evaluate(async () => {
    const post = (body: unknown) =>
      fetch("/api/auth/connect/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const legacy = await fetch("/api/auth/login/oidc?connect=true&provider=absent");
    const unknownProvider = await post({ kind: "oidc", provider: "absent" });
    const wrongKind = await post({ kind: "ldap" });
    const held = await fetch("/api/auth/connect/confirm");
    const confirmed = await fetch("/api/auth/connect/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ holdId: "0".repeat(64) }),
    });
    return {
      legacy: await legacy.json(),
      unknownProvider: unknownProvider.status,
      wrongKind: wrongKind.status,
      held: await held.json(),
      confirmed: await confirmed.json(),
    };
  });
}

test("a person sees their sign-ins and has nothing to confirm", async ({ userPage }) => {
  await userPage.goto(`/profile/${accounts.user.email}`);
  await waitForHydration(userPage);
  await expect(userPage.getByTestId("connect-confirm")).toHaveCount(0);

  const answers = await connectAnswers(userPage);
  expect(answers.legacy).toMatchObject({ success: false });
  expect(answers.unknownProvider).toBe(400);
  expect(answers.wrongKind).toBe(400);
  expect(answers.held).toEqual({ pending: null });
  expect(answers.confirmed).toMatchObject({ success: false, outcome: "expired" });

  const password = userPage
    .getByTestId("sign-ins")
    .getByTestId("sign-in-row")
    .filter({ hasText: "Password" });
  await expect(password).toHaveCount(1);
  await expect(password).toContainText("Set");
});

test("neither the person nor an Admin can remove an account's last working sign-in", async ({
  adminPage,
  browser,
}) => {
  const email = `e2e-sign-ins-${Date.now()}@test.local`;
  const password = `Aa1!${crypto.randomUUID()}`;
  const created = await adminPage.evaluate(
    async (account) => {
      const response = await fetch("/api/users/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          firstName: "Sign",
          lastName: "Ins",
          email: account.email,
          UserRoleId: 2,
          TimezoneName: "America/Chicago",
          password: account.password,
        }),
      });
      return response.status;
    },
    { email, password },
  );
  expect(created).toBeLessThan(300);

  const personContext = await browser.newContext();
  try {
    const personPage = await personContext.newPage();
    await submitLogin(personPage, { email, password });
    await personPage.waitForURL("**/home");
    await personPage.goto(`/profile/${email}`);
    await waitForHydration(personPage);

    const ownPassword = personPage
      .getByTestId("sign-ins")
      .getByTestId("sign-in-row")
      .filter({ hasText: "Password" });
    await expect(ownPassword).toContainText("Set");
    await ownPassword.getByRole("button", { name: "Remove the Password sign-in" }).click();
    await confirmRemoval(personPage);

    await expect(personPage.getByText(LAST_WORKING)).toBeVisible();
    await expect(ownPassword).toHaveCount(1);

    await adminPage.goto("/administration/team-members");
    await waitForHydration(adminPage);
    const row = adminPage.locator("tbody tr").filter({ hasText: email });
    await row.getByRole("button", { name: "Open options" }).click();
    await adminPage.getByRole("menuitem", { name: "Edit" }).click();

    const signIns = adminPage.getByTestId("editor-sign-ins");
    await expect(signIns).toContainText("Password - working");
    await signIns.getByRole("button", { name: "Remove" }).click();
    await confirmRemoval(adminPage);

    await expect(adminPage.getByText(LAST_WORKING)).toBeVisible();
    await expect(signIns.getByRole("listitem")).toHaveCount(1);
  } finally {
    await personContext.close();
    await adminPage.evaluate(async (address) => {
      const users: { id: number; email: string }[] = await (await fetch("/api/users")).json();
      const user = users.find((candidate) => candidate.email === address);
      if (!user) return;
      await fetch("/api/users/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: user.id }),
      });
    }, email);
  }
});

test("the login page shows no connect notice when no login is held", async ({ page }) => {
  const lookedUp = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/connect/pending" &&
      response.request().method() === "GET",
  );
  await page.goto("/?connect=pending");
  await waitForHydration(page);
  await expect(page.getByRole("heading", { name: "Welcome to TIR" })).toBeVisible();
  expect(await (await lookedUp).json()).toEqual({ pending: null });
  await expect(page.getByTestId("connect-lookup")).toHaveAttribute("data-lookup", "done");
  await expect(page.getByTestId("connect-notice")).toHaveCount(0);
});

test("a profile connect cannot start without a session", async ({ playwright, baseURL }) => {
  const anonymous = await playwright.request.newContext({ baseURL });
  const started = await anonymous.post("/api/auth/connect/start", { data: { kind: "oidc" } });
  expect(started.status()).toBe(401);
  expect((await anonymous.get("/api/auth/connect/confirm")).status()).toBe(401);
  await anonymous.dispose();
});
