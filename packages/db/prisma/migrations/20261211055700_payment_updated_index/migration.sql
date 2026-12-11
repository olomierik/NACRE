-- Live feed polls payments changed since a cursor.
CREATE INDEX "Payment_projectId_updatedAt_idx" ON "Payment"("projectId", "updatedAt");
