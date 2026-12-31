/** 外部 Agent 名片端点仓储。 */

import { enterpriseAgentEndpoints as pgEndpoints } from "@agenticx/db-schema";
import { enterpriseAgentEndpoints as mysqlEndpoints } from "@agenticx/db-schema/mysql";
import { and, eq } from "drizzle-orm";

import { resolveDatabaseConfig } from "../database/config";
import { getIamDb } from "../db";
import { getMysqlRepositoryDb } from "./mysql/db";

export type AgentSupportedInterface = { url: string; transport: string };
export type AgentSignatureStatus = "none" | "unverified" | "invalid";

export type AgentEndpoint = {
  id: string;
  tenantId: string;
  agentId: string;
  cardUrl: string | null;
  cardRaw: Record<string, unknown> | null;
  cardDigest: string | null;
  protocolVersion: string | null;
  signatureStatus: AgentSignatureStatus;
  supportedInterfaces: AgentSupportedInterface[];
  pendingCardUrl: string | null;
  pendingCardRaw: Record<string, unknown> | null;
  pendingCardDigest: string | null;
  pendingProtocolVersion: string | null;
  pendingSignatureStatus: string | null;
  pendingSupportedInterfaces: AgentSupportedInterface[] | null;
};

function isMysql(): boolean {
  return resolveDatabaseConfig().dialect === "mysql";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value) return null;
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value) as unknown);
    } catch {
      return null;
    }
  }
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function asInterfaces(value: unknown): AgentSupportedInterface[] {
  const raw = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const url = String((item as { url?: unknown }).url ?? "").trim();
    const transport = String((item as { transport?: unknown }).transport ?? "").trim() || "JSONRPC";
    return url ? [{ url, transport }] : [];
  });
}

function asSignature(value: unknown): AgentSignatureStatus {
  if (value === "unverified" || value === "invalid") return value;
  return "none";
}

function mapEndpoint(row: Record<string, unknown>): AgentEndpoint {
  return {
    id: String(row.id ?? ""),
    tenantId: String(row.tenantId ?? ""),
    agentId: String(row.agentId ?? ""),
    cardUrl: row.cardUrl == null ? null : String(row.cardUrl),
    cardRaw: asRecord(row.cardRaw),
    cardDigest: row.cardDigest == null ? null : String(row.cardDigest),
    protocolVersion: row.protocolVersion == null ? null : String(row.protocolVersion),
    signatureStatus: asSignature(row.signatureStatus),
    supportedInterfaces: asInterfaces(row.supportedInterfaces),
    pendingCardUrl: row.pendingCardUrl == null ? null : String(row.pendingCardUrl),
    pendingCardRaw: asRecord(row.pendingCardRaw),
    pendingCardDigest: row.pendingCardDigest == null ? null : String(row.pendingCardDigest),
    pendingProtocolVersion: row.pendingProtocolVersion == null ? null : String(row.pendingProtocolVersion),
    pendingSignatureStatus: row.pendingSignatureStatus == null ? null : String(row.pendingSignatureStatus),
    pendingSupportedInterfaces: row.pendingSupportedInterfaces == null ? null : asInterfaces(row.pendingSupportedInterfaces),
  };
}

export async function getAgentEndpoint(tenantId: string, agentId: string): Promise<AgentEndpoint | null> {
  if (isMysql()) {
    const db = await getMysqlRepositoryDb();
    const rows = await db
      .select()
      .from(mysqlEndpoints)
      .where(and(eq(mysqlEndpoints.tenantId, tenantId), eq(mysqlEndpoints.agentId, agentId)))
      .limit(1);
    return rows[0] ? mapEndpoint(rows[0] as Record<string, unknown>) : null;
  }
  const rows = await getIamDb()
    .select()
    .from(pgEndpoints)
    .where(and(eq(pgEndpoints.tenantId, tenantId), eq(pgEndpoints.agentId, agentId)))
    .limit(1);
  return rows[0] ? mapEndpoint(rows[0] as Record<string, unknown>) : null;
}

export async function listAgentEndpoints(tenantId: string): Promise<AgentEndpoint[]> {
  if (isMysql()) {
    const db = await getMysqlRepositoryDb();
    const rows = await db.select().from(mysqlEndpoints).where(eq(mysqlEndpoints.tenantId, tenantId));
    return rows.map((row) => mapEndpoint(row as Record<string, unknown>));
  }
  const rows = await getIamDb().select().from(pgEndpoints).where(eq(pgEndpoints.tenantId, tenantId));
  return rows.map((row) => mapEndpoint(row as Record<string, unknown>));
}

export async function insertAgentEndpoint(row: Record<string, unknown>): Promise<void> {
  if (isMysql()) {
    const db = await getMysqlRepositoryDb();
    await db.insert(mysqlEndpoints).values(row as typeof mysqlEndpoints.$inferInsert);
    return;
  }
  await getIamDb().insert(pgEndpoints).values(row as typeof pgEndpoints.$inferInsert);
}

export async function updateAgentEndpoint(
  tenantId: string,
  agentId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  if (isMysql()) {
    const db = await getMysqlRepositoryDb();
    await db
      .update(mysqlEndpoints)
      .set({ ...patch, updatedAt: new Date() } as Partial<typeof mysqlEndpoints.$inferInsert>)
      .where(and(eq(mysqlEndpoints.tenantId, tenantId), eq(mysqlEndpoints.agentId, agentId)));
    return;
  }
  await getIamDb()
    .update(pgEndpoints)
    .set({ ...patch, updatedAt: new Date() } as Partial<typeof pgEndpoints.$inferInsert>)
    .where(and(eq(pgEndpoints.tenantId, tenantId), eq(pgEndpoints.agentId, agentId)));
}
