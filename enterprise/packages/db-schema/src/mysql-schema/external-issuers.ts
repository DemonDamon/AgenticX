/**
 * 外部签发方信任来源（MySQL）。algorithms / claims 落为 json。
 */
import { boolean, index, json, mysqlTable, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

import { auditColumns, ulid } from "./_shared";
import { tenants } from "./tenants";

export const enterpriseExternalIssuers = mysqlTable(
  "enterprise_external_issuers",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 128 }).notNull(),
    issuer: varchar("issuer", { length: 512 }).notNull(),
    jwksUrl: varchar("jwks_url", { length: 1024 }).notNull(),
    audience: varchar("audience", { length: 256 }).notNull().default(""),
    algorithms: json("algorithms").$type<string[]>().notNull().default([]),
    claims: json("claims").$type<Record<string, string>>().notNull().default({}),
    enabled: boolean("enabled").notNull().default(true),
    ...auditColumns,
  },
  (table) => ({
    tenantIssuerUq: uniqueIndex("enterprise_external_issuers_tenant_issuer_uq").on(table.tenantId, table.issuer),
    tenantEnabledIdx: index("enterprise_external_issuers_tenant_enabled_idx").on(table.tenantId, table.enabled),
  }),
);

export type EnterpriseExternalIssuerRow = typeof enterpriseExternalIssuers.$inferSelect;
export type NewEnterpriseExternalIssuerRow = typeof enterpriseExternalIssuers.$inferInsert;
