-- LIVE trading (agent-signed Uniswap swaps on Arbitrum) and trading bots.
CREATE TYPE "TradeMode" AS ENUM ('PAPER', 'LIVE');

ALTER TYPE "OrderResult" ADD VALUE 'PENDING';
ALTER TYPE "OrderResult" ADD VALUE 'EXPIRED';

ALTER TABLE "Vault"
  ADD COLUMN "mode" "TradeMode" NOT NULL DEFAULT 'PAPER',
  ADD COLUMN "liveWallet" TEXT,
  ADD COLUMN "liveStartingCashMicros" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "liveSince" TIMESTAMP(3),
  ADD COLUMN "bot" JSONB;

ALTER TABLE "TradeOrder"
  ADD COLUMN "mode" "TradeMode" NOT NULL DEFAULT 'PAPER',
  ADD COLUMN "live" JSONB,
  ADD COLUMN "txHash" TEXT,
  ADD COLUMN "expiresAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "TradeOrder_txHash_key" ON "TradeOrder"("txHash");
CREATE INDEX "TradeOrder_vaultId_result_idx" ON "TradeOrder"("vaultId", "result");
