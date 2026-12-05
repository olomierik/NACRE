-- CreateEnum
CREATE TYPE "MinerStatus" AS ENUM ('active', 'suspended');

-- CreateEnum
CREATE TYPE "PayoutAsset" AS ENUM ('PRL', 'USDT');

-- CreateEnum
CREATE TYPE "MinerCheckKind" AS ENUM ('onboarding', 'health', 'spot');

-- AlterTable
ALTER TABLE "models" ADD COLUMN     "miner_eligible" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "providers" ADD COLUMN     "health_failures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "last_health_at" TIMESTAMPTZ(3),
ADD COLUMN     "last_spot_check_at" TIMESTAMPTZ(3),
ADD COLUMN     "miner_id" UUID,
ADD COLUMN     "onboarded_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "miners" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "display_name" TEXT NOT NULL,
    "payout_address" TEXT,
    "payout_asset" "PayoutAsset" NOT NULL DEFAULT 'PRL',
    "status" "MinerStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "miners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "miner_checks" (
    "id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "kind" "MinerCheckKind" NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "latency_ms" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "miner_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "miners_user_id_key" ON "miners"("user_id");

-- CreateIndex
CREATE INDEX "miner_checks_provider_id_kind_created_at_idx" ON "miner_checks"("provider_id", "kind", "created_at");

-- CreateIndex
CREATE INDEX "providers_miner_id_idx" ON "providers"("miner_id");

-- AddForeignKey
ALTER TABLE "providers" ADD CONSTRAINT "providers_miner_id_fkey" FOREIGN KEY ("miner_id") REFERENCES "miners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "miners" ADD CONSTRAINT "miners_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "miner_checks" ADD CONSTRAINT "miner_checks_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Supabase exposes the public schema over its Data API; these tables are only for our
-- API (server-side Prisma), so deny-by-default RLS with no policies.
ALTER TABLE "miners" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "miner_checks" ENABLE ROW LEVEL SECURITY;
