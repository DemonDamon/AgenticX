ALTER TABLE "enterprise_agents" ADD COLUMN IF NOT EXISTS "space_id" varchar(26);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "enterprise_agent_spaces" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "slug" varchar(64) NOT NULL,
  "display_name" varchar(64) NOT NULL,
  "is_default" boolean DEFAULT false NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_agent_spaces_tenant_slug_uq"
  ON "enterprise_agent_spaces" ("tenant_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_agent_spaces_tenant_default_idx"
  ON "enterprise_agent_spaces" ("tenant_id", "is_default");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "enterprise_agent_endpoints" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL,
  "agent_id" varchar(26) NOT NULL REFERENCES "enterprise_agents"("id") ON DELETE CASCADE,
  "card_url" text,
  "card_raw" jsonb,
  "card_digest" varchar(80),
  "protocol_version" varchar(32),
  "signature_status" varchar(16) DEFAULT 'none' NOT NULL,
  "supported_interfaces" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "published_at" timestamp with time zone,
  "pending_card_url" text,
  "pending_card_raw" jsonb,
  "pending_card_digest" varchar(80),
  "pending_protocol_version" varchar(32),
  "pending_signature_status" varchar(16),
  "pending_supported_interfaces" jsonb,
  "pending_fetched_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_agent_endpoints_tenant_agent_uq"
  ON "enterprise_agent_endpoints" ("tenant_id", "agent_id");
--> statement-breakpoint
INSERT INTO "enterprise_agent_spaces" ("id", "tenant_id", "slug", "display_name", "is_default", "status")
SELECT substr(md5("id" || ':default-space'), 1, 26), "id", 'default', '缺省空间', true, 'active'
FROM "tenants"
WHERE NOT EXISTS (
  SELECT 1 FROM "enterprise_agent_spaces" s WHERE s."tenant_id" = "tenants"."id" AND s."slug" = 'default'
);
--> statement-breakpoint
UPDATE "enterprise_agents" a
SET "space_id" = s."id"
FROM "enterprise_agent_spaces" s
WHERE a."tenant_id" = s."tenant_id" AND s."slug" = 'default' AND a."space_id" IS NULL;
