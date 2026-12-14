-- AlterTable
ALTER TABLE "Holiday" ADD COLUMN "rangeId" TEXT;

-- CreateIndex
CREATE INDEX "Holiday_rangeId_idx" ON "Holiday"("rangeId");
