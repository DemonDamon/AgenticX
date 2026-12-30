/** Agent 空间：按环境或业务线隔离目录。每租户有一个 slug=default 的缺省空间。 */
import { boolean, index, pgTable, uniqueIndex, varchar } from "drizzle-orm/pg-core";

import { auditColumns, ulid } from "./_shared";
import { tenants } from "./tenants";

export const enterpriseAgentSpaces = pgTable(
  "enterprise_agent_spaces",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    slug: varchar("slug", { length: 64 }).notNull(),
    displayName: varchar("display_name", { length: 64 }).notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    status: varchar("status", { length: 16 }).notNull().default("active"),
    ...auditColumns,
  },
  (table) => ({
    tenantSlugUq: uniqueIndex("enterprise_agent_spaces_tenant_slug_uq").on(table.tenantId, table.slug),
    tenantDefaultIdx: index("enterprise_agent_spaces_tenant_default_idx").on(table.tenantId, table.isDefault),
  }),
);

export type EnterpriseAgentSpaceRow = typeof enterpriseAgentSpaces.$inferSelect;
export type NewEnterpriseAgentSpaceRow = typeof enterpriseAgentSpaces.$inferInsert;
