-- CreateTable
CREATE TABLE "SkillModelCall" (
    "id" TEXT NOT NULL,
    "costMicros" BIGINT NOT NULL,
    "paid" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SkillModelCall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SkillModelCall_createdAt_idx" ON "SkillModelCall"("createdAt");

-- Row-level security, as on every table: the public Data API must not reach this one.
ALTER TABLE "SkillModelCall" ENABLE ROW LEVEL SECURITY;
