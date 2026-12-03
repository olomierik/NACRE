-- Pearl chain index (M7): every output on the best chain plus the mempool.
-- CreateTable
CREATE TABLE "chain_blocks" (
    "height" INTEGER NOT NULL,
    "hash" TEXT NOT NULL,
    "prev_hash" TEXT NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL,
    "tx_count" INTEGER NOT NULL,

    CONSTRAINT "chain_blocks_pkey" PRIMARY KEY ("height")
);

-- CreateTable
CREATE TABLE "chain_txouts" (
    "txid" TEXT NOT NULL,
    "vout" INTEGER NOT NULL,
    "address" TEXT,
    "value_grains" BIGINT NOT NULL,
    "script_hex" TEXT NOT NULL,
    "height" INTEGER,
    "coinbase" BOOLEAN NOT NULL DEFAULT false,
    "spent_by_txid" TEXT,
    "spent_by_vin" INTEGER,
    "spent_height" INTEGER,

    CONSTRAINT "chain_txouts_pkey" PRIMARY KEY ("txid","vout")
);

-- CreateIndex
CREATE UNIQUE INDEX "chain_blocks_hash_key" ON "chain_blocks"("hash");

-- CreateIndex
CREATE INDEX "chain_txouts_address_idx" ON "chain_txouts"("address");

-- CreateIndex
CREATE INDEX "chain_txouts_height_idx" ON "chain_txouts"("height");

-- CreateIndex
CREATE INDEX "chain_txouts_spent_height_idx" ON "chain_txouts"("spent_height");

-- CreateIndex
CREATE INDEX "chain_txouts_spent_by_txid_idx" ON "chain_txouts"("spent_by_txid");


-- Supabase hardening (see init migration): RLS on, no policies, client grants revoked.
ALTER TABLE "chain_blocks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chain_txouts" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "chain_blocks", "chain_txouts" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "chain_blocks", "chain_txouts" FROM authenticated;
  END IF;
END
$$;
