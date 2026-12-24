-- Keep ordered quantities and financial calculations unchanged. Receipt and
-- closure balances use exact quantities with up to three decimal places.
BEGIN;

ALTER TABLE "PurchaseRequestItem"
  ALTER COLUMN "receivedQuantity" TYPE DECIMAL(13, 3),
  ALTER COLUMN "closedQuantity" TYPE DECIMAL(13, 3);

ALTER TABLE "PurchaseOrderItem"
  ALTER COLUMN "receivedQuantity" TYPE DECIMAL(13, 3),
  ALTER COLUMN "closedQuantity" TYPE DECIMAL(13, 3);

ALTER TABLE "PurchaseRequestReceiptItem"
  ALTER COLUMN "quantity" TYPE DECIMAL(13, 3),
  ADD COLUMN "unit" TEXT,
  ADD COLUMN "receivedQuantity" DECIMAL(13, 3),
  ADD COLUMN "receivedUnit" TEXT;

-- Preserve the unit alongside existing receipt lines. Issued PO lines take
-- precedence because their quantities are the receiving source when present.
UPDATE "PurchaseRequestReceiptItem" AS line
SET "unit" = CASE WHEN line."purchaseOrderItemId" IS NOT NULL THEN
  (SELECT item."unit" FROM "PurchaseOrderItem" AS item WHERE item."id" = line."purchaseOrderItemId")
ELSE
  (SELECT item."unit" FROM "PurchaseRequestItem" AS item WHERE item."id" = line."itemId")
END;

UPDATE "PurchaseRequestReceiptItem" AS line
SET "receivedQuantity" = line."quantity", "receivedUnit" = line."unit"
FROM "PurchaseRequestReceipt" AS receipt
WHERE line."receiptId" = receipt."id" AND receipt."action" = 'RECEIVED';

ALTER TABLE "PurchaseRequestReceiptItem"
  ADD CONSTRAINT "PurchaseRequestReceiptItem_receivedQuantity_positive"
    CHECK ("receivedQuantity" IS NULL OR "receivedQuantity" > 0);

COMMIT;
