-- ED-082: versioned enterprise task artifacts (task_artifacts / task_artifact_operations)
CREATE TABLE IF NOT EXISTS `task_artifacts` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `session_id` varchar(26) NOT NULL,
  `user_id` varchar(26) NOT NULL,
  `artifact_id` varchar(26) NOT NULL,
  `version` int NOT NULL,
  `task_ref` varchar(26) NOT NULL,
  `file_name` text NOT NULL,
  `mime_type` varchar(128) NOT NULL,
  `byte_size` bigint NOT NULL,
  `sha256` varchar(64) NOT NULL,
  `blob_attachment_id` varchar(26) NOT NULL,
  `base_sha256` varchar(64),
  `operation_id` varchar(26),
  `fingerprint` varchar(64),
  `edit_operation_id` varchar(26),
  `edit_fingerprint` varchar(64),
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  CONSTRAINT `task_artifacts_id` PRIMARY KEY (`id`),
  CONSTRAINT `task_artifacts_session_fk` FOREIGN KEY (`session_id`) REFERENCES `ma_sessions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `task_artifacts_blob_fk` FOREIGN KEY (`blob_attachment_id`) REFERENCES `enterprise_chat_attachments` (`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `task_artifact_operations` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `session_id` varchar(26) NOT NULL,
  `user_id` varchar(26) NOT NULL,
  `artifact_id` varchar(26) NOT NULL,
  `operation_id` varchar(26) NOT NULL,
  `request_fingerprint` varchar(64) NOT NULL,
  `result_version` int NOT NULL,
  `result_sha256` varchar(64) NOT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  CONSTRAINT `task_artifact_operations_id` PRIMARY KEY (`id`),
  CONSTRAINT `task_artifact_operations_session_fk` FOREIGN KEY (`session_id`) REFERENCES `ma_sessions` (`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_artifacts_tenant_session_operation_uq`
  ON `task_artifacts` (`tenant_id`, `session_id`, `operation_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_artifacts_tenant_session_artifact_version_uq`
  ON `task_artifacts` (`tenant_id`, `session_id`, `artifact_id`, `version`);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_artifacts_tenant_artifact_edit_operation_uq`
  ON `task_artifacts` (`tenant_id`, `artifact_id`, `edit_operation_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_artifact_operations_tenant_artifact_operation_uq`
  ON `task_artifact_operations` (`tenant_id`, `artifact_id`, `operation_id`);
--> statement-breakpoint
CREATE INDEX `task_artifacts_tenant_session_created_idx`
  ON `task_artifacts` (`tenant_id`, `session_id`, `created_at`);
