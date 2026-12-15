/**
 * ED-091（D1 模型 A）· 企业租户技能不可变版本记录（MySQL 镜像）。
 *
 * 每行是一次登记的元数据 + 包 URI/摘要快照（D7 暂行口径：只存元数据与
 * 摘要，不复制包体）；既有行不可改写。现行版本由
 * `enterprise_skills.current_version_id` 指针指向，回退只切换指针（D3）。
 * 与平台目录版本链（`platform_catalog_item_versions`）分表分界，互不代证。
 */
import { index, json, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

import { auditColumns, ulid } from "./_shared";
import { enterpriseSkills } from "./capability-packs";
import { tenants } from "./tenants";

export const enterpriseSkillVersions = mysqlTable(
  "enterprise_skill_versions",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    skillId: ulid("skill_id")
      .notNull()
      .references(() => enterpriseSkills.id, { onDelete: "cascade" }),
    version: varchar("version", { length: 32 }).notNull(),
    bundleUri: text("bundle_uri"),
    bundleDigest: varchar("bundle_digest", { length: 128 }),
    scanVerdict: varchar("scan_verdict", { length: 16 }),
    scanSource: varchar("scan_source", { length: 32 }),
    scannedAt: varchar("scanned_at", { length: 32 }),
    scannedBy: varchar("scanned_by", { length: 128 }),
    scanFindings: json("scan_findings").$type<unknown[]>().notNull().default([]),
    /** 登记当刻的货架状态快照；回退资格按此判定（层 P 扫描门）。 */
    shelfStatus: varchar("shelf_status", { length: 16 }).notNull().default("draft"),
    ...auditColumns,
  },
  (table) => ({
    skillVersionUq: uniqueIndex("enterprise_skill_versions_skill_version_uq").on(
      table.skillId,
      table.version,
    ),
    tenantSkillIdx: index("enterprise_skill_versions_tenant_skill_idx").on(
      table.tenantId,
      table.skillId,
    ),
  }),
);

export type EnterpriseSkillVersionRow = typeof enterpriseSkillVersions.$inferSelect;
export type NewEnterpriseSkillVersionRow = typeof enterpriseSkillVersions.$inferInsert;
