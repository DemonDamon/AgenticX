ALTER TABLE "ma_sessions" ADD COLUMN IF NOT EXISTS "resume_attempts" integer DEFAULT 0 NOT NULL;
