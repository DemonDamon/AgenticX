import { boolean, index, jsonb, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

import { auditColumns, ulid } from "./_shared";
import { tenants } from "./tenants";

export const enterpriseApprovalTickets = pgTable(
  "enterprise_approval_tickets",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 32 }).notNull(),
    requesterId: varchar("requester_id", { length: 128 }).notNull(),
    agentChain: jsonb("agent_chain").$type<string[]>().notNull().default([]),
    resourceType: varchar("resource_type", { length: 16 }).notNull(),
    resourceValue: varchar("resource_value", { length: 256 }).notNull(),
    paramsSha256: varchar("params_sha256", { length: 64 }).notNull(),
    ruleId: varchar("rule_id", { length: 26 }).notNull(),
    ruleVersion: varchar("rule_version", { length: 128 }).notNull().default(""),
    allowSelfApprove: boolean("allow_self_approve").notNull().default(false),
    status: varchar("status", { length: 16 }).notNull().default("pending"),
    approverId: varchar("approver_id", { length: 128 }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    ...auditColumns,
  },
  (table) => ({
    tenantRequesterIdx: index("enterprise_approval_tickets_tenant_requester_idx").on(
      table.tenantId,
      table.requesterId,
      table.status,
      table.createdAt,
    ),
  }),
);

export type EnterpriseApprovalTicketRow = typeof enterpriseApprovalTickets.$inferSelect;
