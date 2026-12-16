-- ED-112: enterprise workflow definitions (tenant rows with a validated single-chain prompt definition in JSON).
CREATE TABLE `enterprise_workflows` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `slug` varchar(128) NOT NULL,
  `display_name` varchar(128) NULL,
  `description` text NULL,
  `definition` json NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'active',
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  CONSTRAINT `enterprise_workflows_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `enterprise_workflows_tenant_slug_uq`
  ON `enterprise_workflows` (`tenant_id`, `slug`);
--> statement-breakpoint
CREATE INDEX `enterprise_workflows_tenant_status_idx`
  ON `enterprise_workflows` (`tenant_id`, `status`);
