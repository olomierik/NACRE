-- Playground requests are made with a dashboard session, not an API key.
ALTER TABLE "usage_events" ALTER COLUMN "api_key_id" DROP NOT NULL;
