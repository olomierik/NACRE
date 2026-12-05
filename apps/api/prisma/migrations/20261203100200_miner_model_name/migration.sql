-- The exact model id a miner must serve replaces the yes/no eligibility flag.
ALTER TABLE "models" DROP COLUMN "miner_eligible";
ALTER TABLE "models" ADD COLUMN "miner_model_name" TEXT;
