CREATE TABLE IF NOT EXISTS "enterprise_external_issuers" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "name" varchar(128) NOT NULL,
  "issuer" varchar(512) NOT NULL,
  "jwks_url" varchar(1024) NOT NULL,
  "audience" varchar(256) DEFAULT '' NOT NULL,
  "algorithms" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "claims" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_external_issuers_tenant_issuer_uq"
  ON "enterprise_external_issuers" ("tenant_id", "issuer");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_external_issuers_tenant_enabled_idx"
  ON "enterprise_external_issuers" ("tenant_id", "enabled");
