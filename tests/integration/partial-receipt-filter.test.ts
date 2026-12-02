import assert from "node:assert/strict";
import test from "node:test";
import { getDb } from "../../src/server/db";
import { getReportSummary, listPurchaseRequests, listPurchaseRequestsPage } from "../../src/server/purchase-requests/purchase-request.service";
import { purchaseRequestFiltersSchema, purchaseRequestListFiltersSchema } from "../../src/server/purchase-requests/purchase-request.schemas";
import { purchaseRequestListStatusFilters } from "../../src/lib/types";

test("partial receipt filters partition ordered rows, preserve preset/search/pagination and visibility", async () => {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.endsWith("_e2e"));
  const db = getDb();
  try {
    const purchasing = await db.user.findUniqueOrThrow({ where: { email: "purchasing@demo.local" } });
    const employee = await db.user.findUniqueOrThrow({ where: { email: "employee@demo.local" } });
    const other = await db.user.findUniqueOrThrow({ where: { email: "employee2@demo.local" } });
    const marker = `QA-PARTIAL-${Date.now()}`;
    async function fixture(label: string, state: "ordered" | "partial" | "waiting" | "completed" | "closure", requesterId = employee.id) {
      const settled = state === "waiting" || state === "completed";
      const received = state === "partial" ? 4 : settled ? 10 : 0;
      const row = await db.purchaseRequest.create({ data: {
        prNumber: `${marker}-${label}`, reason: marker, requesterId, department: "Operations",
        status: state === "completed" ? "COMPLETED" : "ORDERED", totalAmount: 100,
        receivedAt: settled ? new Date() : null, completedAt: state === "completed" ? new Date() : null,
        items: { create: { itemName: "วัสดุจำลอง 10 ชิ้น", quantity: 10, unitPrice: 10, amount: 100, receivedQuantity: received } },
      }, include: { items: true } });
      if (received || state === "closure") await db.purchaseRequestReceipt.create({ data: {
        purchaseRequestId: row.id, recordedById: purchasing.id, receivedDate: new Date(),
        action: state === "closure" ? "CLOSE_REMAINDER" : "RECEIVED",
        items: { create: { itemId: row.items[0].id, quantity: received || 1 } },
      } });
      return row;
    }
    const ordered = await fixture("ordered", "ordered");
    const closure = await fixture("closure-only", "closure");
    const partial = [];
    for (let i = 0; i < 12; i++) partial.push(await fixture(`partial-${i}`, "partial"));
    const waiting = await fixture("waiting", "waiting");
    const completed = await fixture("completed", "completed");
    const foreign = await fixture("foreign", "partial", other.id);
    const query = (status: string[], page = 1, preset?: "awaiting_receipt") => listPurchaseRequestsPage(purchasing,
      purchaseRequestListFiltersSchema.parse({ query: marker, status, preset, sort: "pr_asc" }), { page, limit: 10 });
    const first = await query(["PARTIALLY_RECEIVED"]);
    const second = await query(["PARTIALLY_RECEIVED"], 2);
    assert.equal(first.totalCount, 13); assert.equal(first.items.length, 10); assert.equal(second.items.length, 3);
    assert.equal(new Set([...first.items, ...second.items].map(x => x.id)).size, 13);
    assert.ok([...first.items, ...second.items].every(x => x.hasPartialReceipt));
    assert.deepEqual(new Set((await query(["ORDERED"])).items.map(x => x.id)), new Set([ordered.id, closure.id]));
    assert.ok((await query(["ORDERED"])).items.every(x => !x.hasPartialReceipt));
    assert.deepEqual((await query(["AWAITING_RECEIPT_REFERENCES"])).items.map(x => x.id), [waiting.id]);
    assert.deepEqual((await query(["COMPLETED"])).items.map(x => x.id), [completed.id]);
    assert.equal((await query(["ORDERED", "PARTIALLY_RECEIVED"])).totalCount, 15);
    assert.equal((await query([], 1, "awaiting_receipt")).totalCount, 15);
    const reportFilters = purchaseRequestFiltersSchema.parse({ query: marker, status: "ORDERED", sort: "pr_asc" });
    const report = await getReportSummary(purchasing, reportFilters);
    assert.equal(report.totalRequests, 15);
    assert.equal(report.totalAmount, 1500);
    assert.deepEqual(new Set((await listPurchaseRequests(purchasing, reportFilters)).map(x => x.id)),
      new Set([ordered.id, closure.id, foreign.id, ...partial.map(x => x.id)]));
    assert.equal(purchaseRequestFiltersSchema.safeParse({ status: "PARTIALLY_RECEIVED" }).success, false);
    await assert.rejects(() => getReportSummary(purchasing, { query: marker, status: "PARTIALLY_RECEIVED" }));
    const mine = await listPurchaseRequestsPage(employee, purchaseRequestListFiltersSchema.parse({ query: foreign.prNumber, status: ["PARTIALLY_RECEIVED"] }), { page: 1, limit: 10 });
    assert.equal(mine.totalCount, 0);
    const position = purchaseRequestListStatusFilters.indexOf("ORDERED");
    assert.equal(purchaseRequestListStatusFilters[position + 1], "PARTIALLY_RECEIVED");
    console.log(`Synthetic UI marker: ${marker}`);
  } finally { await db.$disconnect(); await globalThis.prismaPoolSingleton?.end(); }
});
