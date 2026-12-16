/**
 * ED-088（B2 裁决）· 组织快照同步映射与运行记录（MySQL 镜像）。
 *
 * `organization_sync_mappings` 是外部标识 → 本地记录的独立映射表
 * （改名不换键）：租户内按 (kind, external_id) 与 (kind, local_id) 双向
 * 唯一。部门缺席快照时只把映射归档为 disabled（本地部门表无停用列，
 * 本切片不删行）；用户缺席时另置 `users.status=disabled`。
 *
 * `organization_sync_runs` 每行是一次 apply 的回执：处置清单、计数汇总
 * 与执行前映像（preimage）落 json，供预览核对与回滚取证。
 */
import { index, json, mysqlTable, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

import { auditColumns, ulid } from "./_shared";
import { tenants } from "./tenants";

export const organizationSyncMappings = mysqlTable(
  "organization_sync_mappings",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    entityKind: varchar("entity_kind", { length: 16 }).notNull(),
    externalId: varchar("external_id", { length: 128 }).notNull(),
    localId: ulid("local_id").notNull(),
    status: varchar("status", { length: 16 }).notNull().default("active"),
    ...auditColumns,
  },
  (table) => ({
    tenantKindExternalUq: uniqueIndex("org_sync_mappings_tenant_kind_external_uq").on(
      table.tenantId,
      table.entityKind,
      table.externalId,
    ),
    tenantKindLocalUq: uniqueIndex("org_sync_mappings_tenant_kind_local_uq").on(
      table.tenantId,
      table.entityKind,
      table.localId,
    ),
    tenantKindStatusIdx: index("org_sync_mappings_tenant_kind_status_idx").on(
      table.tenantId,
      table.entityKind,
      table.status,
    ),
  }),
);

export const organizationSyncRuns = mysqlTable(
  "organization_sync_runs",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    source: varchar("source", { length: 64 }).notNull().default("snapshot"),
    status: varchar("status", { length: 16 }).notNull().default("applied"),
    triggeredBy: varchar("triggered_by", { length: 128 }),
    summary: json("summary").$type<Record<string, unknown>>().notNull().default({}),
    operations: json("operations").$type<unknown[]>().notNull().default([]),
    preimage: json("preimage").$type<unknown[]>().notNull().default([]),
    ...auditColumns,
  },
  (table) => ({
    tenantCreatedIdx: index("org_sync_runs_tenant_created_idx").on(
      table.tenantId,
      table.createdAt,
    ),
  }),
);

export type OrganizationSyncMapping = typeof organizationSyncMappings.$inferSelect;
export type NewOrganizationSyncMapping = typeof organizationSyncMappings.$inferInsert;
export type OrganizationSyncRun = typeof organizationSyncRuns.$inferSelect;
export type NewOrganizationSyncRun = typeof organizationSyncRuns.$inferInsert;
