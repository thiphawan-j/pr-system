ALTER TABLE "PurchaseRequestAttachment" ADD COLUMN "purchaseRequestItemId" TEXT;
CREATE INDEX "PurchaseRequestAttachment_purchaseRequestItemId_idx" ON "PurchaseRequestAttachment"("purchaseRequestItemId");
ALTER TABLE "PurchaseRequestAttachment" ADD CONSTRAINT "PurchaseRequestAttachment_purchaseRequestItemId_fkey" FOREIGN KEY ("purchaseRequestItemId") REFERENCES "PurchaseRequestItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PurchaseOrderAttachment" (
  "id" TEXT NOT NULL,
  "purchaseOrderId" TEXT NOT NULL,
  "purchaseOrderItemId" TEXT,
  "isItemPhoto" BOOLEAN NOT NULL DEFAULT false,
  "uploadedById" TEXT NOT NULL,
  "originalName" TEXT NOT NULL,
  "storedName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "storagePath" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PurchaseOrderAttachment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PurchaseOrderAttachment_purchaseOrderId_createdAt_idx" ON "PurchaseOrderAttachment"("purchaseOrderId", "createdAt");
CREATE INDEX "PurchaseOrderAttachment_purchaseOrderItemId_idx" ON "PurchaseOrderAttachment"("purchaseOrderItemId");
CREATE INDEX "PurchaseOrderAttachment_uploadedById_idx" ON "PurchaseOrderAttachment"("uploadedById");
ALTER TABLE "PurchaseOrderAttachment" ADD CONSTRAINT "PurchaseOrderAttachment_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PurchaseOrderAttachment" ADD CONSTRAINT "PurchaseOrderAttachment_purchaseOrderItemId_fkey" FOREIGN KEY ("purchaseOrderItemId") REFERENCES "PurchaseOrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PurchaseOrderAttachment" ADD CONSTRAINT "PurchaseOrderAttachment_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
