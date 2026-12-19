-- AlterTable
ALTER TABLE "Case" ADD COLUMN     "examCatalogId" TEXT,
ADD COLUMN     "instanceCount" INTEGER,
ADD COLUMN     "patientCode" TEXT,
ADD COLUMN     "patientPhone" TEXT,
ADD COLUMN     "seriesCount" INTEGER,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'ZIP_UPLOAD',
ADD COLUMN     "studyDescription" TEXT;

-- Data fix before enforcing uniqueness: if several cases already point at the same DICOM study, keep
-- one (preferring a reported case, then the newest) and detach the others (their rows are preserved,
-- they just lose the viewer link) so the unique index below can be created.
UPDATE "Case" c
SET "studyInstanceUid" = NULL
FROM (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY "studyInstanceUid"
           ORDER BY ("reportText" IS NOT NULL) DESC, "createdAt" DESC, id
         ) AS rn
  FROM "Case"
  WHERE "studyInstanceUid" IS NOT NULL
) ranked
WHERE c.id = ranked.id AND ranked.rn > 1;

-- CreateIndex
CREATE UNIQUE INDEX "Case_studyInstanceUid_key" ON "Case"("studyInstanceUid");

-- CreateIndex
CREATE INDEX "Case_patientCode_idx" ON "Case"("patientCode");

-- CreateIndex
CREATE INDEX "Case_patientPhone_idx" ON "Case"("patientPhone");

-- AddForeignKey
ALTER TABLE "Case" ADD CONSTRAINT "Case_examCatalogId_fkey" FOREIGN KEY ("examCatalogId") REFERENCES "ExamCatalog"("id") ON DELETE SET NULL ON UPDATE CASCADE;

