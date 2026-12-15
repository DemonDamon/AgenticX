-- ED-111: over-limit temporary quota increment requests (user scope, tokens-only).
CREATE TABLE `enterprise_quota_increment_requests` (
  `id` varchar(26) NOT NULL,
  `tenant_id` varchar(26) NOT NULL,
  `requester_user_id` varchar(26) NOT NULL,
  `dept_id` varchar(26) DEFAULT NULL,
  `scope_type` varchar(16) NOT NULL DEFAULT 'user',
  `increment_tokens` bigint NOT NULL,
  `reason` text,
  `status` varchar(16) NOT NULL DEFAULT 'pending',
  `approval_request_id` varchar(26) DEFAULT NULL,
  `base_monthly_tokens` bigint DEFAULT NULL,
  `effective_monthly_tokens` bigint DEFAULT NULL,
  `base_rule_json` json DEFAULT NULL,
  `expires_at` datetime(6) NOT NULL,
  `effective_at` datetime(6) DEFAULT NULL,
  `reclaimed_at` datetime(6) DEFAULT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  `updated_at` datetime(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  CONSTRAINT `enterprise_quota_inc_scope_type_check` CHECK (`scope_type` = 'user'),
  CONSTRAINT `enterprise_quota_inc_status_check` CHECK (`status` IN ('pending', 'active', 'rejected', 'expired')),
  CONSTRAINT `enterprise_quota_inc_increment_positive_check` CHECK (`increment_tokens` > 0)
);
--> statement-breakpoint
CREATE INDEX `enterprise_quota_inc_tenant_status_expiry_idx`
  ON `enterprise_quota_increment_requests` (`tenant_id`, `status`, `expires_at`);
--> statement-breakpoint
CREATE INDEX `enterprise_quota_inc_tenant_requester_idx`
  ON `enterprise_quota_increment_requests` (`tenant_id`, `requester_user_id`, `status`);
--> statement-breakpoint
CREATE UNIQUE INDEX `enterprise_quota_inc_approval_request_uq`
  ON `enterprise_quota_increment_requests` (`approval_request_id`);
