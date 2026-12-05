-- M18: GPU marketplace listings (owner-priced miner endpoints).
CREATE TYPE "ListingStatus" AS ENUM ('listed', 'delisted');

CREATE TABLE "listings" (
    "id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "miner_id" UUID NOT NULL,
    "price_in_micros_per_1m" BIGINT NOT NULL,
    "price_out_micros_per_1m" BIGINT NOT NULL,
    "status" "ListingStatus" NOT NULL DEFAULT 'listed',
    "delisted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "listings_pkey" PRIMARY KEY ("id"),
    -- Prices are non-negative integers; the API also caps them at the model's list price.
    CONSTRAINT "listings_prices_nonnegative"
      CHECK ("price_in_micros_per_1m" >= 0 AND "price_out_micros_per_1m" >= 0)
);

CREATE UNIQUE INDEX "listings_provider_id_key" ON "listings"("provider_id");
CREATE INDEX "listings_miner_id_idx" ON "listings"("miner_id");
CREATE INDEX "listings_status_idx" ON "listings"("status");

ALTER TABLE "listings" ADD CONSTRAINT "listings_provider_id_fkey"
  FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "listings" ADD CONSTRAINT "listings_miner_id_fkey"
  FOREIGN KEY ("miner_id") REFERENCES "miners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Supabase exposes the public schema through its Data API: RLS on, no policies.
ALTER TABLE "listings" ENABLE ROW LEVEL SECURITY;
