-- CreateEnum
CREATE TYPE "SkillRunFault" AS ENUM ('SELLER', 'PLATFORM', 'UNCLEAR');

-- AlterTable
ALTER TABLE "SkillRun" ADD COLUMN     "fault" "SkillRunFault",
ADD COLUMN     "heldMicros" BIGINT NOT NULL DEFAULT 0;
