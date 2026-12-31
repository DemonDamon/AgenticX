ALTER TABLE `enterprise_access_rules` MODIFY COLUMN `effect` varchar(32) NOT NULL;
--> statement-breakpoint
ALTER TABLE `enterprise_access_rules` ADD COLUMN `allow_self_approve` boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `enterprise_approval_tickets` (
  `id` varchar(26) PRIMARY KEY NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `kind` varchar(32) NOT NULL,
  `requester_id` varchar(128) NOT NULL,
  `agent_chain` json NOT NULL,
  `resource_type` varchar(16) NOT NULL,
  `resource_value` varchar(256) NOT NULL,
  `params_sha256` varchar(64) NOT NULL,
  `rule_id` varchar(26) NOT NULL,
  `rule_version` varchar(128) DEFAULT '' NOT NULL,
  `allow_self_approve` boolean DEFAULT false NOT NULL,
  `status` varchar(16) DEFAULT 'pending' NOT NULL,
  `approver_id` varchar(128),
  `expires_at` datetime(6) NOT NULL,
  `decided_at` datetime(6),
  `consumed_at` datetime(6),
  `created_at` datetime(6) DEFAULT CURRENT_TIMESTAMP(6) NOT NULL,
  `updated_at` datetime(6) DEFAULT CURRENT_TIMESTAMP(6) NOT NULL,
  CONSTRAINT `enterprise_approval_tickets_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `enterprise_approval_tickets_tenant_requester_idx`
  ON `enterprise_approval_tickets` (`tenant_id`, `requester_id`, `status`, `created_at`);
