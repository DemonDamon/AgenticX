CREATE TABLE IF NOT EXISTS "enterprise_access_rules" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "name" varchar(128) NOT NULL,
  "template" varchar(32) NOT NULL,
  "subject_kind" varchar(16) NOT NULL,
  "subject_value" varchar(128) NOT NULL,
  "agent_chain" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "resource_type" varchar(16) NOT NULL,
  "resource_value" varchar(256) NOT NULL,
  "effect" varchar(16) NOT NULL,
  "priority" integer DEFAULT 0 NOT NULL,
  "status" varchar(16) DEFAULT 'draft' NOT NULL,
  "created_by" varchar(26),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_access_rules_tenant_status_idx"
  ON "enterprise_access_rules" ("tenant_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_access_rules_tenant_updated_idx"
  ON "enterprise_access_rules" ("tenant_id", "updated_at");
