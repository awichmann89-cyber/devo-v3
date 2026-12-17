-- Protokoll endgültig gelöschter Projekte (wer hat was wann gelöscht).
-- CreateTable
CREATE TABLE "ProjectPurgeLog" (
    "id" TEXT NOT NULL,
    "projectName" TEXT NOT NULL,
    "customerName" TEXT,
    "planningStart" TIMESTAMP(3) NOT NULL,
    "planningEnd" TIMESTAMP(3) NOT NULL,
    "quoteNumbers" TEXT[],
    "orderConfirmationNumbers" TEXT[],
    "invoiceNumbers" TEXT[],
    "trashedAt" TIMESTAMP(3) NOT NULL,
    "trashedByName" TEXT,
    "purgedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "purgedById" TEXT,
    "purgedByName" TEXT NOT NULL,

    CONSTRAINT "ProjectPurgeLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectPurgeLog_purgedAt_idx" ON "ProjectPurgeLog"("purgedAt");

-- AddForeignKey
ALTER TABLE "ProjectPurgeLog" ADD CONSTRAINT "ProjectPurgeLog_purgedById_fkey" FOREIGN KEY ("purgedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
