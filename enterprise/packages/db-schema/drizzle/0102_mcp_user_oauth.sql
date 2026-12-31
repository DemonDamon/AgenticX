CREATE TABLE IF NOT EXISTS "mcp_user_oauth_clients" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "server_id" varchar(26) NOT NULL REFERENCES "mcp_servers"("id") ON DELETE CASCADE,
  "authorization_endpoint" varchar(1024) NOT NULL,
  "token_endpoint" varchar(1024) NOT NULL,
  "client_id" varchar(256) NOT NULL,
  "client_secret_cipher" text,
  "scopes" varchar(1024) DEFAULT '' NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_user_oauth_clients_tenant_server_uq"
  ON "mcp_user_oauth_clients" ("tenant_id", "server_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_user_oauth_grants" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "user_id" varchar(26) NOT NULL,
  "server_id" varchar(26) NOT NULL REFERENCES "mcp_servers"("id") ON DELETE CASCADE,
  "token_cipher" text NOT NULL,
  "scopes" varchar(1024) DEFAULT '' NOT NULL,
  "expires_at" timestamp with time zone,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_user_oauth_grants_tenant_user_server_uq"
  ON "mcp_user_oauth_grants" ("tenant_id", "user_id", "server_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_user_oauth_grants_tenant_user_idx"
  ON "mcp_user_oauth_grants" ("tenant_id", "user_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_user_oauth_states" (
  "state_hash" varchar(64) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL,
  "user_id" varchar(26) NOT NULL,
  "server_id" varchar(26) NOT NULL,
  "verifier_cipher" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_user_oauth_states_expires_idx"
  ON "mcp_user_oauth_states" ("expires_at");
