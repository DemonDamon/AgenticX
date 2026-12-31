ALTER TABLE "api_tokens" ADD COLUMN IF NOT EXISTS "allowed_models" jsonb;
