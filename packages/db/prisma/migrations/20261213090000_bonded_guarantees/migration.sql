-- Bonded API Guarantees replaces coin and stock trading.
--
-- Trade vaults, their orders and the market list are removed. Spend vaults (sealed limits)
-- stay. New tables hold providers, guarantees, bonds, receipts, monitor probes, epoch
-- results, payouts, disputes and maintenance windows.

-- Trade vaults go first (their approvals and events cascade), so the enum can drop TRADE.
DELETE FROM "Vault" WHERE "kind"::text = 'TRADE';

-- CreateEnum
CREATE TYPE "GuaranteeStatus" AS ENUM ('DRAFT', 'ACTIVE', 'UNDER_BONDED', 'PAUSED');

-- CreateEnum
CREATE TYPE "EpochState" AS ENUM ('COMPUTED', 'CHALLENGE', 'DISPUTED', 'FINALIZED', 'VOIDED');

-- CreateEnum
CREATE TYPE "DisputeOutcome" AS ENUM ('PENDING', 'UPHELD', 'REJECTED');

-- AlterEnum
BEGIN;
CREATE TYPE "VaultKind_new" AS ENUM ('SPEND');
ALTER TABLE "Vault" ALTER COLUMN "kind" TYPE "VaultKind_new" USING ("kind"::text::"VaultKind_new");
ALTER TYPE "VaultKind" RENAME TO "VaultKind_old";
ALTER TYPE "VaultKind_new" RENAME TO "VaultKind";
DROP TYPE "public"."VaultKind_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "TradeOrder" DROP CONSTRAINT "TradeOrder_vaultId_fkey";

-- AlterTable
ALTER TABLE "Vault" DROP COLUMN "bot",
DROP COLUMN "haltReason",
DROP COLUMN "haltedAt",
DROP COLUMN "liveContracts",
DROP COLUMN "liveSince",
DROP COLUMN "liveStartingCashMicros",
DROP COLUMN "liveWallet",
DROP COLUMN "mode",
DROP COLUMN "startingCashMicros",
ALTER COLUMN "kind" SET DEFAULT 'SPEND';

-- DropTable
DROP TABLE "Market";

-- DropTable
DROP TABLE "TradeOrder";

-- DropEnum
DROP TYPE "MarketKind";

-- DropEnum
DROP TYPE "OrderResult";

-- DropEnum
DROP TYPE "TradeMode";

