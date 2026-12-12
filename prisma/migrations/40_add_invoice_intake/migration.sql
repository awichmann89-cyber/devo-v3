-- CreateEnum
CREATE TYPE "InvoiceExtractionStatus" AS ENUM ('NONE', 'PENDING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "InvoiceExtractionMethod" AS ENUM ('E_INVOICE', 'AI');

-- CreateEnum
CREATE TYPE "InboundEmailStatus" AS ENUM ('PROCESSING', 'PROCESSED', 'NO_ATTACHMENT', 'FAILED');

-- AlterTable
ALTER TABLE "IncomingInvoice" ADD COLUMN     "extraction" JSONB,
ADD COLUMN     "extractionError" TEXT,
ADD COLUMN     "extractionMethod" "InvoiceExtractionMethod",
ADD COLUMN     "extractionStartedAt" TIMESTAMP(3),
ADD COLUMN     "extractionStatus" "InvoiceExtractionStatus" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "inboundEmailId" TEXT;

-- CreateTable
CREATE TABLE "InboundEmail" (
    "id" TEXT NOT NULL,
    "resendEmailId" TEXT NOT NULL,
    "messageId" TEXT,
    "fromAddress" TEXT NOT NULL,
    "subject" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "InboundEmailStatus" NOT NULL DEFAULT 'PROCESSING',
    "note" TEXT,
    "dismissedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboundEmail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InboundEmail_resendEmailId_key" ON "InboundEmail"("resendEmailId");

-- CreateIndex
CREATE INDEX "InboundEmail_status_idx" ON "InboundEmail"("status");

-- CreateIndex
CREATE INDEX "IncomingInvoice_inboundEmailId_idx" ON "IncomingInvoice"("inboundEmailId");

-- AddForeignKey
ALTER TABLE "IncomingInvoice" ADD CONSTRAINT "IncomingInvoice_inboundEmailId_fkey" FOREIGN KEY ("inboundEmailId") REFERENCES "InboundEmail"("id") ON DELETE SET NULL ON UPDATE CASCADE;

