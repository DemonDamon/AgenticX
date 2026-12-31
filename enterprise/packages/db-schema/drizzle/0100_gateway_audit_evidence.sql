ALTER TABLE "gateway_audit_events" ADD COLUMN IF NOT EXISTS "task_id" varchar(128);
--> statement-breakpoint
ALTER TABLE "gateway_audit_events" ADD COLUMN IF NOT EXISTS "call_id" varchar(128);
--> statement-breakpoint
ALTER TABLE "gateway_audit_events" ADD COLUMN IF NOT EXISTS "parent_call_id" varchar(128);
--> statement-breakpoint
ALTER TABLE "gateway_audit_events" ADD COLUMN IF NOT EXISTS "rule_version" varchar(128);
--> statement-breakpoint
ALTER TABLE "gateway_audit_events" ADD COLUMN IF NOT EXISTS "decision_version" varchar(128);
--> statement-breakpoint
ALTER TABLE "gateway_audit_events" ADD COLUMN IF NOT EXISTS "key_id" varchar(64);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_audit_events_tenant_task_event_time_idx"
  ON "gateway_audit_events" ("tenant_id", "task_id", "event_time");
