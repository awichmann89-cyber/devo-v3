-- CreateEnum
CREATE TYPE "CostKind" AS ENUM ('FREELANCER', 'SUBHIRE', 'MERCHANDISE', 'TRANSPORT', 'OVERHEAD', 'OTHER');

-- CreateEnum
CREATE TYPE "PaymentAccountKind" AS ENUM ('BANK', 'CARD', 'PAYPAL', 'CASH', 'PRIVATE');

-- CreateEnum
CREATE TYPE "IncomingInvoiceStatus" AS ENUM ('INBOX', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "IncomingInvoiceSource" AS ENUM ('UPLOAD', 'MANUAL', 'EMAIL');

-- CreateTable
CREATE TABLE "Supplier" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contactPerson" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "address" TEXT,
    "iban" TEXT,
    "bic" TEXT,
    "vatId" TEXT,
    "country" TEXT NOT NULL DEFAULT 'DE',
    "defaultCostKind" "CostKind",
    "paymentTermDays" INTEGER,
    "personId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentAccount" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "PaymentAccountKind" NOT NULL DEFAULT 'BANK',
    "identifier" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentMethod" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncomingInvoice" (
    "id" TEXT NOT NULL,
    "docNumber" TEXT NOT NULL,
    "supplierId" TEXT,
    "number" TEXT,
    "costKind" "CostKind",
    "status" "IncomingInvoiceStatus" NOT NULL DEFAULT 'INBOX',
    "source" "IncomingInvoiceSource" NOT NULL DEFAULT 'UPLOAD',
    "invoiceDate" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueDate" TIMESTAMP(3),
    "servicePeriodStart" TIMESTAMP(3),
    "servicePeriodEnd" TIMESTAMP(3),
    "totalNet" DECIMAL(12,2),
    "totalVat" DECIMAL(12,2),
    "totalGross" DECIMAL(12,2),
    "vatPercent" DECIMAL(5,2),
    "reverseCharge" BOOLEAN NOT NULL DEFAULT false,
    "skontoPercent" DECIMAL(5,2),
    "skontoUntil" TIMESTAMP(3),
    "paymentReference" TEXT,
    "notes" TEXT,
    "fileName" TEXT,
    "mimeType" TEXT,
    "sizeBytes" INTEGER,
    "blobUrl" TEXT,
    "blobPathname" TEXT,
    "sha256" TEXT,
    "paidAt" TIMESTAMP(3),
    "paidAmount" DECIMAL(12,2),
    "paymentAccountId" TEXT,
    "paymentMethodId" TEXT,
    "dueNotifiedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IncomingInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_name_key" ON "Supplier"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_personId_key" ON "Supplier"("personId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAccount_name_key" ON "PaymentAccount"("name");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentMethod_name_key" ON "PaymentMethod"("name");

-- CreateIndex
CREATE UNIQUE INDEX "IncomingInvoice_docNumber_key" ON "IncomingInvoice"("docNumber");

-- CreateIndex
CREATE INDEX "IncomingInvoice_status_idx" ON "IncomingInvoice"("status");

-- CreateIndex
CREATE INDEX "IncomingInvoice_supplierId_idx" ON "IncomingInvoice"("supplierId");

-- CreateIndex
CREATE INDEX "IncomingInvoice_dueDate_idx" ON "IncomingInvoice"("dueDate");

-- CreateIndex
CREATE INDEX "IncomingInvoice_paidAt_idx" ON "IncomingInvoice"("paidAt");

-- CreateIndex
CREATE INDEX "IncomingInvoice_sha256_idx" ON "IncomingInvoice"("sha256");

-- AddForeignKey
ALTER TABLE "Supplier" ADD CONSTRAINT "Supplier_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingInvoice" ADD CONSTRAINT "IncomingInvoice_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingInvoice" ADD CONSTRAINT "IncomingInvoice_paymentAccountId_fkey" FOREIGN KEY ("paymentAccountId") REFERENCES "PaymentAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingInvoice" ADD CONSTRAINT "IncomingInvoice_paymentMethodId_fkey" FOREIGN KEY ("paymentMethodId") REFERENCES "PaymentMethod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncomingInvoice" ADD CONSTRAINT "IncomingInvoice_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Startbestand, damit „Als bezahlt markieren" sofort nutzbar ist. Alles davon
-- lässt sich in Einstellungen → Zahlungen umbenennen, ergänzen oder
-- deaktivieren.
INSERT INTO "PaymentAccount" ("id", "name", "kind", "isDefault", "sortOrder")
VALUES ('payacc_default_bank', 'Geschäftskonto', 'BANK', true, 0);

INSERT INTO "PaymentMethod" ("id", "name", "sortOrder") VALUES
  ('paymeth_transfer', 'Überweisung', 0),
  ('paymeth_debit', 'Lastschrift', 1),
  ('paymeth_card', 'Karte', 2),
  ('paymeth_paypal', 'PayPal', 3),
  ('paymeth_cash', 'Bar', 4);
