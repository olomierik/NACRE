-- M20: Nacre mining pool (shares, found blocks, coinbase payouts). Written by apps/pool.

-- CreateEnum
CREATE TYPE "PoolBlockStatus" AS ENUM ('submitted', 'accepted', 'rejected', 'mature', 'orphaned');

-- CreateTable
CREATE TABLE "pool_shares" (
    "id" BIGSERIAL NOT NULL,
    "address" TEXT NOT NULL,
    "worker" TEXT NOT NULL,
    "work" DECIMAL(78,0) NOT NULL,
    "share_bits" BIGINT NOT NULL,
    "height" INTEGER NOT NULL,
    "header_hash" TEXT NOT NULL,
    "is_block" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pool_shares_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pool_blocks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "height" INTEGER NOT NULL,
    "hash" TEXT NOT NULL,
    "reward_grains" BIGINT NOT NULL,
    "fee_grains" BIGINT NOT NULL,
    "finder_address" TEXT NOT NULL,
    "finder_worker" TEXT NOT NULL,
    "status" "PoolBlockStatus" NOT NULL DEFAULT 'submitted',
    "reject_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pool_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pool_payouts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "block_id" UUID NOT NULL,
    "address" TEXT NOT NULL,
    "grains" BIGINT NOT NULL,

    CONSTRAINT "pool_payouts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pool_shares_header_hash_key" ON "pool_shares"("header_hash");

-- CreateIndex
CREATE INDEX "pool_shares_address_created_at_idx" ON "pool_shares"("address", "created_at");

-- CreateIndex
CREATE INDEX "pool_shares_created_at_idx" ON "pool_shares"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "pool_blocks_hash_key" ON "pool_blocks"("hash");

-- CreateIndex
CREATE INDEX "pool_blocks_status_idx" ON "pool_blocks"("status");

-- CreateIndex
CREATE INDEX "pool_blocks_created_at_idx" ON "pool_blocks"("created_at");

-- CreateIndex
CREATE INDEX "pool_payouts_address_idx" ON "pool_payouts"("address");

-- CreateIndex
CREATE UNIQUE INDEX "pool_payouts_block_id_address_key" ON "pool_payouts"("block_id", "address");

-- AddForeignKey
ALTER TABLE "pool_payouts" ADD CONSTRAINT "pool_payouts_block_id_fkey" FOREIGN KEY ("block_id") REFERENCES "pool_blocks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Integer amounts only, never negative.
ALTER TABLE "pool_shares" ADD CONSTRAINT "pool_shares_work_positive" CHECK ("work" > 0);
ALTER TABLE "pool_blocks" ADD CONSTRAINT "pool_blocks_amounts_valid"
  CHECK ("reward_grains" > 0 AND "fee_grains" >= 0 AND "fee_grains" <= "reward_grains");
ALTER TABLE "pool_payouts" ADD CONSTRAINT "pool_payouts_grains_positive" CHECK ("grains" > 0);

-- Supabase exposes the public schema through its Data API: RLS on, no policies.
ALTER TABLE "pool_shares" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pool_blocks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pool_payouts" ENABLE ROW LEVEL SECURITY;
