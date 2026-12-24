import assert from "node:assert/strict";
import test from "node:test";

import { MAX_RECEIPT_QUANTITY, isReceiptQuantity, receiptQuantityFromUnits, receiptQuantityUnits, suggestMetricReceiptEquivalent } from "../../src/lib/receipt-quantity";

test("90 tonnes less 89.975 tonnes or 89,975 kg leaves exactly 0.025 tonnes", () => {
  const equivalent = suggestMetricReceiptEquivalent(89_975, "kg", "ตัน");
  assert.equal(equivalent, 89.975);
  assert.equal(receiptQuantityFromUnits(receiptQuantityUnits(90) - receiptQuantityUnits(equivalent!)), 0.025);
  assert.equal(suggestMetricReceiptEquivalent(25, "กก.", "ตัน"), 0.025);
  assert.equal(suggestMetricReceiptEquivalent(89.975, "ตัน", "กิโลกรัม"), 89_975);
});

test("exact metric suggestions recognize unit aliases, leave unknown and subprecision conversions manual", () => {
  assert.equal(suggestMetricReceiptEquivalent(25, " KG ", "tonne"), 0.025);
  assert.equal(suggestMetricReceiptEquivalent(1.234, "กิโลกรัม", "kg"), 1.234);
  assert.equal(suggestMetricReceiptEquivalent(0.001, "kg", "ตัน"), null);
  assert.equal(suggestMetricReceiptEquivalent(89_975.001, "kg", "ตัน"), null);
  assert.equal(suggestMetricReceiptEquivalent(1.25, "กล่อง", "ชิ้น"), null);
  assert.equal(suggestMetricReceiptEquivalent(0, "kg", "ตัน"), null);
  assert.equal(suggestMetricReceiptEquivalent(MAX_RECEIPT_QUANTITY, "ตัน", "kg"), null);
  assert.equal(isReceiptQuantity(89.975), true);
  assert.equal(isReceiptQuantity(89.9751), false);
});
