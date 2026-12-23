import { expect, test } from "@playwright/test";
import { createRequestViaApi, credentials, signIn, switchUser } from "./support";

test("PR review is explicit, preserves edits after cancel, and retains them after a failed submit", async ({ page }) => {
  await signIn(page);
  await page.goto("/purchase-requests/new");
  await page.locator("#reason").fill("Equipment for the packaging team");
  await page.locator('input[name="items.0.itemName"]').fill("Packaging tape");
  let writes = 0;
  await page.route("**/api/purchase-requests", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    writes++;
    await route.fulfill({ status: 500, json: { error: "Test save failed" } });
  });
  const submit = page.getByRole("button", { name: /บันทึกและส่งอนุมัติ|save and submit/i });
  await submit.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Packaging tape");
  await expect(dialog).toContainText(/ยังไม่ระบุราคา|price not specified/i);
  expect(writes).toBe(0);
  await dialog.getByRole("button", { name: /กลับไปแก้ไข|back to editing/i }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#reason")).toHaveValue("Equipment for the packaging team");
  await submit.click();
  await page.getByTestId("confirm-pr-submit").click();
  await expect(page.getByTestId("confirm-pr-submit")).toBeEnabled();
  expect(writes).toBe(1);
  await dialog.getByRole("button", { name: /กลับไปแก้ไข|back to editing/i }).click();
  await expect(page.locator('input[name="items.0.itemName"]')).toHaveValue("Packaging tape");
});

test("PR form protects unsaved edits on internal navigation and allows confirmed leaving", async ({ page }) => {
  await signIn(page);
  await page.goto("/purchase-requests/new");
  await page.locator("#reason").fill("Preserve unsaved purchase request details");
  const home = page.locator('nav a[href="/dashboard"]').first();
  page.once("dialog", (dialog) => dialog.dismiss());
  await home.click();
  await expect(page).toHaveURL(/\/purchase-requests\/new$/);
  await expect(page.locator("#reason")).toHaveValue("Preserve unsaved purchase request details");
  page.once("dialog", (dialog) => dialog.accept());
  await home.click();
  await expect(page).toHaveURL(/\/dashboard$/);
});

test("invalid PR fields announce their errors and focus the error summary", async ({ page }) => {
  await signIn(page);
  await page.goto("/purchase-requests/new");
  await expect(page.locator("#department")).toHaveAccessibleName(/^(แผนก|Department)$/);
  await expect(page.locator("#urgency")).toHaveAccessibleName(/^(ความเร่งด่วน|Priority)$/);
  await page.locator("#requestDate").fill("");
  await page.locator('input[name="items.0.quantity"]').fill("0");
  await page.locator('input[name="items.0.unitPrice"]').fill("-1");
  await page.getByRole("button", { name: /^(บันทึกและส่งอนุมัติ|Save and submit)$/i }).click();
  await expect(page.locator("#pr-form-errors")).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  for (const selector of ["#requestDate", "#reason", 'input[name="items.0.itemName"]', 'input[name="items.0.quantity"]', 'input[name="items.0.unitPrice"]']) {
    const field = page.locator(selector);
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription(/\S/);
  }
  await expect(page.locator("#department")).toHaveAttribute("aria-invalid", "false");
});

test("the attachment drop area opens a localized file chooser by click and keyboard", async ({ page }) => {
  await signIn(page);
  await page.goto("/purchase-requests/new");
  const input = page.locator("#attachments");
  const picker = page.getByRole("button", { name: /เลือกไฟล์หรือลากไฟล์มาวาง|Choose files or drop them here/i });
  await expect(input).toBeHidden();
  for (const [index, activate] of [() => picker.click(), () => picker.press("Enter"), () => picker.press("Space")].entries()) {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), activate()]);
    const name = `quote-${index}.txt`;
    await chooser.setFiles({ name, mimeType: "text/plain", buffer: Buffer.from("quote") });
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  }
});

test("mobile PR sections retain every field and distinguish a missing price from zero", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.goto("/purchase-requests/new");
  await expect(page.getByText(/ขั้นที่ 1\/3|Step 1\/3/)).toBeVisible();
  const save = await page.getByRole("button", { name: /^(บันทึกร่าง|Save draft)$/i }).boundingBox();
  const submit = await page.getByRole("button", { name: /^(บันทึกและส่งอนุมัติ|Save and submit)$/i }).boundingBox();
  expect(save?.y).toBe(submit?.y);
  expect(save?.height).toBeGreaterThanOrEqual(44);
  expect(submit?.height).toBeGreaterThanOrEqual(44);
  await page.getByRole("button", { name: /2\. รายการและไฟล์แนบ|2\. Items and attachments/i }).click();
  await expect(page.locator('input[name="items.0.itemName"]')).toBeVisible();
  await expect(page.locator('input[name="items.0.description"]')).toBeVisible();
  await expect(page.locator('input[name="items.0.supplierName"]')).toBeVisible();
  await expect(page.locator("#attachments")).toBeAttached();
  await expect(page.locator("#pr-form-review")).toContainText(/ยอดรวมเฉพาะรายการที่มีราคา|subtotal of priced items/i);
  await page.locator('input[name="items.0.unitPrice"]').fill("0");
  await expect(page.locator("#pr-form-review")).not.toContainText(/ยอดรวมเฉพาะรายการที่มีราคา|subtotal of priced items/i);
  const width = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, viewport: window.innerWidth }));
  expect(width.content).toBeLessThanOrEqual(width.viewport);
});


