-- Plans, verified plan payments, marketplace listings, public agent profiles, alert channels.
CREATE TYPE "Plan" AS ENUM ('FREE', 'PRO');
CREATE TYPE "ListingStatus" AS ENUM ('LIVE', 'BROKEN', 'REJECTED');

ALTER TABLE "Project" ADD COLUMN "plan" "Plan" NOT NULL DEFAULT 'FREE';
ALTER TABLE "Project" ADD COLUMN "planUntil" TIMESTAMP(3);

CREATE TABLE "PlanPayment" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chainId" INTEGER NOT NULL,
    "txHash" TEXT NOT NULL,
    "payer" TEXT NOT NULL,
    "amountMicros" BIGINT NOT NULL,
    "months" INTEGER NOT NULL,
    "paidUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PlanPayment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PlanPayment_txHash_key" ON "PlanPayment"("txHash");
CREATE INDEX "PlanPayment_projectId_createdAt_idx" ON "PlanPayment"("projectId", "createdAt");
ALTER TABLE "PlanPayment" ADD CONSTRAINT "PlanPayment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ServiceListing" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "manifestUrl" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ListingStatus" NOT NULL DEFAULT 'LIVE',
    "endpoints" JSONB NOT NULL,
    "lastCheckedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServiceListing_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ServiceListing_manifestUrl_key" ON "ServiceListing"("manifestUrl");
CREATE INDEX "ServiceListing_status_idx" ON "ServiceListing"("status");
ALTER TABLE "ServiceListing" ADD CONSTRAINT "ServiceListing_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Agent" ADD COLUMN "publicSlug" TEXT;
ALTER TABLE "Agent" ADD COLUMN "publicSince" TIMESTAMP(3);
ALTER TABLE "Agent" ADD COLUMN "erc8004" JSONB;
CREATE UNIQUE INDEX "Agent_publicSlug_key" ON "Agent"("publicSlug");

ALTER TABLE "WebhookEndpoint" ADD COLUMN "format" TEXT NOT NULL DEFAULT 'json';
ALTER TABLE "WebhookEndpoint" ADD COLUMN "targetEncrypted" TEXT;
