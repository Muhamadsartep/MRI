-- Index-only migration. Run in a maintenance window: these builds take write locks.
BEGIN;

-- PostgreSQL's trusted extension enables indexed ILIKE/LIKE contains searches.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_id_idx" ON "AuditLog"("createdAt", "id");

-- CreateIndex
CREATE INDEX "AuditLog_action_createdAt_id_idx" ON "AuditLog"("action", "createdAt", "id");

-- CreateIndex
CREATE INDEX "Case_worklist_search_idx" ON "Case" USING GIN ("patientName" gin_trgm_ops, "patientCode" gin_trgm_ops, "patientPhone" gin_trgm_ops, "referringDoctor" gin_trgm_ops, "id" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Case_orthancStudyId_idx" ON "Case"("orthancStudyId");

-- CreateIndex
CREATE INDEX "Case_examCatalogId_idx" ON "Case"("examCatalogId");

-- Replaced by the left prefixes of the new audit indexes.
DROP INDEX "AuditLog_action_idx";
DROP INDEX "AuditLog_createdAt_idx";

COMMIT;
