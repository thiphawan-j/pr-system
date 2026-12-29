import { expect, test } from "@playwright/test";
import { authenticate, expectStatus } from "./receipt-support";
import { credentials } from "./support";

test("password changes rotate only the current browser session and admin actions revoke old cookies", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  await authenticate(page, credentials.admin);
  const suffix = String(Date.now()).slice(-8);
  const identifier = `session${suffix}`;
  const password = "InitialPassw0rd!";
  const created = await page.request.post("/api/admin/users", { data: {
    employeeCode: identifier, username: identifier, email: `${identifier}@example.test`,
    name: "Session test user", phone: `08${suffix}`, department: "Operations", role: "EMPLOYEE", password,
  } });
  await expectStatus(created, 201);
  const { user } = await created.json();
  const a = await browser.newContext({ baseURL });
  const b = await browser.newContext({ baseURL });
  try {
    for (const context of [a, b]) {
      const login = await context.request.post("/api/auth/login", { data: { identifier, password } });
      await expectStatus(login, 200);
      expect((await login.json()).user).not.toHaveProperty("sessionVersion");
    }
    const newPassword = "ChangedPassw0rd!";
    const change = await a.request.post("/api/users/me/password", {
      data: { currentPassword: password, newPassword, confirmPassword: newPassword },
    });
    await expectStatus(change, 200);
    expect(change.headers()["set-cookie"]).toContain("prms_session=");
    await expectStatus(await a.request.get("/api/dashboard"), 200);
    await expectStatus(await b.request.get("/api/dashboard"), 401);
    const stalePage = await b.newPage();
    await stalePage.goto("/dashboard");
    await expect(stalePage).toHaveURL(/\/login$/);
    await expect(stalePage.locator("#identifier")).toBeVisible();

    const reset = "ResetPassw0rd!";
    const adminPath = `/api/admin/users/${user.id}`;
    await expectStatus(await page.request.post(`${adminPath}/reset-password`, {
      data: { newPassword: reset, confirmPassword: reset },
    }), 200);
    await expectStatus(await a.request.get("/api/dashboard"), 401);
    await expectStatus(await a.request.post("/api/auth/login", { data: { identifier, password: reset } }), 200);
    await expectStatus(await a.request.get("/api/dashboard"), 200);
    for (const isActive of [false, true]) {
      await expectStatus(await page.request.post(`${adminPath}/activation`, { data: { isActive } }), 200);
      await expectStatus(await a.request.get("/api/dashboard"), 401);
    }
  } finally {
    await a.close();
    await b.close();
  }
});
