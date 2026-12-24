import { expect, test } from "@playwright/test";

import type { PurchaseRequestDetail } from "../../src/lib/types";
import { authenticate, expectStatus, getRequest } from "./receipt-support";
import { credentials, uniqueValue } from "./support";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");

const photo = (name: string, bytes = png) => new File([new Uint8Array(bytes)], name, { type: "image/png" });
const document = (name: string) => new File(["Supporting document"], name, { type: "text/plain" });

function makePayload() {
  return {
    requestDate: "2026-12-23",
    department: "Operations",
    reason: uniqueValue("Purchase request attachments"),
    urgency: "NORMAL",
    submit: false,
    items: ["First product", "Second product"].map((itemName) => ({ itemName, quantity: 1, unit: "pcs", unitPrice: 10, amount: 10 })),
  };
}

function editPayload(request: PurchaseRequestDetail) {
  return {
    requestDate: request.requestDate,
    department: request.department,
    reason: request.reason,
    urgency: request.urgency,
    submit: false,
    items: request.items.map(({ id, itemName, quantity, unit, unitPrice, amount }) => ({ id, itemName, quantity, unit, unitPrice, amount })),
  };
}

function multipart(payload: object, files: Array<[string, File]> = []) {
  const form = new FormData();
  form.set("payload", JSON.stringify(payload));
  files.forEach(([key, file]) => form.append(key, file));
  return { multipart: form };
}

function mediaSnapshot(request: PurchaseRequestDetail) {
  return request.attachments.map(({ id, itemId, originalName }) => ({ id, itemId, originalName })).sort((a, b) => a.id.localeCompare(b.id));
}

test("PR uploads enforce separate file caps and reject malformed photo uploads without creating a PR", async ({ page }) => {
  await authenticate(page);
  const payload = makePayload();
  const invalidUploads: Array<Array<[string, File]>> = [
    Array.from({ length: 6 }, (_, i) => ["attachments", document(`document-${i}.txt`)]),
    Array.from({ length: 4 }, (_, i) => ["itemPhotos:0", photo(`photo-${i}.png`)]),
    [["itemPhotos:2", photo("outside-rows.png")]],
    [["itemPhotos:01", photo("malformed-index.png")]],
    [["itemPhotos:0", document("not-an-image.txt")]],
    [["attachments", document("saved-first.txt")], ["itemPhotos:0", photo("invalid-signature.png", Buffer.from("Not a PNG"))]],
    [["itemPhotos:0", new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "active-image.svg", { type: "image/svg+xml" })]],
  ];
  for (const files of invalidUploads) {
    await expectStatus(await page.request.post("/api/purchase-requests", multipart(payload, files)), 400);
  }
  const response = await page.request.get("/api/purchase-requests", { params: { query: payload.reason } });
  await expectStatus(response, 200);
  expect((await response.json()).totalCount).toBe(0);
});

