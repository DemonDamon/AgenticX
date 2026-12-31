/**
 * 用户委托访问外部工具（MySQL）。令牌与 verifier 只存信封密文。
 */
import { datetime, index, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

import { auditColumns, ulid } from "./_shared";
import { mcpServers } from "./mcp-servers";
import { tenants } from "./tenants";

export const mcpUserOauthClients = mysqlTable(
  "mcp_user_oauth_clients",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    serverId: ulid("server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
    authorizationEndpoint: varchar("authorization_endpoint", { length: 1024 }).notNull(),
    tokenEndpoint: varchar("token_endpoint", { length: 1024 }).notNull(),
    clientId: varchar("client_id", { length: 256 }).notNull(),
    clientSecretCipher: text("client_secret_cipher"),
    scopes: varchar("scopes", { length: 1024 }).notNull().default(""),
    status: varchar("status", { length: 16 }).notNull().default("active"),
    ...auditColumns,
  },
  (table) => ({
    tenantServerUq: uniqueIndex("mcp_user_oauth_clients_tenant_server_uq").on(table.tenantId, table.serverId),
  }),
);

export const mcpUserOauthGrants = mysqlTable(
  "mcp_user_oauth_grants",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: ulid("user_id").notNull(),
    serverId: ulid("server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "cascade" }),
    tokenCipher: text("token_cipher").notNull(),
    scopes: varchar("scopes", { length: 1024 }).notNull().default(""),
    expiresAt: datetime("expires_at", { fsp: 6 }),
    status: varchar("status", { length: 16 }).notNull().default("active"),
    revokedAt: datetime("revoked_at", { fsp: 6 }),
    ...auditColumns,
  },
  (table) => ({
    tenantUserServerUq: uniqueIndex("mcp_user_oauth_grants_tenant_user_server_uq").on(
      table.tenantId,
      table.userId,
      table.serverId,
    ),
    tenantUserIdx: index("mcp_user_oauth_grants_tenant_user_idx").on(table.tenantId, table.userId, table.status),
  }),
);

export const mcpUserOauthStates = mysqlTable(
  "mcp_user_oauth_states",
  {
    stateHash: varchar("state_hash", { length: 64 }).primaryKey(),
    tenantId: ulid("tenant_id").notNull(),
    userId: ulid("user_id").notNull(),
    serverId: ulid("server_id").notNull(),
    verifierCipher: text("verifier_cipher").notNull(),
    expiresAt: datetime("expires_at", { fsp: 6 }).notNull(),
    consumedAt: datetime("consumed_at", { fsp: 6 }),
    createdAt: datetime("created_at", { fsp: 6 }).notNull(),
  },
  (table) => ({
    expiresIdx: index("mcp_user_oauth_states_expires_idx").on(table.expiresAt),
  }),
);

export type McpUserOauthClientRow = typeof mcpUserOauthClients.$inferSelect;
export type McpUserOauthGrantRow = typeof mcpUserOauthGrants.$inferSelect;
export type McpUserOauthStateRow = typeof mcpUserOauthStates.$inferSelect;
