-- ED-088 (B2): organization snapshot sync mapping + run records (manual trigger, external-authoritative).
CREATE TABLE `organization_sync_mappings` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `entity_kind` varchar(16) NOT NULL,
  `external_id` varchar(128) NOT NULL,
  `local_id` varchar(26) NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'active',
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  CONSTRAINT `organization_sync_mappings_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `org_sync_mappings_tenant_kind_external_uq`
  ON `organization_sync_mappings` (`tenant_id`, `entity_kind`, `external_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `org_sync_mappings_tenant_kind_local_uq`
  ON `organization_sync_mappings` (`tenant_id`, `entity_kind`, `local_id`);
--> statement-breakpoint
CREATE INDEX `org_sync_mappings_tenant_kind_status_idx`
  ON `organization_sync_mappings` (`tenant_id`, `entity_kind`, `status`);
--> statement-breakpoint
CREATE TABLE `organization_sync_runs` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `source` varchar(64) NOT NULL DEFAULT 'snapshot',
  `status` varchar(16) NOT NULL DEFAULT 'applied',
  `triggered_by` varchar(128),
  `summary` json NOT NULL DEFAULT (JSON_OBJECT()),
  `operations` json NOT NULL DEFAULT (JSON_ARRAY()),
  `preimage` json NOT NULL DEFAULT (JSON_ARRAY()),
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  CONSTRAINT `organization_sync_runs_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `org_sync_runs_tenant_created_idx`
  ON `organization_sync_runs` (`tenant_id`, `created_at`);