test("adding and removing PR rows keeps the remaining item details on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.goto("/purchase-requests/new");
  await page.locator("#reason").fill("Synthetic item row regression");
  await page.getByRole("button", { name: /2\. รายการและไฟล์แนบ|2\. Items and attachments/i }).click();
  const items = page.getByTestId("pr-item-row");
  await expect(items).toHaveCount(1);
  await items.first().locator('input[name$=".itemName"]').fill("Spare item");
  await page.getByRole("button", { name: /^(เพิ่มรายการ|Add item)$/i }).click();
  await expect(items).toHaveCount(2);
  const retained = items.nth(1);
  for (const [field, value] of Object.entries({ itemName: "Packing tape", quantity: "3", unit: "roll", unitPrice: "12.50", description: "50 mm tape", supplierName: "Synthetic supplier" })) {
    await retained.locator(`input[name$=".${field}"]`).fill(value);
  }
  await items.first().getByRole("button", { name: /^(ลบรายการ|Remove item)$/i }).click();
  await expect(items).toHaveCount(1);
  for (const [field, value] of Object.entries({ itemName: "Packing tape", quantity: "3", unit: "roll", unitPrice: "12.50", description: "50 mm tape", supplierName: "Synthetic supplier" })) {
    await expect(items.first().locator(`input[name$=".${field}"]`)).toHaveValue(value);
  }
  await expect(items.first().locator('input[id$="-total"]')).toHaveValue(/37\.50/);
});

test("copying a PR prefills editable items but requires a new reason and creates a separate draft", async ({ page }) => {
  await signIn(page);
  const source = await createRequestViaApi(page, {
    reason: "Original reason for the PR copy fixture",
    itemName: "Packing tape from the original PR",
    description: "50 mm roll",
    supplierName: "Synthetic supplier",
    urgency: "HIGH",
  });
  await page.goto(source.url);
  await page.getByRole("link", { name: /^(คัดลอก PR|Copy PR)$/i }).click();
  await expect(page).toHaveURL(/\/purchase-requests\/new\?copyFrom=/);
  await expect(page.locator("#reason")).toHaveValue("");
  for (const [field, value] of Object.entries({
    itemName: source.itemName,
    description: "50 mm roll",
    supplierName: "Synthetic supplier",
    quantity: "2",
    unit: "ชิ้น",
    unitPrice: "1250",
  })) {
    await expect(page.locator(`input[name="items.0.${field}"]`)).toHaveValue(value);
  }

  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/purchase-requests") writes++;
  });
  await page.getByRole("button", { name: /^(บันทึกและส่งอนุมัติ|Save and submit)$/i }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/กรุณาระบุเหตุผลอย่างน้อย 10 ตัวอักษร|Please enter a reason with at least 10 characters/i)).toBeVisible();
  expect(writes).toBe(0);

  const newReason = "New reason typed for this copied purchase request";
  await page.locator("#reason").fill(newReason);
  await page.locator('input[name="items.0.quantity"]').fill("3");
  const created = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/api/purchase-requests");
  await page.getByRole("button", { name: /^(บันทึกร่าง|Save draft)$/i }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  // Saving navigates immediately; read the new ID from the resulting detail page
  // rather than racing the browser's disposal of the original response body.
  await expect(page).toHaveURL(/\/purchase-requests\/(?!new$)[^/?]+$/);
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  expect(id).not.toBe(source.id);

  const copyResponse = await page.request.get(`/api/purchase-requests/${id}`);
  expect(copyResponse.ok()).toBe(true);
  const copy = await copyResponse.json();
  expect(copy).toMatchObject({ status: "DRAFT", reason: newReason, urgency: "NORMAL", attachments: [] });
  expect(copy.prNumber).not.toBe(source.prNumber);
  expect(copy.items).toMatchObject([{ itemName: source.itemName, quantity: 3, unitPrice: 1250, amount: 3750 }]);
  const original = await (await page.request.get(`/api/purchase-requests/${source.id}`)).json();
  expect(original.reason).toBe(source.reason);
  expect(original.items[0].quantity).toBe(2);
  expect(copy.items[0].id).not.toBe(original.items[0].id);
});

test("the copy form does not expose another employee's private PR", async ({ page }) => {
  await signIn(page);
  const source = await createRequestViaApi(page, { itemName: "Private copy fixture item" });
  await switchUser(page, credentials.employee2);
  const originalResponse = await page.request.get(`/api/purchase-requests/${source.id}`);
  expect(originalResponse.status()).toBe(403);
  await page.goto(`/purchase-requests/new?copyFrom=${source.id}`);
  await expect(page.locator("#reason")).toHaveCount(0);
  await expect(page.getByText(source.itemName, { exact: true })).toHaveCount(0);
});
