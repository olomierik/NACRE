-- Miner earnings (M11): ledger rows credited to a miner instead of an account.

-- CreateIndex
CREATE INDEX "ledger_entries_miner_id_created_at_idx" ON "ledger_entries"("miner_id", "created_at");

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_miner_id_fkey" FOREIGN KEY ("miner_id") REFERENCES "miners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Every ledger row belongs to exactly one owner: a developer account or a miner.
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_one_owner"
  CHECK (("account_id" IS NULL) <> ("miner_id" IS NULL));
