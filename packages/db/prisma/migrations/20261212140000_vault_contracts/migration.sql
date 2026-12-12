-- On-chain vault contracts (AetherVault) registered per chain: { "<chainId>": "0x…" }.
ALTER TABLE "Vault" ADD COLUMN "liveContracts" JSONB;
