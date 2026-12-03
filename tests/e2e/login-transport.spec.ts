import { expect, test } from "@playwright/test";
import { createRequestViaApi, credentials } from "./support";

// Never retain credentials, form contents, or network payloads as test artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });

for (const activation of ["button", "keyboard"] as const) {
  test(`native ${activation} submission inherits a safe POST destination`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
    try {
      const page = await context.newPage();
      await page.goto("/login");
      // Inspect only the patched HTML. Do not fill or submit a native form.
      const safe = await page.locator("form").evaluate((form: HTMLFormElement) => {
        const action = new URL(form.action);
        const inputs = [form.querySelector<HTMLInputElement>("#identifier"), form.querySelector<HTMLInputElement>("#password")];
        const submitters = Array.from(form.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input[type="submit"], input[type="image"]'));
        return form.method === "post" && action.origin === location.origin
          && action.pathname === "/api/auth/login" && !action.search && !action.hash
          && inputs.every((input) => input?.form === form)
          && submitters.some((control) => control.type === "submit")
          && submitters.every((control) => !control.hasAttribute("formmethod") && !control.hasAttribute("formaction"));
      });
      expect(safe).toBe(true);
    } finally {
      await context.close();
    }
  });
}

test("login rejects native encoding without consuming a credential body", async ({ request }) => {
  const response = await request.post("/api/auth/login", {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    data: "",
  });
  expect(response.status()).toBe(415);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(response.headers()["set-cookie"]).toBeUndefined();
});

for (const activation of ["button", "keyboard"] as const) {
  test(`ready login uses JSON POST and returns to the same PR via ${activation}`, async ({ page }) => {
    const session = await page.request.post("/api/auth/login", { data: credentials.employee });
    expect(session.status()).toBe(200);
    const pr = await createRequestViaApi(page);
    await page.context().clearCookies();
    await page.goto(pr.url);
    await page.waitForLoadState("networkidle");
    await page.locator("#identifier").fill(credentials.employee.identifier);
    await page.locator("#password").fill(credentials.employee.password);
    const login = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/login");
    if (activation === "button") await page.locator('button[type="submit"]').click();
    else await page.locator("#password").press("Enter");
    const response = await login;
    expect(response.status()).toBe(200);
    expect(response.request().method()).toBe("POST");
    expect(response.request().headers()["content-type"]).toBe("application/json");
    expect(new URL(response.url()).search.length).toBe(0);
    await expect.poll(() => new URL(page.url()).pathname === pr.url).toBe(true);
    expect(new URL(page.url()).search.length).toBe(0);
  });
}
