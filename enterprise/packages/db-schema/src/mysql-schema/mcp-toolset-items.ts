import { boolean, index, json, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

import { auditColumns, ulid } from "./_shared";
import { mcpServers } from "./mcp-servers";
import { mcpToolsets } from "./mcp-toolsets";
import { tenants } from "./tenants";

/** 工具集成员（MySQL）。保存时固化源版本与工具定义快照，源变化不自动生效。 */
export const mcpToolsetItems = mysqlTable(
  "mcp_toolset_items",
  {
    id: ulid("id").primaryKey(),
    toolsetId: ulid("toolset_id")
      .notNull()
      .references(() => mcpToolsets.id, { onDelete: "cascade" }),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    sourceServerId: ulid("source_server_id")
      .notNull()
      .references(() => mcpServers.id, { onDelete: "restrict" }),
    sourceServerName: varchar("source_server_name", { length: 64 }).notNull(),
    sourceVersionId: ulid("source_version_id"),
    sourceToolName: varchar("source_tool_name", { length: 128 }).notNull(),
    publicName: varchar("public_name", { length: 128 }).notNull(),
    description: text("description"),
    inputSchema: json("input_schema").notNull().default({}).$type<Record<string, unknown>>(),
    outputSchema: json("output_schema").$type<Record<string, unknown>>(),
    tags: json("tags").$type<string[]>().notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    sourceFingerprint: varchar("source_fingerprint", { length: 64 }).notNull(),
    ...auditColumns,
  },
  (table) => ({
    toolsetPublicUq: uniqueIndex("mcp_toolset_items_toolset_public_uq").on(table.toolsetId, table.publicName),
    toolsetSourceUq: uniqueIndex("mcp_toolset_items_toolset_source_uq").on(
      table.toolsetId,
      table.sourceServerId,
      table.sourceToolName,
    ),
    toolsetIdx: index("mcp_toolset_items_toolset_idx").on(table.toolsetId),
  }),
);

export type McpToolsetItemRow = typeof mcpToolsetItems.$inferSelect;
export type NewMcpToolsetItemRow = typeof mcpToolsetItems.$inferInsert;
