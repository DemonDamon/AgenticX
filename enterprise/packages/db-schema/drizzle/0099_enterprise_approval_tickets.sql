ALTER TABLE "enterprise_access_rules" ALTER COLUMN "effect" TYPE varchar(32);
--> statement-breakpoint
ALTER TABLE "enterprise_access_rules" ADD COLUMN IF NOT EXISTS "allow_self_approve" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "enterprise_approval_tickets" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "kind" varchar(32) NOT NULL,
  "requester_id" varchar(128) NOT NULL,
  "agent_chain" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "resource_type" varchar(16) NOT NULL,
  "resource_value" varchar(256) NOT NULL,
  "params_sha256" varchar(64) NOT NULL,
  "rule_id" varchar(26) NOT NULL,
  "rule_version" varchar(128) DEFAULT '' NOT NULL,
  "allow_self_approve" boolean DEFAULT false NOT NULL,
  "status" varchar(16) DEFAULT 'pending' NOT NULL,
  "approver_id" varchar(128),
  "expires_at" timestamp with time zone NOT NULL,
  "decided_at" timestamp with time zone,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_approval_tickets_tenant_requester_idx"
  ON "enterprise_approval_tickets" ("tenant_id", "requester_id", "status", "created_at");
