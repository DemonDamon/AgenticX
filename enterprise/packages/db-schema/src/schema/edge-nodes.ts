import { index, jsonb, pgTable, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";

import { auditColumns, ulid } from "./_shared";

/** Desktop edge node bound to an employee PAT. Not a login device-code row. */
export const enterpriseEdgeNodes = pgTable(
  "enterprise_edge_nodes",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id").notNull(),
    userId: ulid("user_id").notNull(),
    deptId: ulid("dept_id"),
    deviceId: varchar("device_id", { length: 64 }).notNull(),
    displayName: varchar("display_name", { length: 128 }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("offline"),
    ...auditColumns,
  },
  (table) => ({
    tenantDeviceUq: uniqueIndex("enterprise_edge_nodes_tenant_device_uq").on(table.tenantId, table.deviceId),
    ownerSeenIdx: index("enterprise_edge_nodes_owner_seen_idx").on(table.tenantId, table.userId, table.lastSeenAt),
  }),
);

/** Employee-selected stdio MCP shares. Default is no rows. */
export const enterpriseEdgeShares = pgTable(
  "enterprise_edge_shares",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id").notNull(),
    nodeId: ulid("node_id").notNull(),
    ownerUserId: ulid("owner_user_id").notNull(),
    hostedName: varchar("hosted_name", { length: 64 }).notNull(),
    localName: varchar("local_name", { length: 64 }).notNull(),
    kind: varchar("kind", { length: 16 }).notNull().default("mcp"),
    callerScope: varchar("caller_scope", { length: 16 }).notNull().default("self"),
    toolsJson: jsonb("tools_json").notNull().default([]).$type<unknown[]>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("active"),
    ...auditColumns,
  },
  (table) => ({
    tenantHostedUq: uniqueIndex("enterprise_edge_shares_tenant_hosted_uq").on(table.tenantId, table.hostedName),
    ownerStatusIdx: index("enterprise_edge_shares_owner_status_idx").on(
      table.tenantId,
      table.ownerUserId,
      table.status,
    ),
  }),
);

export type EnterpriseEdgeNodeRow = typeof enterpriseEdgeNodes.$inferSelect;
export type EnterpriseEdgeShareRow = typeof enterpriseEdgeShares.$inferSelect;
