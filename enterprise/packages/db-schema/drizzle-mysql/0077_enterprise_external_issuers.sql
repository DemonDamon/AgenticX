CREATE TABLE IF NOT EXISTS `enterprise_external_issuers` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `name` varchar(128) NOT NULL,
  `issuer` varchar(512) NOT NULL,
  `jwks_url` varchar(1024) NOT NULL,
  `audience` varchar(256) NOT NULL DEFAULT '',
  `algorithms` json NOT NULL,
  `claims` json NOT NULL,
  `enabled` boolean NOT NULL DEFAULT true,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  PRIMARY KEY (`id`),
  CONSTRAINT `enterprise_external_issuers_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `enterprise_external_issuers_tenant_issuer_uq`
  ON `enterprise_external_issuers` (`tenant_id`, `issuer`);
--> statement-breakpoint
CREATE INDEX `enterprise_external_issuers_tenant_enabled_idx`
  ON `enterprise_external_issuers` (`tenant_id`, `enabled`);
