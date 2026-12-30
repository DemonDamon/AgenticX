ALTER TABLE "enterprise_runtime_virtual_models" ADD COLUMN IF NOT EXISTS "route_rule" varchar(16) DEFAULT 'weight' NOT NULL;
--> statement-breakpoint
ALTER TABLE "enterprise_runtime_virtual_models" ADD COLUMN IF NOT EXISTS "session_sticky" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "enterprise_runtime_virtual_models" ADD COLUMN IF NOT EXISTS "session_idle_seconds" integer DEFAULT 3600 NOT NULL;
--> statement-breakpoint
ALTER TABLE "enterprise_runtime_virtual_models" ADD COLUMN IF NOT EXISTS "session_headers" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "enterprise_runtime_virtual_models" ADD COLUMN IF NOT EXISTS "fallback_virtual_name" varchar(128) DEFAULT '' NOT NULL;
