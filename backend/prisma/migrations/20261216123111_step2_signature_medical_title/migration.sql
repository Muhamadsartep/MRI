-- AlterTable
ALTER TABLE "Case" ADD COLUMN     "signedById" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "medicalTitle" TEXT,
ADD COLUMN     "signaturePath" TEXT;

-- AddForeignKey
ALTER TABLE "Case" ADD CONSTRAINT "Case_signedById_fkey" FOREIGN KEY ("signedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: reports signed before this migration only stored the signer's display name. Link them to the user
-- when exactly one doctor/admin account has that full name (ambiguous or unknown names stay NULL = no stamp).
UPDATE "Case" AS c
SET "signedById" = u."id"
FROM "User" AS u
WHERE c."lockedAt" IS NOT NULL
  AND c."reportText" IS NOT NULL
  AND c."doctorName" IS NOT NULL
  AND u."fullName" = c."doctorName"
  AND u."role" IN ('DOCTOR', 'ADMIN')
  AND (
    SELECT COUNT(*) FROM "User" AS u2
    WHERE u2."fullName" = c."doctorName" AND u2."role" IN ('DOCTOR', 'ADMIN')
  ) = 1;
