import { accounts, expect, test, waitForHydration } from "./fixtures";

async function deleteTokensNamed(name: string) {
  const listed = await fetch("/api/users/tokens");
  if (!listed.ok) return;
  const tokens: { id: number; name: string }[] = await listed.json();
  for (const token of tokens.filter((candidate) => candidate.name === name)) {
    await fetch(`/api/users/tokens/${token.id}`, { method: "DELETE" });
  }
}

test.use({ screenshot: "off" });

test("a token made on the profile page works until it is deleted", async ({
  userPage,
  playwright,
  baseURL,
}) => {
  const name = `e2e-${Date.now()}`;
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  try {
    await userPage.goto(`/profile/${accounts.user.email}`);
    await waitForHydration(userPage);
    await userPage.getByRole("button", { name: "Create", exact: true }).click();
    await userPage.getByLabel("Token Name").fill(name);
    await userPage.getByLabel("Expiration Date").fill(tomorrow);
    await userPage.getByRole("button", { name: "Generate" }).click();

    const dialog = userPage.getByRole("dialog", { name: "Token Center" });
    const copy = dialog.getByRole("button", { name: "Copy token" });
    await expect(copy).toBeFocused();
    await userPage.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await userPage.keyboard.press("Tab");
    await expect(copy).toBeFocused();
    const shownOnce = userPage.getByRole("cell", { name: /^tir_[\w-]{43}$/ });
    const token = (await shownOnce.innerText()).trim();
    await userPage.getByRole("button", { name: "Close" }).click();
    await expect(shownOnce).toHaveCount(0);

    const row = userPage.getByRole("row").filter({ hasText: name });
    await expect(row).toContainText(token.slice(0, 12));
    const rowShowsTheWholeToken = (await row.innerText()).includes(token);
    expect(rowShowsTheWholeToken).toBe(false);

    const api = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { Authorization: `Bearer ${token}` },
    });
    expect((await api.get("/api/users/roles")).status()).toBe(200);
    expect((await api.get("/api/users/tokens")).status()).toBe(403);
    const connectRoutes = [
      api.post("/api/auth/connect/start", { data: { kind: "oidc" } }),
      api.get("/api/auth/connect/confirm"),
      api.post("/api/auth/connect/confirm"),
      api.post("/api/auth/connect/ldap", {
        data: { credentials: { username: "someone", password: "secret" } },
      }),
    ];
    for (const answer of await Promise.all(connectRoutes)) expect(answer.status()).toBe(403);

    await row.getByRole("button").click();
    await expect(row).toHaveCount(0);
    await expect.poll(async () => (await api.get("/api/users/roles")).status()).toBe(401);
    await api.dispose();
  } finally {
    await userPage.evaluate(deleteTokensNamed, name);
  }
});
