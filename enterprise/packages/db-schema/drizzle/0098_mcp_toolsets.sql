CREATE TABLE IF NOT EXISTS "mcp_toolsets" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "name" varchar(64) NOT NULL,
  "display_name" varchar(128),
  "return_mode" varchar(16) DEFAULT 'search' NOT NULL,
  "return_tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "required_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "rate_limit" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "mcp_toolsets_return_mode_chk" CHECK ("return_mode" IN ('full', 'search', 'tag'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_toolsets_tenant_name_uq"
  ON "mcp_toolsets" ("tenant_id", "name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_toolsets_tenant_status_idx"
  ON "mcp_toolsets" ("tenant_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_toolset_items" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "toolset_id" varchar(26) NOT NULL REFERENCES "mcp_toolsets"("id") ON DELETE CASCADE,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "source_server_id" varchar(26) NOT NULL REFERENCES "mcp_servers"("id") ON DELETE RESTRICT,
  "source_server_name" varchar(64) NOT NULL,
  "source_version_id" varchar(26),
  "source_tool_name" varchar(128) NOT NULL,
  "public_name" varchar(128) NOT NULL,
  "description" text,
  "input_schema" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "output_schema" jsonb,
  "tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "source_fingerprint" varchar(64) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_toolset_items_toolset_public_uq"
  ON "mcp_toolset_items" ("toolset_id", "public_name");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_toolset_items_toolset_source_uq"
  ON "mcp_toolset_items" ("toolset_id", "source_server_id", "source_tool_name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_toolset_items_toolset_idx"
  ON "mcp_toolset_items" ("toolset_id");
