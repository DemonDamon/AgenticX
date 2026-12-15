import { bigint, index, jsonb, pgTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";

import { auditColumns, ulid } from "./_shared";

/**
 * ED-111 · 超限额度临时提额申请（仅 user 作用域，tokens-only）。
 * pending（待直属部门管理员审批）-> active（已生效增量）-> expired（到期回收）；
 * pending -> rejected。审批本身复用 ECP approval_requests（resource_type=quota_increment）。
 */
export const enterpriseQuotaIncrementRequests = pgTable(
  "enterprise_quota_increment_requests",
  {
    id: ulid("id").primaryKey(),
    tenantId: varchar("tenant_id", { length: 26 }).notNull(),
    requesterUserId: ulid("requester_user_id").notNull(),
    /** 申请提交时直属部门快照（审批人路由依据）。 */
    deptId: ulid("dept_id"),
    scopeType: varchar("scope_type", { length: 16 }).default("user").notNull(),
    incrementTokens: bigint("increment_tokens", { mode: "number" }).notNull(),
    reason: text("reason"),
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    approvalRequestId: ulid("approval_request_id"),
    /** 审批时快照的基线月度 tokens；生效期间随 plan 重映射刷新为当前基线。 */
    baseMonthlyTokens: bigint("base_monthly_tokens", { mode: "number" }),
    effectiveMonthlyTokens: bigint("effective_monthly_tokens", { mode: "number" }),
    baseRuleJson: jsonb("base_rule_json").$type<Record<string, unknown> | null>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    effectiveAt: timestamp("effective_at", { withTimezone: true }),
    reclaimedAt: timestamp("reclaimed_at", { withTimezone: true }),
    ...auditColumns,
  },
  (table) => ({
    tenantStatusExpiryIdx: index("enterprise_quota_inc_tenant_status_expiry_idx").on(
      table.tenantId,
      table.status,
      table.expiresAt,
    ),
    tenantRequesterIdx: index("enterprise_quota_inc_tenant_requester_idx").on(
      table.tenantId,
      table.requesterUserId,
      table.status,
    ),
    approvalRequestUq: uniqueIndex("enterprise_quota_inc_approval_request_uq").on(
      table.approvalRequestId,
    ),
  }),
);

export type QuotaIncrementRequestRow = typeof enterpriseQuotaIncrementRequests.$inferSelect;
