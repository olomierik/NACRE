-- Miner endpoint routes were created inactive (M10), so no onboarded endpoint was routable.
-- The provider's status and onboarded_at gate miner routing; the route itself is always active.
UPDATE "provider_models" SET "active" = true
WHERE "provider_id" IN (SELECT "id" FROM "providers" WHERE "kind" = 'miner');
