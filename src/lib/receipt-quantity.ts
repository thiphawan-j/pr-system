export const MAX_RECEIPT_QUANTITY = 2_147_483_647;
export const RECEIPT_QUANTITY_SCALE = 1_000;

export function receiptQuantityUnits(value: number) {
  return Math.round(value * RECEIPT_QUANTITY_SCALE);
}

export function receiptQuantityFromUnits(value: number) {
  return value / RECEIPT_QUANTITY_SCALE;
}

export function isReceiptQuantity(value: number) {
  return Number.isFinite(value)
    && value >= 0
    && value <= MAX_RECEIPT_QUANTITY
    && receiptQuantityFromUnits(receiptQuantityUnits(value)) === value;
}

const metricWeightUnits: Readonly<Record<string, number | undefined>> = {
  "ตัน": 1_000,
  "ตันเมตริก": 1_000,
  "เมตริกตัน": 1_000,
  t: 1_000,
  tonne: 1_000,
  tonnes: 1_000,
  "metric ton": 1_000,
  "metric tons": 1_000,
  "metric tonne": 1_000,
  "metric tonnes": 1_000,
  "กิโลกรัม": 1,
  "กก": 1,
  "กก.": 1,
  kg: 1,
  kgs: 1,
  kilogram: 1,
  kilograms: 1,
};

export function suggestMetricReceiptEquivalent(value: number, receivedUnit: string, orderedUnit: string): number | null {
  if (!isReceiptQuantity(value) || value <= 0) return null;
  const receivedFactor = metricWeightUnits[receivedUnit.trim().toLowerCase()];
  const orderedFactor = metricWeightUnits[orderedUnit.trim().toLowerCase()];
  if (!receivedFactor || !orderedFactor) return null;

  const equivalentUnits = receiptQuantityUnits(value) * receivedFactor / orderedFactor;
  // Only suggest an exact conversion at the supported precision. Leave a
  // nonrepresentable equivalent for the operator to enter explicitly.
  if (!Number.isSafeInteger(equivalentUnits)) return null;
  const equivalent = receiptQuantityFromUnits(equivalentUnits);
  return isReceiptQuantity(equivalent) ? equivalent : null;
}
