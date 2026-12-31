import { index, json, mysqlTable, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

import { auditColumns, ulid } from "./_shared";
import { tenants } from "./tenants";

/** 跨服务工具集（MySQL）。本身作为可 tools/list 的 MCP 服务名，不写入 mcp_servers。 */
export const mcpToolsets = mysqlTable(
  "mcp_toolsets",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 64 }).notNull(),
    displayName: varchar("display_name", { length: 128 }),
    returnMode: varchar("return_mode", { length: 16 }).notNull().default("search"),
    returnTags: json("return_tags").$type<string[]>().notNull().default([]),
    status: varchar("status", { length: 16 }).notNull().default("active"),
    requiredScopes: json("required_scopes").$type<string[]>().notNull().default([]),
    rateLimit: json("rate_limit").notNull().default({}).$type<Record<string, unknown>>(),
    ...auditColumns,
  },
  (table) => ({
    tenantNameUq: uniqueIndex("mcp_toolsets_tenant_name_uq").on(table.tenantId, table.name),
    tenantStatusIdx: index("mcp_toolsets_tenant_status_idx").on(table.tenantId, table.status),
  }),
);

export type McpToolsetRow = typeof mcpToolsets.$inferSelect;
export type NewMcpToolsetRow = typeof mcpToolsets.$inferInsert;
