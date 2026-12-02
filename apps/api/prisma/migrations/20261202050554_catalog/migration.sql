-- CreateEnum
CREATE TYPE "ProviderAdapter" AS ENUM ('openai_compat', 'anthropic', 'gemini');

-- CreateEnum
CREATE TYPE "ProviderKind" AS ENUM ('platform', 'miner');

-- CreateEnum
CREATE TYPE "ProviderStatus" AS ENUM ('active', 'paused', 'suspended');

-- CreateTable
CREATE TABLE "models" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "vendor" TEXT NOT NULL,
    "family" TEXT,
    "context_length" INTEGER NOT NULL,
    "max_output_tokens" INTEGER NOT NULL,
    "input_price_micros_per_1m" BIGINT NOT NULL,
    "output_price_micros_per_1m" BIGINT NOT NULL,
    "supports_tools" BOOLEAN NOT NULL DEFAULT false,
    "supports_vision" BOOLEAN NOT NULL DEFAULT false,
    "supports_json_mode" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_aliases" (
    "alias" TEXT NOT NULL,
    "description" TEXT,
    "model_ids" UUID[],
    "policy" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "model_aliases_pkey" PRIMARY KEY ("alias")
);

-- CreateTable
CREATE TABLE "providers" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "adapter" "ProviderAdapter" NOT NULL,
    "kind" "ProviderKind" NOT NULL DEFAULT 'platform',
    "base_url" TEXT NOT NULL,
    "platform_key_ciphertext" BYTEA,
    "platform_key_wrapped_key" BYTEA,
    "platform_key_last4" TEXT,
    "resale_allowed" BOOLEAN NOT NULL DEFAULT false,
    "extra_headers" JSONB NOT NULL DEFAULT '{}',
    "unsupported_params" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "first_token_timeout_ms" INTEGER NOT NULL DEFAULT 30000,
    "status" "ProviderStatus" NOT NULL DEFAULT 'active',
    "trust_score" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_models" (
    "provider_id" UUID NOT NULL,
    "model_id" UUID NOT NULL,
    "upstream_model_name" TEXT NOT NULL,
    "cost_in_micros_per_1m" BIGINT NOT NULL,
    "cost_out_micros_per_1m" BIGINT NOT NULL,
    "max_concurrency" INTEGER,
    "capability_overrides" JSONB NOT NULL DEFAULT '{}',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "provider_models_pkey" PRIMARY KEY ("provider_id","model_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "models_slug_key" ON "models"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "providers_slug_key" ON "providers"("slug");

-- CreateIndex
CREATE INDEX "provider_models_model_id_idx" ON "provider_models"("model_id");

-- AddForeignKey
ALTER TABLE "provider_models" ADD CONSTRAINT "provider_models_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_models" ADD CONSTRAINT "provider_models_model_id_fkey" FOREIGN KEY ("model_id") REFERENCES "models"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Supabase hardening (see init migration): RLS on, no policies, client grants revoked.
ALTER TABLE "models" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "model_aliases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "providers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "provider_models" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "models", "model_aliases", "providers", "provider_models" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "models", "model_aliases", "providers", "provider_models" FROM authenticated;
  END IF;
END
$$;
