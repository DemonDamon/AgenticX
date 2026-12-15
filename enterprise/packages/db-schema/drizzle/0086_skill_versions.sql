-- ED-091 (D1 model A): tenant skill immutable version records + current-version pointer.
ALTER TABLE "enterprise_skills" ADD COLUMN IF NOT EXISTS "current_version_id" varchar(26);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "enterprise_skill_versions" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "skill_id" varchar(26) NOT NULL REFERENCES "enterprise_skills"("id") ON DELETE CASCADE,
  "version" varchar(32) NOT NULL,
  "bundle_uri" text,
  "bundle_digest" varchar(128),
  "scan_verdict" varchar(16),
  "scan_source" varchar(32),
  "scanned_at" varchar(32),
  "scanned_by" varchar(128),
  "scan_findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "shelf_status" varchar(16) DEFAULT 'draft' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_skill_versions_skill_version_uq"
  ON "enterprise_skill_versions" ("skill_id", "version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_skill_versions_tenant_skill_idx"
  ON "enterprise_skill_versions" ("tenant_id", "skill_id");
