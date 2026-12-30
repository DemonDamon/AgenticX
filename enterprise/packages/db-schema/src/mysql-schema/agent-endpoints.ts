/** 外部 Agent 名片与接口（MySQL）。 */
import { datetime, json, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

import { enterpriseAgents } from "./agents";
import { auditColumns, ulid } from "./_shared";

export type AgentSupportedInterface = { url: string; transport: string };

export const enterpriseAgentEndpoints = mysqlTable(
  "enterprise_agent_endpoints",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id").notNull(),
    agentId: ulid("agent_id")
      .notNull()
      .references(() => enterpriseAgents.id, { onDelete: "cascade" }),
    cardUrl: text("card_url"),
    cardRaw: json("card_raw").$type<Record<string, unknown>>(),
    cardDigest: varchar("card_digest", { length: 80 }),
    protocolVersion: varchar("protocol_version", { length: 32 }),
    signatureStatus: varchar("signature_status", { length: 16 }).notNull().default("none"),
    supportedInterfaces: json("supported_interfaces").notNull().default([]).$type<AgentSupportedInterface[]>(),
    publishedAt: datetime("published_at", { fsp: 6 }),
    pendingCardUrl: text("pending_card_url"),
    pendingCardRaw: json("pending_card_raw").$type<Record<string, unknown>>(),
    pendingCardDigest: varchar("pending_card_digest", { length: 80 }),
    pendingProtocolVersion: varchar("pending_protocol_version", { length: 32 }),
    pendingSignatureStatus: varchar("pending_signature_status", { length: 16 }),
    pendingSupportedInterfaces: json("pending_supported_interfaces").$type<AgentSupportedInterface[]>(),
    pendingFetchedAt: datetime("pending_fetched_at", { fsp: 6 }),
    ...auditColumns,
  },
  (table) => ({
    tenantAgentUq: uniqueIndex("enterprise_agent_endpoints_tenant_agent_uq").on(table.tenantId, table.agentId),
  }),
);

export type EnterpriseAgentEndpointRow = typeof enterpriseAgentEndpoints.$inferSelect;
export type NewEnterpriseAgentEndpointRow = typeof enterpriseAgentEndpoints.$inferInsert;
