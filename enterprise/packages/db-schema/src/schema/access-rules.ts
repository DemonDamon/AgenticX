/**
 * 用户到 Agent 到工具的访问规则。主体沿用分配键口径；链为空表示不限制。
 * 只有 status=published 的行进入网关快照。
 */
import { boolean, index, integer, jsonb, pgTable, varchar } from "drizzle-orm/pg-core";

import { auditColumns, ulid } from "./_shared";
import { tenants } from "./tenants";

export const enterpriseAccessRules = pgTable(
  "enterprise_access_rules",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 128 }).notNull(),
    template: varchar("template", { length: 32 }).notNull(),
    subjectKind: varchar("subject_kind", { length: 16 }).notNull(),
    subjectValue: varchar("subject_value", { length: 128 }).notNull(),
    agentChain: jsonb("agent_chain").$type<string[]>().notNull().default([]),
    resourceType: varchar("resource_type", { length: 16 }).notNull(),
    resourceValue: varchar("resource_value", { length: 256 }).notNull(),
    effect: varchar("effect", { length: 32 }).notNull(),
    allowSelfApprove: boolean("allow_self_approve").notNull().default(false),
    priority: integer("priority").notNull().default(0),
    status: varchar("status", { length: 16 }).notNull().default("draft"),
    createdBy: varchar("created_by", { length: 26 }),
    ...auditColumns,
  },
  (table) => ({
    tenantStatusIdx: index("enterprise_access_rules_tenant_status_idx").on(table.tenantId, table.status),
    tenantUpdatedIdx: index("enterprise_access_rules_tenant_updated_idx").on(table.tenantId, table.updatedAt),
  }),
);

export type EnterpriseAccessRuleRow = typeof enterpriseAccessRules.$inferSelect;
export type NewEnterpriseAccessRuleRow = typeof enterpriseAccessRules.$inferInsert;