test("PR photos retain their line association across edits, enforce persisted limits, and follow PR permissions", async ({ page }) => {
  test.setTimeout(90_000);
  await authenticate(page);
  const payload = makePayload();
  const svg = new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "drawing.svg", { type: "image/svg+xml" });
  const files: Array<[string, File]> = [
    ...Array.from({ length: 4 }, (_, i): [string, File] => ["attachments", document(`document-${i}.txt`)]),
    ["attachments", svg],
    ...Array.from({ length: 3 }, (_, i): [string, File] => ["itemPhotos:0", photo(`first-${i}.png`)]),
    ["itemPhotos:1", photo("second.png")],
  ];
  const created = await page.request.post("/api/purchase-requests", multipart(payload, files));
  await expectStatus(created, 200);
  const { id } = (await created.json()) as { id: string };
  const endpoint = `/api/purchase-requests/${id}`;
  const original = await getRequest(page, id);
  expect(original.items.map((item) => item.itemName)).toEqual(["First product", "Second product"]);
  expect(original.attachments.filter((file) => !file.itemId)).toHaveLength(5);
  const firstItem = original.items[0]!;
  const secondItem = original.items[1]!;
  const firstPhotos = original.attachments.filter((file) => file.itemId === firstItem.id);
  expect(firstPhotos.map((file) => file.originalName).sort()).toEqual(["first-0.png", "first-1.png", "first-2.png"]);
  const secondPhoto = original.attachments.find((file) => file.itemId === secondItem.id)!;
  expect(secondPhoto.originalName).toBe("second.png");
  const photoPath = `${endpoint}/attachments/${firstPhotos[0]!.id}`;
  const preview = await page.request.get(`${photoPath}?disposition=inline`);
  await expectStatus(preview, 200);
  expect(preview.headers()["content-disposition"]).toContain("inline");
  expect(preview.headers()["cache-control"]).toContain("no-store");
  expect(preview.headers()["x-content-type-options"]).toBe("nosniff");
  expect(await preview.body()).toEqual(png);
  const svgAttachment = original.attachments.find((file) => file.originalName === "drawing.svg")!;
  const svgPreview = await page.request.get(`${endpoint}/attachments/${svgAttachment.id}?disposition=inline`);
  await expectStatus(svgPreview, 200);
  expect(svgPreview.headers()["content-disposition"]).toContain("attachment");

  // Editing may not exceed the persisted counts or borrow another row ID.
  await expectStatus(await page.request.patch(endpoint, multipart(editPayload(original), [["attachments", document("sixth.txt")]])), 400);
  await expectStatus(await page.request.patch(endpoint, multipart(editPayload(original), [["itemPhotos:0", photo("fourth.png")]])), 400);
  const foreignCreated = await page.request.post("/api/purchase-requests", multipart(makePayload()));
  await expectStatus(foreignCreated, 200);
  const foreign = await getRequest(page, (await foreignCreated.json()).id);
  const duplicatePayload = editPayload(original);
  duplicatePayload.items[1]!.id = firstItem.id;
  await expectStatus(await page.request.patch(endpoint, multipart(duplicatePayload, [["itemPhotos:1", photo("duplicate.png")]])), 400);
  const foreignPayload = editPayload(original);
  foreignPayload.items[1]!.id = foreign.items[0]!.id;
  await expectStatus(await page.request.patch(endpoint, multipart(foreignPayload, [["itemPhotos:1", photo("foreign.png")]])), 400);
  const unchanged = await getRequest(page, id);
  expect(mediaSnapshot(unchanged)).toEqual(mediaSnapshot(original));
  expect(unchanged.items).toEqual(original.items);
  await expectStatus(await page.request.get(`/api/purchase-requests/${foreign.id}/attachments/${firstPhotos[0]!.id}`), 404);

  await authenticate(page, credentials.employee2);
  const denied = await page.request.get(photoPath);
  await expectStatus(denied, 403);
  expect(await denied.text()).not.toContain(firstPhotos[0]!.originalName);
  await expectStatus(await page.request.delete(photoPath), 403);
  await expectStatus(await page.request.patch(endpoint, multipart(editPayload(original), [["itemPhotos:1", photo("unauthorized.png")]])), 403);
  await authenticate(page);

  // Replacing the draft lines must retain file IDs for retained items and
  // remove only the photos of an omitted item.
  const retainedPayload = editPayload(original);
  retainedPayload.items = [retainedPayload.items[0]!];
  await expectStatus(await page.request.patch(endpoint, multipart(retainedPayload)), 200);
  let current = await getRequest(page, id);
  expect(current.items).toHaveLength(1);
  expect(current.attachments.filter((file) => file.itemId === current.items[0]!.id).map((file) => file.id).sort()).toEqual(firstPhotos.map((file) => file.id).sort());
  expect(current.attachments.filter((file) => !file.itemId)).toHaveLength(5);
  await expectStatus(await page.request.get(`${endpoint}/attachments/${secondPhoto.id}`), 404);

  await expectStatus(await page.request.delete(photoPath), 200);
  const doc = current.attachments.find((file) => !file.itemId && file.mimeType === "text/plain")!;
  await expectStatus(await page.request.delete(`${endpoint}/attachments/${doc.id}`), 200);
  await expectStatus(await page.request.patch(endpoint, multipart(editPayload(current), [
    ["attachments", document("replacement.txt")],
    ["itemPhotos:0", photo("replacement.png")],
  ])), 200);
  current = await getRequest(page, id);
  expect(current.attachments.filter((file) => file.itemId === current.items[0]!.id)).toHaveLength(3);
  expect(current.attachments.filter((file) => !file.itemId)).toHaveLength(5);
  expect(current.attachments.some((file) => file.originalName === "replacement.png" && file.itemId === current.items[0]!.id)).toBe(true);
});
