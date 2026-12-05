-- M13: miner endpoints reached through the Nacre agent's outbound WebSocket.
CREATE TYPE "MinerConnection" AS ENUM ('https', 'agent');

ALTER TABLE "providers"
  ADD COLUMN "connection" "MinerConnection" NOT NULL DEFAULT 'https',
  ADD COLUMN "agent_token_hash" TEXT,
  ADD COLUMN "agent_token_prefix" TEXT,
  ADD COLUMN "agent_info" JSONB,
  ADD COLUMN "agent_connected_at" TIMESTAMPTZ(3),
  ADD COLUMN "agent_seen_at" TIMESTAMPTZ(3);

CREATE UNIQUE INDEX "providers_agent_token_hash_key" ON "providers"("agent_token_hash");
