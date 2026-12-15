-- AlterTable
ALTER TABLE "InboundEmail" ADD COLUMN     "keywordHits" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "MailKeywordRule" (
    "id" TEXT NOT NULL,
    "phrase" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailKeywordRule_pkey" PRIMARY KEY ("id")
);
