-- Row-level security on the tables added since the first such migration, with no policies, so
-- Supabase's public Data API cannot read or write them. Prisma connects as the table owner,
-- which it does not restrict. apps/api/test/row-security.test.ts checks every table.
ALTER TABLE "PlanPayment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ServiceListing" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Skill" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SkillVersion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SkillTest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SkillRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SkillCheckRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SkillPin" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SkillSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CreditEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OAuthClient" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OAuthCode" ENABLE ROW LEVEL SECURITY;
