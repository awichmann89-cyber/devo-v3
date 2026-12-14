-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "costsFinalAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CostAllocation" (
    "id" TEXT NOT NULL,
    "incomingInvoiceId" TEXT NOT NULL,
    "projectId" TEXT,
    "costKind" "CostKind" NOT NULL,
    "amountNet" DECIMAL(12,2) NOT NULL,
    "invoiceId" TEXT,
    "note" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CostAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CostAllocation_incomingInvoiceId_idx" ON "CostAllocation"("incomingInvoiceId");

-- CreateIndex
CREATE INDEX "CostAllocation_projectId_idx" ON "CostAllocation"("projectId");

-- CreateIndex
CREATE INDEX "CostAllocation_invoiceId_idx" ON "CostAllocation"("invoiceId");

-- AddForeignKey
ALTER TABLE "CostAllocation" ADD CONSTRAINT "CostAllocation_incomingInvoiceId_fkey" FOREIGN KEY ("incomingInvoiceId") REFERENCES "IncomingInvoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CostAllocation" ADD CONSTRAINT "CostAllocation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CostAllocation" ADD CONSTRAINT "CostAllocation_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