-- CreateTable
CREATE TABLE "Provider" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "ownerAddress" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contactEmail" TEXT,
    "privexListingUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Provider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Guarantee" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "onchainId" BIGINT,
    "name" TEXT NOT NULL,
    "endpointUrl" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'GET',
    "healthUrl" TEXT NOT NULL,
    "terms" JSONB NOT NULL,
    "pendingTerms" JSONB,
    "pendingFromEpoch" INTEGER,
    "signerAddress" TEXT NOT NULL,
    "responseSchema" JSONB,
    "status" "GuaranteeStatus" NOT NULL DEFAULT 'DRAFT',
    "bondMicros" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Guarantee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BondSnapshot" (
    "id" TEXT NOT NULL,
    "guaranteeId" TEXT NOT NULL,
    "epoch" INTEGER NOT NULL,
    "bondMicros" BIGINT NOT NULL,
    "underBonded" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BondSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Receipt" (
    "id" TEXT NOT NULL,
    "guaranteeId" TEXT NOT NULL,
    "epoch" INTEGER NOT NULL,
    "requestHash" TEXT NOT NULL,
    "paymentTx" TEXT NOT NULL,
    "buyerAddress" TEXT NOT NULL,
    "amountMicros" BIGINT NOT NULL,
    "tStart" TIMESTAMP(3) NOT NULL,
    "tEnd" TIMESTAMP(3) NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "status" INTEGER NOT NULL,
    "schemaOk" BOOLEAN NOT NULL,
    "providerSig" TEXT,
    "buyerSig" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Receipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Probe" (
    "id" BIGSERIAL NOT NULL,
    "guaranteeId" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL,
    "status" INTEGER NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "latencyMs" INTEGER,
    "schemaOk" BOOLEAN,
    "signature" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Probe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Monitor" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "operator" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Monitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EpochResult" (
    "id" TEXT NOT NULL,
    "guaranteeId" TEXT NOT NULL,
    "epoch" INTEGER NOT NULL,
    "minutesObserved" INTEGER NOT NULL,
    "downMinutes" INTEGER NOT NULL,
    "monthDownMinutes" INTEGER NOT NULL DEFAULT 0,
    "p95LatencyMs" INTEGER,
    "errorRateBps" INTEGER NOT NULL,
    "schemaFailBps" INTEGER NOT NULL,
    "breached" BOOLEAN NOT NULL,
    "breaches" TEXT[],
    "coveredMicros" BIGINT NOT NULL DEFAULT 0,
    "breachedSpendMicros" BIGINT NOT NULL DEFAULT 0,
    "totalPayoutMicros" BIGINT NOT NULL DEFAULT 0,
    "feeMicros" BIGINT NOT NULL DEFAULT 0,
    "merkleRoot" TEXT,
    "monitorSigs" JSONB,
    "rootTx" TEXT,
    "state" "EpochState" NOT NULL DEFAULT 'COMPUTED',
    "challengeEndsAt" TIMESTAMP(3),
    "finalizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EpochResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payout" (
    "id" TEXT NOT NULL,
    "guaranteeId" TEXT NOT NULL,
    "epoch" INTEGER NOT NULL,
    "buyerAddress" TEXT NOT NULL,
    "amountMicros" BIGINT NOT NULL,
    "proof" JSONB NOT NULL,
    "relay" BOOLEAN NOT NULL DEFAULT false,
    "claimedTx" TEXT,
    "claimedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Payout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dispute" (
    "id" TEXT NOT NULL,
    "guaranteeId" TEXT NOT NULL,
    "epoch" INTEGER NOT NULL,
    "raisedBy" TEXT NOT NULL,
    "evidenceHash" TEXT NOT NULL,
    "evidenceUrl" TEXT,
    "reason" TEXT NOT NULL,
    "outcome" "DisputeOutcome" NOT NULL DEFAULT 'PENDING',
    "onchainId" BIGINT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decideBy" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Dispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MaintenanceWindow" (
    "id" TEXT NOT NULL,
    "guaranteeId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MaintenanceWindow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Provider_projectId_key" ON "Provider"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "Guarantee_onchainId_key" ON "Guarantee"("onchainId");

-- CreateIndex
CREATE INDEX "Guarantee_status_idx" ON "Guarantee"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Guarantee_providerId_endpointUrl_method_key" ON "Guarantee"("providerId", "endpointUrl", "method");

-- CreateIndex
CREATE UNIQUE INDEX "BondSnapshot_guaranteeId_epoch_key" ON "BondSnapshot"("guaranteeId", "epoch");

-- CreateIndex
CREATE UNIQUE INDEX "Receipt_paymentTx_key" ON "Receipt"("paymentTx");

-- CreateIndex
CREATE INDEX "Receipt_guaranteeId_epoch_idx" ON "Receipt"("guaranteeId", "epoch");

-- CreateIndex
CREATE INDEX "Receipt_buyerAddress_idx" ON "Receipt"("buyerAddress");

-- CreateIndex
CREATE INDEX "Receipt_createdAt_idx" ON "Receipt"("createdAt");

-- CreateIndex
CREATE INDEX "Probe_guaranteeId_at_idx" ON "Probe"("guaranteeId", "at");

-- CreateIndex
CREATE INDEX "Probe_createdAt_idx" ON "Probe"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Probe_monitorId_guaranteeId_kind_at_key" ON "Probe"("monitorId", "guaranteeId", "kind", "at");

-- CreateIndex
CREATE UNIQUE INDEX "Monitor_address_key" ON "Monitor"("address");

-- CreateIndex
CREATE INDEX "EpochResult_state_challengeEndsAt_idx" ON "EpochResult"("state", "challengeEndsAt");

-- CreateIndex
CREATE UNIQUE INDEX "EpochResult_guaranteeId_epoch_key" ON "EpochResult"("guaranteeId", "epoch");

-- CreateIndex
CREATE INDEX "Payout_buyerAddress_idx" ON "Payout"("buyerAddress");

-- CreateIndex
CREATE UNIQUE INDEX "Payout_guaranteeId_epoch_buyerAddress_key" ON "Payout"("guaranteeId", "epoch", "buyerAddress");

-- CreateIndex
CREATE INDEX "Dispute_guaranteeId_epoch_idx" ON "Dispute"("guaranteeId", "epoch");

-- CreateIndex
CREATE INDEX "Dispute_outcome_decideBy_idx" ON "Dispute"("outcome", "decideBy");

-- CreateIndex
CREATE INDEX "MaintenanceWindow_guaranteeId_startsAt_idx" ON "MaintenanceWindow"("guaranteeId", "startsAt");

-- AddForeignKey
ALTER TABLE "Provider" ADD CONSTRAINT "Provider_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Guarantee" ADD CONSTRAINT "Guarantee_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BondSnapshot" ADD CONSTRAINT "BondSnapshot_guaranteeId_fkey" FOREIGN KEY ("guaranteeId") REFERENCES "Guarantee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_guaranteeId_fkey" FOREIGN KEY ("guaranteeId") REFERENCES "Guarantee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Probe" ADD CONSTRAINT "Probe_guaranteeId_fkey" FOREIGN KEY ("guaranteeId") REFERENCES "Guarantee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Probe" ADD CONSTRAINT "Probe_monitorId_fkey" FOREIGN KEY ("monitorId") REFERENCES "Monitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EpochResult" ADD CONSTRAINT "EpochResult_guaranteeId_fkey" FOREIGN KEY ("guaranteeId") REFERENCES "Guarantee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payout" ADD CONSTRAINT "Payout_guaranteeId_fkey" FOREIGN KEY ("guaranteeId") REFERENCES "Guarantee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_guaranteeId_fkey" FOREIGN KEY ("guaranteeId") REFERENCES "Guarantee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaintenanceWindow" ADD CONSTRAINT "MaintenanceWindow_guaranteeId_fkey" FOREIGN KEY ("guaranteeId") REFERENCES "Guarantee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security, as for every table (see 20261211120000_enable_rls).
ALTER TABLE "Provider" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Guarantee" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BondSnapshot" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Receipt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Probe" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Monitor" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EpochResult" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Payout" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Dispute" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MaintenanceWindow" ENABLE ROW LEVEL SECURITY;
