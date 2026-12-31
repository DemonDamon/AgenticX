CREATE TABLE IF NOT EXISTS `mcp_toolsets` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `name` varchar(64) NOT NULL,
  `display_name` varchar(128) NULL,
  `return_mode` varchar(16) NOT NULL DEFAULT 'search',
  `return_tags` json NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'active',
  `required_scopes` json NOT NULL,
  `rate_limit` json NOT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  PRIMARY KEY (`id`),
  CONSTRAINT `mcp_toolsets_return_mode_chk` CHECK (`return_mode` IN ('full', 'search', 'tag')),
  CONSTRAINT `mcp_toolsets_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_toolsets_tenant_name_uq`
  ON `mcp_toolsets` (`tenant_id`, `name`);
--> statement-breakpoint
CREATE INDEX `mcp_toolsets_tenant_status_idx`
  ON `mcp_toolsets` (`tenant_id`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `mcp_toolset_items` (
  `id` varchar(26) NOT NULL,
  `toolset_id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `source_server_id` varchar(26) NOT NULL,
  `source_server_name` varchar(64) NOT NULL,
  `source_version_id` varchar(26) NULL,
  `source_tool_name` varchar(128) NOT NULL,
  `public_name` varchar(128) NOT NULL,
  `description` text NULL,
  `input_schema` json NOT NULL,
  `output_schema` json NULL,
  `tags` json NOT NULL,
  `enabled` boolean NOT NULL DEFAULT true,
  `source_fingerprint` varchar(64) NOT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  PRIMARY KEY (`id`),
  CONSTRAINT `mcp_toolset_items_toolset_fk` FOREIGN KEY (`toolset_id`) REFERENCES `mcp_toolsets` (`id`) ON DELETE CASCADE,
  CONSTRAINT `mcp_toolset_items_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `mcp_toolset_items_source_fk` FOREIGN KEY (`source_server_id`) REFERENCES `mcp_servers` (`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_toolset_items_toolset_public_uq`
  ON `mcp_toolset_items` (`toolset_id`, `public_name`);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_toolset_items_toolset_source_uq`
  ON `mcp_toolset_items` (`toolset_id`, `source_server_id`, `source_tool_name`);
--> statement-breakpoint
CREATE INDEX `mcp_toolset_items_toolset_idx`
  ON `mcp_toolset_items` (`toolset_id`);
