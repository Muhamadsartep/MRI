-- Public QR verification token (unique, URL-safe).
ALTER TABLE "Case" ADD COLUMN "reportToken" TEXT;

-- Backfill existing cases with an unguessable token: two random v4 UUIDs without dashes (64 hex chars).
UPDATE "Case"
SET "reportToken" = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
WHERE "reportToken" IS NULL;

CREATE UNIQUE INDEX "Case_reportToken_key" ON "Case"("reportToken");

-- Signed reports are locked from now on (previously only printing locked them): lock every report that
-- has already been signed, using its sign-off time.
UPDATE "Case"
SET "lockedAt" = COALESCE("reportedAt", "createdAt")
WHERE "lockedAt" IS NULL AND status IN ('REPORTED', 'PRINTED');

-- Addendum author columns become doctorId / doctorName (data is kept).
ALTER TABLE "CaseAddendum" RENAME COLUMN "authorId" TO "doctorId";
ALTER TABLE "CaseAddendum" RENAME COLUMN "authorName" TO "doctorName";