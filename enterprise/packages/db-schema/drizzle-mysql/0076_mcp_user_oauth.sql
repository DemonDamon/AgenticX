CREATE TABLE IF NOT EXISTS `mcp_user_oauth_clients` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `server_id` varchar(26) NOT NULL,
  `authorization_endpoint` varchar(1024) NOT NULL,
  `token_endpoint` varchar(1024) NOT NULL,
  `client_id` varchar(256) NOT NULL,
  `client_secret_cipher` text NULL,
  `scopes` varchar(1024) NOT NULL DEFAULT '',
  `status` varchar(16) NOT NULL DEFAULT 'active',
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  PRIMARY KEY (`id`),
  CONSTRAINT `mcp_user_oauth_clients_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `mcp_user_oauth_clients_server_fk` FOREIGN KEY (`server_id`) REFERENCES `mcp_servers` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_user_oauth_clients_tenant_server_uq`
  ON `mcp_user_oauth_clients` (`tenant_id`, `server_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `mcp_user_oauth_grants` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `user_id` varchar(26) NOT NULL,
  `server_id` varchar(26) NOT NULL,
  `token_cipher` text NOT NULL,
  `scopes` varchar(1024) NOT NULL DEFAULT '',
  `expires_at` datetime(6) NULL,
  `status` varchar(16) NOT NULL DEFAULT 'active',
  `revoked_at` datetime(6) NULL,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  PRIMARY KEY (`id`),
  CONSTRAINT `mcp_user_oauth_grants_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `tenants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `mcp_user_oauth_grants_server_fk` FOREIGN KEY (`server_id`) REFERENCES `mcp_servers` (`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_user_oauth_grants_tenant_user_server_uq`
  ON `mcp_user_oauth_grants` (`tenant_id`, `user_id`, `server_id`);
--> statement-breakpoint
CREATE INDEX `mcp_user_oauth_grants_tenant_user_idx`
  ON `mcp_user_oauth_grants` (`tenant_id`, `user_id`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `mcp_user_oauth_states` (
  `state_hash` varchar(64) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `user_id` varchar(26) NOT NULL,
  `server_id` varchar(26) NOT NULL,
  `verifier_cipher` text NOT NULL,
  `expires_at` datetime(6) NOT NULL,
  `consumed_at` datetime(6) NULL,
  `created_at` datetime(6) NOT NULL,
  PRIMARY KEY (`state_hash`)
);
--> statement-breakpoint
CREATE INDEX `mcp_user_oauth_states_expires_idx`
  ON `mcp_user_oauth_states` (`expires_at`);
