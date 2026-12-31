CREATE TABLE IF NOT EXISTS `enterprise_access_rules` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `name` varchar(128) NOT NULL,
  `template` varchar(32) NOT NULL,
  `subject_kind` varchar(16) NOT NULL,
  `subject_value` varchar(128) NOT NULL,
  `agent_chain` json NOT NULL,
  `resource_type` varchar(16) NOT NULL,
  `resource_value` varchar(256) NOT NULL,
  `effect` varchar(16) NOT NULL,
  `priority` int NOT NULL DEFAULT 0,
  `status` varchar(16) NOT NULL DEFAULT 'draft',
  `created_by` varchar(26) NULL,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  PRIMARY KEY (`id`),
  CONSTRAINT `enterprise_access_rules_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `enterprise_access_rules_tenant_status_idx`
  ON `enterprise_access_rules` (`tenant_id`, `status`);
--> statement-breakpoint
CREATE INDEX `enterprise_access_rules_tenant_updated_idx`
  ON `enterprise_access_rules` (`tenant_id`, `updated_at`);
