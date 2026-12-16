-- ED-088 (B2): organization snapshot sync mapping + run records (manual trigger, external-authoritative).
CREATE TABLE IF NOT EXISTS "organization_sync_mappings" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "entity_kind" varchar(16) NOT NULL,
  "external_id" varchar(128) NOT NULL,
  "local_id" varchar(26) NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "org_sync_mappings_tenant_kind_external_uq"
  ON "organization_sync_mappings" ("tenant_id", "entity_kind", "external_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "org_sync_mappings_tenant_kind_local_uq"
  ON "organization_sync_mappings" ("tenant_id", "entity_kind", "local_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_sync_mappings_tenant_kind_status_idx"
  ON "organization_sync_mappings" ("tenant_id", "entity_kind", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_sync_runs" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "source" varchar(64) DEFAULT 'snapshot' NOT NULL,
  "status" varchar(16) DEFAULT 'applied' NOT NULL,
  "triggered_by" varchar(128),
  "summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "operations" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "preimage" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "org_sync_runs_tenant_created_idx"
  ON "organization_sync_runs" ("tenant_id", "created_at");
