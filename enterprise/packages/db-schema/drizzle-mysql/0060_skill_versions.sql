-- ED-091 (D1 model A): tenant skill immutable version records + current-version pointer.
ALTER TABLE `enterprise_skills` ADD `current_version_id` varchar(26);
--> statement-breakpoint
CREATE TABLE `enterprise_skill_versions` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `skill_id` varchar(26) NOT NULL,
  `version` varchar(32) NOT NULL,
  `bundle_uri` text,
  `bundle_digest` varchar(128),
  `scan_verdict` varchar(16),
  `scan_source` varchar(32),
  `scanned_at` varchar(32),
  `scanned_by` varchar(128),
  `scan_findings` json NOT NULL DEFAULT (JSON_ARRAY()),
  `shelf_status` varchar(16) NOT NULL DEFAULT 'draft',
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  CONSTRAINT `enterprise_skill_versions_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE,
  CONSTRAINT `enterprise_skill_versions_skill_fk` FOREIGN KEY (`skill_id`) REFERENCES `enterprise_skills`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `enterprise_skill_versions_skill_version_uq`
  ON `enterprise_skill_versions` (`skill_id`, `version`);
--> statement-breakpoint
CREATE INDEX `enterprise_skill_versions_tenant_skill_idx`
  ON `enterprise_skill_versions` (`tenant_id`, `skill_id`);
