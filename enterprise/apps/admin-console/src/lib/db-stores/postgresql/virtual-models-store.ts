import { enterpriseRuntimeVirtualModels as table } from "@agenticx/db-schema";
import { getIamDb } from "@agenticx/iam-core";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";

import { listProvidersInternal } from "../../model-providers-store";
import {
  detectFallbackCycle,
  parseHeaders,
  parseRouteRule,
  parseTargets,
  requiredTenantId,
  timeText,
  validateVirtualModelInput,
  type VirtualModelInput,
  type VirtualModelRecord,
} from "../../virtual-models-shared";

function toRecord(row: {
  id: string;
  tenantId: string;
  name: string;
  displayName: string;
  enabled: boolean;
  targets: unknown;
  routeRule?: unknown;
  sessionSticky?: unknown;
  sessionIdleSeconds?: unknown;
  sessionHeaders?: unknown;
  fallbackVirtualName?: unknown;
  createdAt: Date | string;
  updatedAt: Date | string;
}): VirtualModelRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    displayName: row.displayName,
    enabled: row.enabled,
    targets: parseTargets(row.targets),
    routeRule: parseRouteRule(row.routeRule),
    sessionSticky: row.sessionSticky === true,
    sessionIdleSeconds: typeof row.sessionIdleSeconds === "number" ? row.sessionIdleSeconds : 3600,
    sessionHeaders: parseHeaders(row.sessionHeaders),
    fallbackVirtualName: typeof row.fallbackVirtualName === "string" ? row.fallbackVirtualName : "",
    createdAt: timeText(row.createdAt),
    updatedAt: timeText(row.updatedAt),
  };
}

async function loadAll(tenantId: string): Promise<VirtualModelRecord[]> {
  const db = getIamDb();
  const rows = await db.select().from(table).where(eq(table.tenantId, tenantId));
  return rows.map(toRecord).sort((a, b) => a.name.localeCompare(b.name));
}

async function multipliersForTargets(models: string[]): Promise<Record<string, number | undefined>> {
  const providers = await listProvidersInternal();
  const out: Record<string, number | undefined> = {};
  for (const model of models) {
    for (const provider of providers) {
      for (const item of provider.models as Array<{ name: string; billingMultiplier?: number }>) {
        if (item.name === model && typeof item.billingMultiplier === "number") {
          out[model] = item.billingMultiplier;
        }
      }
    }
  }
  return out;
}

async function assertFallback(input: VirtualModelInput, tenantId: string, selfId?: string): Promise<void> {
  if (!input.fallbackVirtualName) return;
  const rows = await loadAll(tenantId);
  const byName = new Map(rows.map((row) => [row.name, row]));
  if (!byName.has(input.fallbackVirtualName)) throw new Error("fallback not found");
  detectFallbackCycle(input.name, input.fallbackVirtualName, (name) => {
    if (name === input.name) return input.fallbackVirtualName;
    return byName.get(name)?.fallbackVirtualName;
  });
  void selfId;
}

export async function listVirtualModels(): Promise<VirtualModelRecord[]> {
  return loadAll(requiredTenantId());
}

export async function listVirtualModelsInternal(): Promise<VirtualModelRecord[]> {
  return loadAll(requiredTenantId());
}

export async function createVirtualModel(raw: Parameters<typeof validateVirtualModelInput>[0]): Promise<VirtualModelRecord> {
  const preview = validateVirtualModelInput(raw);
  const multipliers = preview.routeRule === "cost" ? await multipliersForTargets(preview.targets.map((item) => item.model)) : undefined;
  const input = validateVirtualModelInput(raw, multipliers);
  const tenantId = requiredTenantId();
  await assertFallback(input, tenantId);
  const db = getIamDb();
  const existing = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), eq(table.name, input.name)))
    .limit(1);
  if (existing.length > 0) throw new Error("virtual model name already exists");
  const id = ulid();
  const now = new Date();
  await db.insert(table).values({
    id,
    tenantId,
    name: input.name,
    displayName: input.displayName,
    enabled: input.enabled,
    targets: input.targets,
    routeRule: input.routeRule,
    sessionSticky: input.sessionSticky,
    sessionIdleSeconds: input.sessionIdleSeconds,
    sessionHeaders: input.sessionHeaders,
    fallbackVirtualName: input.fallbackVirtualName,
    createdAt: now,
    updatedAt: now,
  });
  const created = (await loadAll(tenantId)).find((row) => row.id === id);
  if (!created) throw new Error("create virtual model failed");
  return created;
}

export async function updateVirtualModel(
  id: string,
  raw: Parameters<typeof validateVirtualModelInput>[0],
): Promise<VirtualModelRecord> {
  const preview = validateVirtualModelInput(raw);
  const multipliers = preview.routeRule === "cost" ? await multipliersForTargets(preview.targets.map((item) => item.model)) : undefined;
  const input: VirtualModelInput = validateVirtualModelInput(raw, multipliers);
  const tenantId = requiredTenantId();
  const db = getIamDb();
  const current = (await loadAll(tenantId)).find((row) => row.id === id);
  if (!current) throw new Error("virtual model not found");
  const clash = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), eq(table.name, input.name)))
    .limit(1);
  if (clash.length > 0 && clash[0]?.id !== id) throw new Error("virtual model name already exists");
  await assertFallback(input, tenantId, id);
  await db
    .update(table)
    .set({
      name: input.name,
      displayName: input.displayName,
      enabled: input.enabled,
      targets: input.targets,
      routeRule: input.routeRule,
      sessionSticky: input.sessionSticky,
      sessionIdleSeconds: input.sessionIdleSeconds,
      sessionHeaders: input.sessionHeaders,
      fallbackVirtualName: input.fallbackVirtualName,
      updatedAt: new Date(),
    })
    .where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
  const updated = (await loadAll(tenantId)).find((row) => row.id === id);
  if (!updated) throw new Error("virtual model not found");
  return updated;
}

export async function deleteVirtualModel(id: string): Promise<void> {
  const tenantId = requiredTenantId();
  const current = (await loadAll(tenantId)).find((row) => row.id === id);
  if (!current) throw new Error("virtual model not found");
  const db = getIamDb();
  await db.delete(table).where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
}
