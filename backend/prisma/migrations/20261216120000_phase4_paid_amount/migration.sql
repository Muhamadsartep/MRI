-- Exact payment tracking: how much of finalPrice has really been collected.
ALTER TABLE "Case" ADD COLUMN "paidAmount" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- Backfill: fully paid cases have collected everything; UNPAID and (previously untracked) PARTIAL cases start at 0.
UPDATE "Case" SET "paidAmount" = "finalPrice" WHERE "paymentStatus" = 'PAID';
UPDATE "Case" SET "paidAmount" = 0 WHERE "paymentStatus" IN ('UNPAID', 'PARTIAL');
