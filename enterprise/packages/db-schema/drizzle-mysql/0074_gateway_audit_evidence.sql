ALTER TABLE `gateway_audit_events` ADD COLUMN `task_id` varchar(128);
--> statement-breakpoint
ALTER TABLE `gateway_audit_events` ADD COLUMN `call_id` varchar(128);
--> statement-breakpoint
ALTER TABLE `gateway_audit_events` ADD COLUMN `parent_call_id` varchar(128);
--> statement-breakpoint
ALTER TABLE `gateway_audit_events` ADD COLUMN `rule_version` varchar(128);
--> statement-breakpoint
ALTER TABLE `gateway_audit_events` ADD COLUMN `decision_version` varchar(128);
--> statement-breakpoint
ALTER TABLE `gateway_audit_events` ADD COLUMN `key_id` varchar(64);
--> statement-breakpoint
CREATE INDEX `gateway_audit_events_tenant_task_event_time_idx`
  ON `gateway_audit_events` (`tenant_id`, `task_id`, `event_time`);
