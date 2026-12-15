-- ED-111: over-limit temporary quota increment requests (user scope, tokens-only).
CREATE TABLE IF NOT EXISTS "enterprise_quota_increment_requests" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL,
  "requester_user_id" varchar(26) NOT NULL,
  "dept_id" varchar(26),
  "scope_type" varchar(16) DEFAULT 'user' NOT NULL,
  "increment_tokens" bigint NOT NULL,
  "reason" text,
  "status" varchar(16) DEFAULT 'pending' NOT NULL,
  "approval_request_id" varchar(26),
  "base_monthly_tokens" bigint,
  "effective_monthly_tokens" bigint,
  "base_rule_json" jsonb,
  "expires_at" timestamp with time zone NOT NULL,
  "effective_at" timestamp with time zone,
  "reclaimed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "enterprise_quota_inc_scope_type_check" CHECK ("scope_type" = 'user'),
  CONSTRAINT "enterprise_quota_inc_status_check" CHECK ("status" IN ('pending', 'active', 'rejected', 'expired')),
  CONSTRAINT "enterprise_quota_inc_increment_positive_check" CHECK ("increment_tokens" > 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_quota_inc_tenant_status_expiry_idx"
  ON "enterprise_quota_increment_requests" ("tenant_id", "status", "expires_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_quota_inc_tenant_requester_idx"
  ON "enterprise_quota_increment_requests" ("tenant_id", "requester_user_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_quota_inc_approval_request_uq"
  ON "enterprise_quota_increment_requests" ("approval_request_id");
