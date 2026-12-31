/** Agent 空间仓储。缺省空间 slug 固定为 default。 */

import { enterpriseAgentSpaces as pgSpaces } from "@agenticx/db-schema";
import { enterpriseAgentSpaces as mysqlSpaces } from "@agenticx/db-schema/mysql";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";

import { resolveDatabaseConfig } from "../database/config";
import { getIamDb } from "../db";
import { getMysqlRepositoryDb } from "./mysql/db";

export const DEFAULT_AGENT_SPACE_SLUG = "default";
export const DEFAULT_AGENT_SPACE_NAME = "缺省空间";

export type AgentSpace = {
  id: string;
  tenantId: string;
  slug: string;
  displayName: string;
  isDefault: boolean;
  status: string;
};

function isMysql(): boolean {
  return resolveDatabaseConfig().dialect === "mysql";
}

function mapSpace(row: {
  id: string;
  tenantId: string;
  slug: string;
  displayName: string;
  isDefault: boolean | number;
  status: string;
}): AgentSpace {
  return {
    id: row.id,
    tenantId: row.tenantId,
    slug: row.slug,
    displayName: row.displayName,
    isDefault: Boolean(row.isDefault),
    status: row.status,
  };
}

export async function listAgentSpaces(tenantId: string): Promise<AgentSpace[]> {
  if (isMysql()) {
    const db = await getMysqlRepositoryDb();
    const rows = await db.select().from(mysqlSpaces).where(eq(mysqlSpaces.tenantId, tenantId));
    return rows.map(mapSpace);
  }
  const rows = await getIamDb().select().from(pgSpaces).where(eq(pgSpaces.tenantId, tenantId));
  return rows.map(mapSpace);
}

export async function ensureDefaultAgentSpace(tenantId: string): Promise<AgentSpace> {
  const existing = (await listAgentSpaces(tenantId)).find((space) => space.slug === DEFAULT_AGENT_SPACE_SLUG);
  if (existing) return existing;
  const now = new Date();
  const row = {
    id: ulid(),
    tenantId,
    slug: DEFAULT_AGENT_SPACE_SLUG,
    displayName: DEFAULT_AGENT_SPACE_NAME,
    isDefault: true,
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
  if (isMysql()) {
    const db = await getMysqlRepositoryDb();
    await db.insert(mysqlSpaces).values(row);
  } else {
    await getIamDb().insert(pgSpaces).values(row);
  }
  return mapSpace(row);
}

export async function getAgentSpace(tenantId: string, id: string): Promise<AgentSpace | null> {
  if (isMysql()) {
    const db = await getMysqlRepositoryDb();
    const rows = await db
      .select()
      .from(mysqlSpaces)
      .where(and(eq(mysqlSpaces.tenantId, tenantId), eq(mysqlSpaces.id, id)))
      .limit(1);
    return rows[0] ? mapSpace(rows[0]) : null;
  }
  const rows = await getIamDb()
    .select()
    .from(pgSpaces)
    .where(and(eq(pgSpaces.tenantId, tenantId), eq(pgSpaces.id, id)))
    .limit(1);
  return rows[0] ? mapSpace(rows[0]) : null;
}
