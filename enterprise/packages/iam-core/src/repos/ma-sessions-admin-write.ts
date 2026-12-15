import { maSessions as pgSessions } from "@agenticx/db-schema";
import { maSessions as mysqlSessions } from "@agenticx/db-schema/mysql";
import { and, eq, notInArray, type SQL } from "drizzle-orm";

import { resolveDatabaseConfig } from "../database/config";
import { getIamDb } from "../db";
import { getMysqlRepositoryDb } from "./mysql/db";
import { getMaSession, type MaSessionDetail } from "./ma-sessions-read";

const NON_ARCHIVABLE_STATUSES = ["running", "rescheduling"];

export type ArchiveMaSessionResult =
  | { kind: "archived"; session: MaSessionDetail }
  | { kind: "running" }
  | { kind: "missing" };

/** 运行中与重试中不可归档；其余现行状态可归档。 */
export function isArchivableStatus(status: string): boolean {
  return !NON_ARCHIVABLE_STATUSES.includes(status);
}

/** 置真写入收藏两键，置假删除这两键。不修改入参。 */
export function mergeAdminFavorite(
  metadata: Record<string, unknown>,
  favorite: boolean,
  atIso: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...metadata };
  if (favorite) {
    next.adminFavorite = true;
    next.adminFavoriteAt = atIso;
    return next;
  }
  delete next.adminFavorite;
  delete next.adminFavoriteAt;
  return next;
}

export async function updateMaSessionTitle(
  tenantId: string,
  id: string,
  title: string,
): Promise<MaSessionDetail | null> {
  const existing = await getMaSession(tenantId, id);
  if (!existing) return null;
  await updateColumns(tenantId, id, { title, updatedAt: new Date() }, false);
  return getMaSession(tenantId, id);
}

export async function setMaSessionFavorite(
  tenantId: string,
  id: string,
  favorite: boolean,
): Promise<MaSessionDetail | null> {
  const existing = await getMaSession(tenantId, id);
  if (!existing) return null;
  const metadata = mergeAdminFavorite(existing.metadata, favorite, new Date().toISOString());
  await updateColumns(tenantId, id, { metadata, updatedAt: new Date() }, false);
  return getMaSession(tenantId, id);
}

export async function archiveMaSession(tenantId: string, id: string): Promise<ArchiveMaSessionResult> {
  const existing = await getMaSession(tenantId, id);
  if (!existing) return { kind: "missing" };
  if (!isArchivableStatus(existing.status)) return { kind: "running" };
  const wrote = await updateColumns(
    tenantId,
    id,
    { status: "archived", archivedAt: new Date(), updatedAt: new Date() },
    true,
  );
  const session = await getMaSession(tenantId, id);
  if (!session) return { kind: "missing" };
  if (wrote === 0 && !isArchivableStatus(session.status)) return { kind: "running" };
  return { kind: "archived", session };
}

type ColumnPatch = {
  title?: string;
  metadata?: Record<string, unknown>;
  status?: string;
  archivedAt?: Date;
  updatedAt: Date;
};

async function updateColumns(
  tenantId: string,
  id: string,
  values: ColumnPatch,
  archivableOnly: boolean,
): Promise<number> {
  const dialect = resolveDatabaseConfig().dialect;
  switch (dialect) {
    case "postgresql":
      return updatePostgres(tenantId, id, values, archivableOnly);
    case "mysql":
      return updateMysql(tenantId, id, values, archivableOnly);
    default: {
      const _never: never = dialect;
      throw new Error(`ma session admin write is not implemented for dialect=${String(_never)}`);
    }
  }
}

async function updatePostgres(
  tenantId: string,
  id: string,
  values: ColumnPatch,
  archivableOnly: boolean,
): Promise<number> {
  const filters: SQL[] = [eq(pgSessions.tenantId, tenantId), eq(pgSessions.id, id)];
  if (archivableOnly) filters.push(notInArray(pgSessions.status, NON_ARCHIVABLE_STATUSES));
  const rows = await getIamDb()
    .update(pgSessions)
    .set(values)
    .where(and(...filters))
    .returning({ id: pgSessions.id });
  return rows.length;
}

async function updateMysql(
  tenantId: string,
  id: string,
  values: ColumnPatch,
  archivableOnly: boolean,
): Promise<number> {
  const filters: SQL[] = [eq(mysqlSessions.tenantId, tenantId), eq(mysqlSessions.id, id)];
  if (archivableOnly) filters.push(notInArray(mysqlSessions.status, NON_ARCHIVABLE_STATUSES));
  const db = await getMysqlRepositoryDb();
  const result = await db.update(mysqlSessions).set(values).where(and(...filters));
  return readAffectedRows(result);
}

function readAffectedRows(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result;
  if (header && typeof header === "object" && "affectedRows" in header) {
    const value = (header as { affectedRows: unknown }).affectedRows;
    return typeof value === "number" ? value : 0;
  }
  return 0;
}
