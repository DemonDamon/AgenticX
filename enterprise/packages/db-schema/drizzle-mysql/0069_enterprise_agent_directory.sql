ALTER TABLE `enterprise_agents` ADD COLUMN `space_id` varchar(26) NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `enterprise_agent_spaces` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `slug` varchar(64) NOT NULL,
  `display_name` varchar(64) NOT NULL,
  `is_default` boolean NOT NULL DEFAULT false,
  `status` varchar(16) NOT NULL DEFAULT 'active',
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  PRIMARY KEY (`id`),
  CONSTRAINT `enterprise_agent_spaces_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `enterprise_agent_spaces_tenant_slug_uq`
  ON `enterprise_agent_spaces` (`tenant_id`, `slug`);
--> statement-breakpoint
CREATE INDEX `enterprise_agent_spaces_tenant_default_idx`
  ON `enterprise_agent_spaces` (`tenant_id`, `is_default`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `enterprise_agent_endpoints` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `agent_id` varchar(26) NOT NULL,
  `card_url` text,
  `card_raw` json,
  `card_digest` varchar(80),
  `protocol_version` varchar(32),
  `signature_status` varchar(16) NOT NULL DEFAULT 'none',
  `supported_interfaces` json NOT NULL DEFAULT (JSON_ARRAY()),
  `published_at` datetime(6) NULL,
  `pending_card_url` text,
  `pending_card_raw` json,
  `pending_card_digest` varchar(80),
  `pending_protocol_version` varchar(32),
  `pending_signature_status` varchar(16),
  `pending_supported_interfaces` json,
  `pending_fetched_at` datetime(6) NULL,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  PRIMARY KEY (`id`),
  CONSTRAINT `enterprise_agent_endpoints_agent_fk` FOREIGN KEY (`agent_id`) REFERENCES `enterprise_agents` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `enterprise_agent_endpoints_tenant_agent_uq`
  ON `enterprise_agent_endpoints` (`tenant_id`, `agent_id`);
--> statement-breakpoint
INSERT INTO `enterprise_agent_spaces` (`id`, `tenant_id`, `slug`, `display_name`, `is_default`, `status`)
SELECT SUBSTRING(MD5(CONCAT(`id`, ':default-space')), 1, 26), `id`, 'default', '缺省空间', true, 'active'
FROM `tenants`
WHERE NOT EXISTS (
  SELECT 1 FROM `enterprise_agent_spaces` s WHERE s.`tenant_id` = `tenants`.`id` AND s.`slug` = 'default'
);
--> statement-breakpoint
UPDATE `enterprise_agents` a
INNER JOIN `enterprise_agent_spaces` s ON a.`tenant_id` = s.`tenant_id` AND s.`slug` = 'default'
SET a.`space_id` = s.`id`
WHERE a.`space_id` IS NULL;
