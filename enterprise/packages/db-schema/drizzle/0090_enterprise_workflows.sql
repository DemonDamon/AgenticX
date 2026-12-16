-- ED-112: enterprise workflow definitions (tenant rows with a validated single-chain prompt definition in JSON).
CREATE TABLE IF NOT EXISTS "enterprise_workflows" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "slug" varchar(128) NOT NULL,
  "display_name" varchar(128),
  "description" text,
  "definition" jsonb NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_workflows_tenant_slug_uq"
  ON "enterprise_workflows" ("tenant_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_workflows_tenant_status_idx"
  ON "enterprise_workflows" ("tenant_id", "status");
