import { enterpriseAccessRules as table } from "@agenticx/db-schema/mysql";
import { and, eq, inArray } from "drizzle-orm";
import { ulid } from "ulid";

import {
  parseAgentChain,
  validateAccessRuleInput,
  type AccessRuleInput,
  type AccessRuleRecord,
} from "../../access-rules-shared";
import { getAdminMysqlDb } from "./database";

function timeText(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return "";
}

function toRecord(row: typeof table.$inferSelect): AccessRuleRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    template: row.template as AccessRuleRecord["template"],
    subjectKind: row.subjectKind as AccessRuleRecord["subjectKind"],
    subjectValue: row.subjectValue,
    agentChain: parseAgentChain(row.agentChain),
    resourceType: row.resourceType as AccessRuleRecord["resourceType"],
    resourceValue: row.resourceValue,
    effect: row.effect as AccessRuleRecord["effect"],
    priority: row.priority,
    status: row.status as AccessRuleRecord["status"],
    createdBy: row.createdBy ?? null,
    createdAt: timeText(row.createdAt),
    updatedAt: timeText(row.updatedAt),
  };
}

export async function listAccessRules(tenantId: string): Promise<AccessRuleRecord[]> {
  const db = getAdminMysqlDb();
  const rows = await db.select().from(table).where(eq(table.tenantId, tenantId));
  return rows.map(toRecord).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listPublishedAccessRules(): Promise<AccessRuleRecord[]> {
  const db = getAdminMysqlDb();
  const rows = await db.select().from(table).where(eq(table.status, "published"));
  return rows.map(toRecord);
}

export async function createAccessRule(tenantId: string, userId: string, raw: AccessRuleInput): Promise<AccessRuleRecord> {
  const input = validateAccessRuleInput(raw);
  const db = getAdminMysqlDb();
  const id = ulid();
  const now = new Date();
  await db.insert(table).values({
    id,
    tenantId,
    name: input.name,
    template: input.template,
    subjectKind: input.subjectKind,
    subjectValue: input.subjectValue,
    agentChain: input.agentChain,
    resourceType: input.resourceType,
    resourceValue: input.resourceValue,
    effect: input.effect,
    priority: input.priority,
    status: "draft",
    createdBy: userId,
    createdAt: now,
    updatedAt: now,
  });
  const created = (await listAccessRules(tenantId)).find((row) => row.id === id);
  if (!created) throw new Error("create access rule failed");
  return created;
}

export async function updateAccessRule(tenantId: string, id: string, raw: Partial<AccessRuleInput> & { status?: "draft" | "published" }): Promise<AccessRuleRecord> {
  const db = getAdminMysqlDb();
  const [existing] = await db.select().from(table).where(and(eq(table.tenantId, tenantId), eq(table.id, id))).limit(1);
  if (!existing) throw new Error("rule not found");
  if (existing.status === "published" && raw.status !== "draft") {
    throw new Error("published rule cannot change match fields");
  }
  const merged = validateAccessRuleInput({
    name: raw.name ?? existing.name,
    template: (raw.template ?? existing.template) as AccessRuleInput["template"],
    subjectKind: (raw.subjectKind ?? existing.subjectKind) as AccessRuleInput["subjectKind"],
    subjectValue: raw.subjectValue ?? existing.subjectValue,
    agentChain: raw.agentChain ?? parseAgentChain(existing.agentChain),
    resourceType: (raw.resourceType ?? existing.resourceType) as AccessRuleInput["resourceType"],
    resourceValue: raw.resourceValue ?? existing.resourceValue,
    effect: (raw.effect ?? existing.effect) as AccessRuleInput["effect"],
    priority: raw.priority ?? existing.priority,
  });
  const status = raw.status === "draft" || raw.status === "published" ? raw.status : existing.status;
  await db
    .update(table)
    .set({
      name: merged.name,
      template: merged.template,
      subjectKind: merged.subjectKind,
      subjectValue: merged.subjectValue,
      agentChain: merged.agentChain,
      resourceType: merged.resourceType,
      resourceValue: merged.resourceValue,
      effect: merged.effect,
      priority: merged.priority,
      status,
      updatedAt: new Date(),
    })
    .where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
  const updated = (await listAccessRules(tenantId)).find((row) => row.id === id);
  if (!updated) throw new Error("update access rule failed");
  return updated;
}

export async function deleteAccessRule(tenantId: string, id: string): Promise<void> {
  const db = getAdminMysqlDb();
  await db.delete(table).where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
}

export async function publishAccessRules(tenantId: string, ids: string[]): Promise<AccessRuleRecord[]> {
  if (ids.length === 0) return listAccessRules(tenantId);
  const db = getAdminMysqlDb();
  await db
    .update(table)
    .set({ status: "published", updatedAt: new Date() })
    .where(and(eq(table.tenantId, tenantId), inArray(table.id, ids)));
  return listAccessRules(tenantId);
}
