-- DropIndex
DROP INDEX "Case_status_idx";

-- AlterTable
ALTER TABLE "Case" ADD COLUMN     "assignedDoctorId" TEXT;

-- CreateIndex
CREATE INDEX "Case_assignedDoctorId_status_idx" ON "Case"("assignedDoctorId", "status");

-- CreateIndex
CREATE INDEX "Case_status_createdAt_idx" ON "Case"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "Case" ADD CONSTRAINT "Case_assignedDoctorId_fkey" FOREIGN KEY ("assignedDoctorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
