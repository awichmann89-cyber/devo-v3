-- CreateEnum
CREATE TYPE "VatInterval" AS ENUM ('MONTH', 'QUARTER');

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "vatReturnId" TEXT;

-- AlterTable
ALTER TABLE "IncomingInvoice" ADD COLUMN     "vatReturnId" TEXT;

-- CreateTable
CREATE TABLE "VatPeriodRule" (
    "id" TEXT NOT NULL,
    "fromYear" INTEGER NOT NULL,
    "interval" "VatInterval" NOT NULL,
    "extension" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VatPeriodRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VatReturn" (
    "id" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "periodStart" TEXT NOT NULL,
    "periodEnd" TEXT NOT NULL,
    "filedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "filedById" TEXT,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VatReturn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxExport" (
    "id" TEXT NOT NULL,
    "rangeStart" TEXT NOT NULL,
    "rangeEnd" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "blobUrl" TEXT NOT NULL,
    "blobPathname" TEXT NOT NULL,
    "counts" JSONB NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaxExport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VatPeriodRule_fromYear_key" ON "VatPeriodRule"("fromYear");

-- CreateIndex
CREATE UNIQUE INDEX "VatReturn_periodKey_key" ON "VatReturn"("periodKey");

-- CreateIndex
CREATE INDEX "TaxExport_createdAt_idx" ON "TaxExport"("createdAt");

-- CreateIndex
CREATE INDEX "Invoice_vatReturnId_idx" ON "Invoice"("vatReturnId");

-- CreateIndex
CREATE INDEX "IncomingInvoice_vatReturnId_idx" ON "IncomingInvoice"("vatReturnId");

-- CreateIndex
CREATE INDEX "IncomingInvoice_invoiceDate_idx" ON "IncomingInvoice"("invoiceDate");

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_vatReturnId_fkey" FOREIGN KEY ("vatReturnId") REFERENCES "VatReturn"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingInvoice" ADD CONSTRAINT "IncomingInvoice_vatReturnId_fkey" FOREIGN KEY ("vatReturnId") REFERENCES "VatReturn"("id") ON DELETE SET NULL ON UPDATE CASCADE;

