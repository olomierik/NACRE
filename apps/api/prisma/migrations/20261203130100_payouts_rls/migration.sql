-- Supabase exposes the public schema through its Data API: with RLS on and no policies,
-- client roles can read nothing. Only the API (table owner) uses these tables.
ALTER TABLE "payout_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payouts" ENABLE ROW LEVEL SECURITY;
