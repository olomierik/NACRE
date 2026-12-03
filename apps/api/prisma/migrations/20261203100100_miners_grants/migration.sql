-- Supabase hardening for the miner tables (see init migration): client grants revoked.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "miners", "miner_checks" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "miners", "miner_checks" FROM authenticated;
  END IF;
END
$$;
