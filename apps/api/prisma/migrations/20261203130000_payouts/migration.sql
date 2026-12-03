-- Payouts (M12): weekly PRL payout batches, a reversal ledger type, and the payout address hold.

-- CreateEnum
CREATE TYPE "PayoutBatchStatus" AS ENUM ('draft', 'approved', 'signing', 'broadcast', 'confirmed', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "PayoutStatus" AS ENUM ('pending', 'approved', 'broadcast', 'confirmed', 'failed', 'excluded', 'cancelled');

-- AlterEnum
ALTER TYPE "LedgerType" ADD VALUE 'payout_reversal';

-- AlterTable
ALTER TABLE "miners" ADD COLUMN     "payout_address_changed_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "payout_batches" (
    "id" UUID NOT NULL,
    "status" "PayoutBatchStatus" NOT NULL DEFAULT 'draft',
    "usd_micros_per_prl" BIGINT,
    "total_micros" BIGINT NOT NULL DEFAULT 0,
    "total_grains" BIGINT,
    "payload" TEXT,
    "signature" TEXT,
    "txid" TEXT,
    "raw_tx" TEXT,
    "fee_grains" BIGINT,
    "failure_reason" TEXT,
    "created_by_id" UUID,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "broadcast_at" TIMESTAMPTZ(3),
    "confirmed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payout_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payouts" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "miner_id" UUID NOT NULL,
    "amount_micros" BIGINT NOT NULL,
    "amount_grains" BIGINT,
    "address" TEXT NOT NULL,
    "first_payout" BOOLEAN NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payouts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payout_batches_txid_key" ON "payout_batches"("txid");

-- CreateIndex
CREATE INDEX "payout_batches_status_created_at_idx" ON "payout_batches"("status", "created_at");

-- CreateIndex
CREATE INDEX "payouts_miner_id_created_at_idx" ON "payouts"("miner_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payouts_batch_id_miner_id_key" ON "payouts"("batch_id", "miner_id");

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "payout_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_miner_id_fkey" FOREIGN KEY ("miner_id") REFERENCES "miners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Existing payout addresses count from the miner's last update.
UPDATE "miners" SET "payout_address_changed_at" = "updated_at" WHERE "payout_address" IS NOT NULL;

-- Payouts are positive amounts.
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_amount_positive"
  CHECK ("amount_micros" > 0 AND ("amount_grains" IS NULL OR "amount_grains" > 0));
