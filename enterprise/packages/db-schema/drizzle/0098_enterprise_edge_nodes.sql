CREATE TABLE IF NOT EXISTS "enterprise_edge_nodes" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL,
  "user_id" varchar(26) NOT NULL,
  "dept_id" varchar(26),
  "device_id" varchar(64) NOT NULL,
  "display_name" varchar(128) NOT NULL,
  "last_seen_at" timestamp with time zone NOT NULL,
  "status" varchar(16) DEFAULT 'offline' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_edge_nodes_tenant_device_uq"
  ON "enterprise_edge_nodes" ("tenant_id", "device_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_edge_nodes_owner_seen_idx"
  ON "enterprise_edge_nodes" ("tenant_id", "user_id", "last_seen_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "enterprise_edge_shares" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL,
  "node_id" varchar(26) NOT NULL,
  "owner_user_id" varchar(26) NOT NULL,
  "hosted_name" varchar(64) NOT NULL,
  "local_name" varchar(64) NOT NULL,
  "kind" varchar(16) DEFAULT 'mcp' NOT NULL,
  "caller_scope" varchar(16) DEFAULT 'self' NOT NULL,
  "tools_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_edge_shares_tenant_hosted_uq"
  ON "enterprise_edge_shares" ("tenant_id", "hosted_name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_edge_shares_owner_status_idx"
  ON "enterprise_edge_shares" ("tenant_id", "owner_user_id", "status");
