import { expect, test } from "@playwright/test";

import type { PurchaseOrderDetail, PurchaseOrderShareState, PurchaseOrderSummary } from "../../src/lib/types";
import { authenticate, expectStatus, getRequest } from "./receipt-support";
import { createRequestViaApi, credentials, uniqueValue } from "./support";

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");

test("PO photos and private attachments can be uploaded and viewed on mobile and desktop", async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(90_000);
  await authenticate(page);
  const source = await createRequestViaApi(page, { submit: true });
  await authenticate(page, credentials.admin);
  await expectStatus(await page.request.post(`/api/purchase-requests/${source.id}/approval`, {
    data: { action: "APPROVED", comment: "Approved for PO attachment test" },
  }), 200);
  await authenticate(page, credentials.purchasing);
  const approved = await getRequest(page, source.id);
  const issued = await page.request.post(`/api/purchase-requests/${source.id}/purchase-orders`, {
    data: { orders: [{ supplierName: uniqueValue("Photo supplier"), itemIds: approved.items.map((item) => item.id) }] },
  });
  await expectStatus(issued, 201);
  const orderId = ((await issued.json()) as { purchaseOrders: PurchaseOrderSummary[] }).purchaseOrders[0]!.id;
  const order = await (await page.request.get(`/api/purchase-orders/${orderId}`)).json() as PurchaseOrderDetail;
  const itemId = order.items[0]!.id;
  const photoName = "product-photo.png";
  const documentName = "private-quotation.txt";

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/purchase-orders/${orderId}`);
  await page.locator('a[href="#po-attachments"]').click();
  const panel = page.locator("#po-attachments");
  await expect(panel).toBeVisible();
  await panel.locator(`#po-item-photo-${itemId}`).setInputFiles({ name: photoName, mimeType: "image/png", buffer: pixel });
  await expect(panel.getByTestId("po-item-photos").getByRole("img", { name: photoName })).toBeVisible();
  await panel.locator("#po-document-files").setInputFiles({ name: documentName, mimeType: "text/plain", buffer: Buffer.from("Internal quote") });
  await expect(panel.getByTestId("po-document-attachment")).toContainText(documentName);
  await expect(panel.getByTestId("po-item-photos")).toContainText("1/3");
  await expect(panel).toContainText("1/5");

  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate(() => localStorage.setItem("theme", "system"));
      await page.reload();
      await expect(page.locator("html")).toHaveClass(new RegExp(colorScheme));
      await expect(panel.getByRole("img", { name: photoName })).toBeVisible();
      await expect.poll(() => panel.getByRole("img", { name: photoName }).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await panel.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`po-attachments-${viewport.width}-${colorScheme}.png`) });
    }
  }

  const shareResponse = await page.request.post(`/api/purchase-orders/${orderId}/share`, { data: {} });
  await expectStatus(shareResponse, 200);
  const share = await shareResponse.json() as PurchaseOrderShareState;
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const vendor = await context.newPage();
    const response = await vendor.goto(share.path!);
    expect(response?.status()).toBe(200);
    await vendor.locator('a[href="#shared-po-photos"]').click();
    await expect(vendor.locator("#shared-po-photos").getByRole("img", { name: photoName })).toBeVisible();
    await expect(vendor.getByText(documentName, { exact: true })).toHaveCount(0);
    expect(await response!.text()).not.toContain(documentName);
    await expect.poll(() => vendor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await context.close();
  }

  await panel.getByRole("button", { name: new RegExp(`ลบไฟล์ ${photoName}|Remove file ${photoName}`) }).click();
  await expect(panel.getByRole("img", { name: photoName })).toHaveCount(0);
  await expect(panel.getByTestId("po-document-attachment")).toContainText(documentName);
});
