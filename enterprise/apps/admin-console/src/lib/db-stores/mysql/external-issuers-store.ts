import { enterpriseExternalIssuers as table } from "@agenticx/db-schema/mysql";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";

import {
  validateExternalIssuerInput,
  type ExternalIssuerInput,
  type ExternalIssuerRecord,
} from "../../external-issuers-shared";
import { getAdminMysqlDb } from "./database";

function timeText(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return "";
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function asClaimMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

function toRecord(row: typeof table.$inferSelect): ExternalIssuerRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    issuer: row.issuer,
    jwksUrl: row.jwksUrl,
    audience: row.audience,
    algorithms: asStringArray(row.algorithms),
    claims: asClaimMap(row.claims),
    enabled: Boolean(row.enabled),
    createdAt: timeText(row.createdAt),
    updatedAt: timeText(row.updatedAt),
  };
}

export async function listExternalIssuers(tenantId: string): Promise<ExternalIssuerRecord[]> {
  const db = getAdminMysqlDb();
  const rows = await db.select().from(table).where(eq(table.tenantId, tenantId));
  return rows.map(toRecord).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listEnabledExternalIssuersInternal(): Promise<ExternalIssuerRecord[]> {
  const db = getAdminMysqlDb();
  const rows = await db.select().from(table).where(eq(table.enabled, true));
  return rows.map(toRecord);
}

export async function createExternalIssuer(tenantId: string, raw: ExternalIssuerInput): Promise<ExternalIssuerRecord> {
  const input = validateExternalIssuerInput(raw);
  const db = getAdminMysqlDb();
  const id = ulid();
  const now = new Date();
  await db.insert(table).values({
    id,
    tenantId,
    name: input.name,
    issuer: input.issuer,
    jwksUrl: input.jwksUrl,
    audience: input.audience,
    algorithms: input.algorithms,
    claims: input.claims,
    enabled: input.enabled,
    createdAt: now,
    updatedAt: now,
  });
  const created = (await listExternalIssuers(tenantId)).find((row) => row.id === id);
  if (!created) throw new Error("保存失败");
  return created;
}

export async function updateExternalIssuer(
  tenantId: string,
  id: string,
  raw: Partial<ExternalIssuerInput>,
): Promise<ExternalIssuerRecord> {
  const db = getAdminMysqlDb();
  const [existing] = await db
    .select()
    .from(table)
    .where(and(eq(table.tenantId, tenantId), eq(table.id, id)))
    .limit(1);
  if (!existing) throw new Error("记录不存在");
  const current = toRecord(existing);
  const merged = validateExternalIssuerInput({
    name: raw.name ?? current.name,
    issuer: raw.issuer ?? current.issuer,
    jwksUrl: raw.jwksUrl ?? current.jwksUrl,
    audience: raw.audience ?? current.audience,
    algorithms: raw.algorithms ?? current.algorithms,
    claims: raw.claims ?? current.claims,
    enabled: raw.enabled ?? current.enabled,
  });
  await db
    .update(table)
    .set({
      name: merged.name,
      issuer: merged.issuer,
      jwksUrl: merged.jwksUrl,
      audience: merged.audience,
      algorithms: merged.algorithms,
      claims: merged.claims,
      enabled: merged.enabled,
      updatedAt: new Date(),
    })
    .where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
  const updated = (await listExternalIssuers(tenantId)).find((row) => row.id === id);
  if (!updated) throw new Error("更新失败");
  return updated;
}

export async function deleteExternalIssuer(tenantId: string, id: string): Promise<void> {
  const db = getAdminMysqlDb();
  await db.delete(table).where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
}
