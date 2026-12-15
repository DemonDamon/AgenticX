-- ED-021: invited conversation sharing (chat_session_shares / chat_session_share_snapshots / chat_session_share_audit_events)
CREATE TABLE IF NOT EXISTS `chat_session_shares` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `owner_id` varchar(26) NOT NULL,
  `grantee_id` varchar(26) NOT NULL,
  `source_kind` varchar(16) NOT NULL,
  `source_session_id` varchar(26) NOT NULL,
  `allow_download` boolean NOT NULL DEFAULT false,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `expires_at` datetime(6) NOT NULL,
  `revoked_at` datetime(6),
  CONSTRAINT `chat_session_shares_id` PRIMARY KEY (`id`),
  CONSTRAINT `chat_session_shares_source_kind_check` CHECK (`source_kind` in ('ordinary', 'hosted'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_session_share_snapshots` (
  `share_id` varchar(26) NOT NULL,
  `frozen_rows` json NOT NULL,
  `artifact_pins` json NOT NULL,
  `rows_digest` varchar(64) NOT NULL,
  `manifest_digest` varchar(64) NOT NULL,
  `freeze_last_seq` int,
  `tool_summary_source` varchar(16) NOT NULL,
  `page_count` int NOT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  CONSTRAINT `chat_session_share_snapshots_share_id` PRIMARY KEY (`share_id`),
  CONSTRAINT `chat_session_share_snapshots_share_fk` FOREIGN KEY (`share_id`) REFERENCES `chat_session_shares` (`id`) ON DELETE CASCADE,
  CONSTRAINT `chat_session_share_snapshots_tool_summary_source_check` CHECK (`tool_summary_source` in ('present', 'missing'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_session_share_audit_events` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `share_id` varchar(26) NOT NULL,
  `event_type` varchar(16) NOT NULL,
  `actor_user_id` varchar(26) NOT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  CONSTRAINT `chat_session_share_audit_events_id` PRIMARY KEY (`id`),
  CONSTRAINT `chat_session_share_audit_events_share_fk` FOREIGN KEY (`share_id`) REFERENCES `chat_session_shares` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `chat_session_share_audit_events_event_type_check` CHECK (`event_type` in ('created', 'viewed', 'previewed', 'downloaded', 'revoked'))
);
--> statement-breakpoint
CREATE INDEX `chat_session_shares_tenant_grantee_created_idx`
  ON `chat_session_shares` (`tenant_id`, `grantee_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX `chat_session_share_audit_events_share_created_idx`
  ON `chat_session_share_audit_events` (`share_id`, `created_at`);
