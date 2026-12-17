ALTER TABLE "gateway_audit_events" ADD COLUMN IF NOT EXISTS "agent_id" varchar(128);
--> statement-breakpoint
ALTER TABLE "gateway_audit_events" ADD COLUMN IF NOT EXISTS "execution_agent_id" varchar(128);
--> statement-breakpoint
ALTER TABLE "gateway_audit_events" ADD COLUMN IF NOT EXISTS "business_user_id" varchar(128);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_audit_events_tenant_agent_event_time_idx" ON "gateway_audit_events" ("tenant_id", "agent_id", "event_time");
