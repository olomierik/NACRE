-- M19: listing fee paid in ETH on Robinhood Chain (quotes, payments, refunds).

-- CreateEnum
CREATE TYPE "ListingFeeStatus" AS ENUM ('pending', 'confirmed', 'rejected');

-- CreateEnum
CREATE TYPE "ListingFeeRefundReason" AS ENUM ('never_live', 'delisted');

-- CreateEnum
CREATE TYPE "ListingFeeRefundStatus" AS ENUM ('due', 'sent');

-- AlterTable
ALTER TABLE "listings" ADD COLUMN     "paid_through" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "listing_fee_quotes" (
    "id" UUID NOT NULL,
    "listing_id" UUID NOT NULL,
    "fee_usd_micros" BIGINT NOT NULL,
    "usd_micros_per_eth" BIGINT NOT NULL,
    "wei_amount" DECIMAL(78,0) NOT NULL,
    "pay_to" TEXT NOT NULL,
    "chain_id" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "listing_fee_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listing_fee_payments" (
    "id" UUID NOT NULL,
    "quote_id" UUID NOT NULL,
    "listing_id" UUID NOT NULL,
    "tx_hash" TEXT NOT NULL,
    "from_address" TEXT,
    "wei_amount" DECIMAL(78,0),
    "block_number" BIGINT,
    "block_time" TIMESTAMPTZ(3),
    "status" "ListingFeeStatus" NOT NULL DEFAULT 'pending',
    "reject_reason" TEXT,
    "period_start" TIMESTAMPTZ(3),
    "period_end" TIMESTAMPTZ(3),
    "confirmed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "listing_fee_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listing_fee_refunds" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "reason" "ListingFeeRefundReason" NOT NULL,
    "wei_amount" DECIMAL(78,0) NOT NULL,
    "to_address" TEXT NOT NULL,
    "status" "ListingFeeRefundStatus" NOT NULL DEFAULT 'due',
    "tx_hash" TEXT,
    "sent_by_id" UUID,
    "sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "listing_fee_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "listing_fee_quotes_listing_id_created_at_idx" ON "listing_fee_quotes"("listing_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "listing_fee_payments_quote_id_key" ON "listing_fee_payments"("quote_id");

-- CreateIndex
CREATE UNIQUE INDEX "listing_fee_payments_tx_hash_key" ON "listing_fee_payments"("tx_hash");

-- CreateIndex
CREATE INDEX "listing_fee_payments_listing_id_created_at_idx" ON "listing_fee_payments"("listing_id", "created_at");

-- CreateIndex
CREATE INDEX "listing_fee_payments_status_idx" ON "listing_fee_payments"("status");

-- CreateIndex
CREATE UNIQUE INDEX "listing_fee_refunds_tx_hash_key" ON "listing_fee_refunds"("tx_hash");

-- CreateIndex
CREATE INDEX "listing_fee_refunds_status_created_at_idx" ON "listing_fee_refunds"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "listing_fee_refunds_payment_id_key" ON "listing_fee_refunds"("payment_id");

-- AddForeignKey
ALTER TABLE "listing_fee_quotes" ADD CONSTRAINT "listing_fee_quotes_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_fee_payments" ADD CONSTRAINT "listing_fee_payments_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "listing_fee_quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_fee_payments" ADD CONSTRAINT "listing_fee_payments_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_fee_refunds" ADD CONSTRAINT "listing_fee_refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "listing_fee_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Integer amounts only, never negative.
ALTER TABLE "listing_fee_quotes" ADD CONSTRAINT "listing_fee_quotes_amounts_positive"
  CHECK ("wei_amount" > 0 AND "fee_usd_micros" > 0 AND "usd_micros_per_eth" > 0);
ALTER TABLE "listing_fee_refunds" ADD CONSTRAINT "listing_fee_refunds_amount_positive"
  CHECK ("wei_amount" > 0);

-- Supabase exposes the public schema through its Data API: RLS on, no policies.
ALTER TABLE "listing_fee_quotes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "listing_fee_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "listing_fee_refunds" ENABLE ROW LEVEL SECURITY;
