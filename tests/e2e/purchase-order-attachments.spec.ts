import { expect, test, type APIResponse, type Page } from "@playwright/test";

import type { PurchaseOrderAttachmentItem, PurchaseOrderDetail, PurchaseOrderShareState, PurchaseOrderSummary } from "../../src/lib/types";
import { authenticate, expectStatus, getRequest } from "./receipt-support";
import { credentials, type Credentials, uniqueValue } from "./support";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
const photo = (name: string) => ({ name, mimeType: "image/png", buffer: png });
const document = (name: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
type Upload = ReturnType<typeof photo>;

async function getOrder(page: Page, id: string) {
  const response = await page.request.get(`/api/purchase-orders/${id}`);
  await expectStatus(response, 200);
  return await response.json() as PurchaseOrderDetail;
}

async function issuedOrder(page: Page, owner: Credentials = credentials.employee, withPrMedia = false) {
  await authenticate(page, owner);
  const marker = uniqueValue("E2E-PO-MEDIA");
  const response = await page.request.post("/api/purchase-requests", { multipart: {
    payload: JSON.stringify({ requestDate: "2026-10-20", department: "Operations", reason: marker, urgency: "NORMAL", submit: true,
      items: ["A", "B"].map((line) => ({ itemName: `${marker}-${line}`, quantity: 2, unit: "ชิ้น", unitPrice: 10, amount: 20 })) }),
    ...(withPrMedia ? { attachments: document("PR-private.txt"), "itemPhotos:0": photo("PR-private.png") } : {}),
  } });
  await expectStatus(response, 200);
  const { id } = await response.json() as { id: string };
  await authenticate(page, credentials.approver);
  await expectStatus(await page.request.post(`/api/purchase-requests/${id}/approval`, { data: { action: "APPROVED" } }), 200);
  await authenticate(page, credentials.purchasing);
  const source = await getRequest(page, id);
  const issued = await page.request.post(`/api/purchase-requests/${id}/purchase-orders`, { data: {
    orders: [{ supplierName: uniqueValue("Media-supplier"), itemIds: source.items.map((item) => item.id) }],
  } });
  await expectStatus(issued, 201);
  const { purchaseOrders } = await issued.json() as { purchaseOrders: PurchaseOrderSummary[] };
  return { order: await getOrder(page, purchaseOrders[0]!.id), source };
}

function upload(page: Page, orderId: string, files: Upload[], itemId?: string) {
  const multipart = new FormData();
  if (itemId !== undefined) multipart.append("itemId", itemId);
  for (const file of files) multipart.append("attachments", new Blob([new Uint8Array(file.buffer)], { type: file.mimeType }), file.name);
  return page.request.post(`/api/purchase-orders/${orderId}/attachments`, { multipart });
}

async function newAttachments(response: APIResponse) {
  await expectStatus(response, 201);
  return (await response.json() as { attachments: PurchaseOrderAttachmentItem[] }).attachments;
}

const privatePath = (orderId: string, attachmentId: string) => `/api/purchase-orders/${orderId}/attachments/${attachmentId}`;
const publicPath = (share: PurchaseOrderShareState, attachmentId: string) => `${share.path!.replace("/shared/", "/api/shared/")}/attachments/${attachmentId}`;

async function shareOrder(page: Page, orderId: string) {
  const response = await page.request.post(`/api/purchase-orders/${orderId}/share`, { data: {} });
  await expectStatus(response, 200);
  return await response.json() as PurchaseOrderShareState;
}

test("PO media limits are independent of PR media and serialized across concurrent uploads", async ({ page, request }) => {
  const { order, source } = await issuedOrder(page, credentials.employee, true);
  expect(order.attachments).toEqual([]);
  expect(source.attachments).toHaveLength(2);
  const [firstItem, secondItem] = order.items;
  const docs = await newAttachments(await upload(page, order.id, Array.from({ length: 4 }, (_, index) => document(`doc-${index}.txt`))));
  expect(docs).toHaveLength(4);
  expect(docs.every((entry) => entry.itemId === null)).toBe(true);
  const racingUploads = await Promise.all([
    upload(page, order.id, [document("fifth-a.txt")]),
    upload(page, order.id, [document("fifth-b.txt")]),
  ]);
  expect(racingUploads.map((response) => response.status()).sort()).toEqual([201, 400]);
  const photos = await newAttachments(await upload(page, order.id, [photo("item-a.png"), photo("item-b.png"), photo("item-c.png")], firstItem!.id));
  expect(photos.every((entry) => entry.itemId === firstItem!.id)).toBe(true);
  await expectStatus(await upload(page, order.id, [photo("fourth.png")], firstItem!.id), 400);
  await expectStatus(await upload(page, order.id, [document("wrong-type.txt")], secondItem!.id), 400);
  await expectStatus(await upload(page, order.id, [{ name: "forged.png", mimeType: "image/png", buffer: Buffer.from("not an image") }], secondItem!.id), 400);
  await expectStatus(await upload(page, order.id, [photo("foreign.png")], source.items[0]!.id), 404);
  const [secondPhoto] = await newAttachments(await upload(page, order.id, [photo("second-item.png")], secondItem!.id));
  const current = await getOrder(page, order.id);
  expect(current.attachments).toHaveLength(9);
  expect(current.version).toBe(order.version);
  expect(current.revision).toBe(order.revision);
  expect(current.attachments?.every((entry) => !("storagePath" in entry) && !("storedName" in entry))).toBe(true);
  expect((await getRequest(page, source.id)).attachments).toEqual(source.attachments);

  const inline = await page.request.get(`${privatePath(order.id, photos[0]!.id)}?disposition=inline`);
  await expectStatus(inline, 200);
  expect(inline.headers()["content-disposition"]).toMatch(/^inline;/);
  expect(inline.headers()["cache-control"]).toContain("no-store");
  expect(inline.headers()["x-content-type-options"]).toBe("nosniff");
  expect(await inline.body()).toEqual(png);
  await expectStatus(await request.get(privatePath(order.id, photos[0]!.id)), 401);
  await authenticate(page, credentials.employee2);
  await expectStatus(await page.request.get(privatePath(order.id, photos[0]!.id)), 403);
  await authenticate(page, credentials.employee);
  await expectStatus(await page.request.get(privatePath(order.id, photos[0]!.id)), 200);
  await expectStatus(await upload(page, order.id, [photo("not-authorized.png")], secondItem!.id), 403);
  await expectStatus(await page.request.delete(privatePath(order.id, secondPhoto!.id)), 403);
  await authenticate(page, credentials.purchasing);
  await expectStatus(await page.request.delete(privatePath(order.id, secondPhoto!.id)), 204);
  await expectStatus(await page.request.get(privatePath(order.id, secondPhoto!.id)), 404);
});

test("shared PO capabilities serve only active item photos of that order", async ({ page, request }) => {
  const { order, source } = await issuedOrder(page, credentials.employee, true);
  const [firstPhoto] = await newAttachments(await upload(page, order.id, [photo("public-first.png")], order.items[0]!.id));
  const [secondPhoto] = await newAttachments(await upload(page, order.id, [photo("public-second.png")], order.items[1]!.id));
  const [internalDocument] = await newAttachments(await upload(page, order.id, [document("private-locked-document.txt")]));
  const other = await issuedOrder(page, credentials.employee2);
  const [otherPhoto] = await newAttachments(await upload(page, other.order.id, [photo("other-order.png")], other.order.items[0]!.id));
  const shared = await shareOrder(page, order.id);
  const publicImage = await request.get(`${publicPath(shared, firstPhoto!.id)}?disposition=inline`);
  await expectStatus(publicImage, 200);
  expect(publicImage.headers()["content-type"]).toContain("image/png");
  expect(publicImage.headers()["content-disposition"]).toMatch(/^inline;/);
  expect(publicImage.headers()["referrer-policy"]).toBe("no-referrer");
  expect(publicImage.headers()["cache-control"]).toContain("no-store");
  expect(await publicImage.body()).toEqual(png);
  for (const id of [internalDocument!.id, otherPhoto!.id, ...source.attachments.map((entry) => entry.id)]) {
    await expectStatus(await request.get(publicPath(shared, id)), 404);
  }

  const vendorHtml = await request.get(shared.path!);
  await expectStatus(vendorHtml, 200);
  const html = await vendorHtml.text();
  expect(html).toContain(firstPhoto!.originalName);
  expect(html).not.toContain(internalDocument!.originalName);
  expect(html).not.toContain(internalDocument!.id);
  expect(html).not.toContain("PR-private.png");
  expect(html).not.toContain("po-attachments/");

  // Removing a line through an approved commercial amendment must also
  // remove its public photo capability while keeping the retained line's photo.
  const proposed = await page.request.patch(`/api/purchase-orders/${order.id}`, { data: {
    expectedVersion: order.version, reason: "Remove one item that the supplier cannot deliver", supplier: { supplierName: order.supplierName },
    note: order.note ?? "", items: [order.items[1]!].map((item) => ({ id: item.id, itemName: item.itemName, description: item.description ?? "", quantity: item.quantity, unit: item.unit ?? "", unitPrice: item.unitPrice })),
  } });
  await expectStatus(proposed, 200);
  const pending = await proposed.json() as PurchaseOrderDetail;
  await authenticate(page, credentials.admin);
  await expectStatus(await page.request.post(`/api/purchase-orders/${order.id}/changes/${pending.pendingChangeId}/review`, { data: { expectedVersion: pending.version, action: "APPROVED" } }), 200);
  await expectStatus(await request.get(publicPath(shared, firstPhoto!.id)), 404);
  await expectStatus(await request.get(publicPath(shared, secondPhoto!.id)), 200);
  await expectStatus(await page.request.get(privatePath(order.id, firstPhoto!.id)), 404);
  await expectStatus(await page.request.delete(`/api/purchase-orders/${order.id}/share`, { data: { expectedShareId: shared.id } }), 200);
  await expectStatus(await request.get(publicPath(shared, secondPhoto!.id)), 404);
});
