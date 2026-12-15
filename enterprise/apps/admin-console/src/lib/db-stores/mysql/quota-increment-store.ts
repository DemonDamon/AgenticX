/**
 * admin-console · ED-111 超限临时提额申请（MySQL）
 */
import { getAdminMysqlDb } from "./database";
import { enterpriseQuotaIncrementRequests as incTable } from "@agenticx/db-schema/mysql";
import { and, desc, eq } from "drizzle-orm";
import { ulid } from "ulid";
import {
  applyPlanRuleToScope,
  getQuotaConfig,
  persistQuotaConfig,
  type QuotaConfig,
  type QuotaRule,
} from "../../token-quota-store";
import {
  canTransitionQuotaIncrement,
  computeIncrementedRule,
  isQuotaIncrementExpired,
  quotaIncrementSourceKey,
  resolveRestoredMonthlyTokens,
  validateQuotaIncrementInput,
  type QuotaIncrementStatus,
} from "../quota-increment-logic";

export type { QuotaIncrementStatus };

export type QuotaIncrementRequestRecord = {
  id: string;
  tenantId: string;
  requesterUserId: string;
  deptId: string | null;
  scopeType: string;
  incrementTokens: number;
  reason: string | null;
  status: QuotaIncrementStatus;
  approvalRequestId: string | null;
  baseMonthlyTokens: number | null;
  effectiveMonthlyTokens: number | null;
  baseRuleJson: Record<string, unknown> | null;
  expiresAt: string;
  effectiveAt: string | null;
  reclaimedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

function tenantId(explicit?: string): string {
  const t = (explicit ?? process.env.DEFAULT_TENANT_ID)?.trim();
  if (!t) throw new Error("DEFAULT_TENANT_ID is required for quota increment requests.");
  return t;
}

function rowToRecord(row: typeof incTable.$inferSelect): QuotaIncrementRequestRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    requesterUserId: row.requesterUserId,
    deptId: row.deptId ?? null,
    scopeType: row.scopeType,
    incrementTokens: Number(row.incrementTokens) || 0,
    reason: row.reason ?? null,
    status: (row.status as QuotaIncrementStatus) ?? "pending",
    approvalRequestId: row.approvalRequestId ?? null,
    baseMonthlyTokens: row.baseMonthlyTokens != null ? Number(row.baseMonthlyTokens) : null,
    effectiveMonthlyTokens:
      row.effectiveMonthlyTokens != null ? Number(row.effectiveMonthlyTokens) : null,
    baseRuleJson: (row.baseRuleJson ?? null) as Record<string, unknown> | null,
    expiresAt: row.expiresAt.toISOString(),
    effectiveAt: row.effectiveAt ? row.effectiveAt.toISOString() : null,
    reclaimedAt: row.reclaimedAt ? row.reclaimedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function asQuotaRule(value: Record<string, unknown> | null): QuotaRule | null {
  return value ? (value as unknown as QuotaRule) : null;
}

export async function createQuotaIncrementRequest(input: {
  tenantId: string;
  requesterUserId: string;
  deptId: string | null;
  incrementTokens: number;
  reason?: string | null;
  expiresAt: Date;
  now?: Date;
}): Promise<QuotaIncrementRequestRecord> {
  const tenant = tenantId(input.tenantId);
  const now = input.now ?? new Date();
  const validationError = validateQuotaIncrementInput({
    scopeType: "user",
    incrementTokens: input.incrementTokens,
    expiresAt: input.expiresAt,
    now,
  });
  if (validationError) throw new Error(validationError);
  const createdAt = new Date();
  const row = {
    id: ulid(),
    tenantId: tenant,
    requesterUserId: input.requesterUserId,
    deptId: input.deptId,
    scopeType: "user",
    incrementTokens: Math.floor(input.incrementTokens),
    reason: input.reason?.trim() ? input.reason.trim() : null,
    status: "pending" as QuotaIncrementStatus,
    approvalRequestId: null as string | null,
    baseMonthlyTokens: null as number | null,
    effectiveMonthlyTokens: null as number | null,
    baseRuleJson: null as Record<string, unknown> | null,
    expiresAt: input.expiresAt,
    effectiveAt: null as Date | null,
    reclaimedAt: null as Date | null,
    createdAt,
    updatedAt: createdAt,
  };
  const db = getAdminMysqlDb();
  await db.insert(incTable).values(row);
  return rowToRecord(row);
}

export async function getQuotaIncrementRequest(
  id: string,
  tid?: string,
): Promise<QuotaIncrementRequestRecord | null> {
  const tenant = tenantId(tid);
  const db = getAdminMysqlDb();
  const rows = await db
    .select()
    .from(incTable)
    .where(and(eq(incTable.tenantId, tenant), eq(incTable.id, id)))
    .limit(1);
  return rows[0] ? rowToRecord(rows[0]) : null;
}

export async function listQuotaIncrementRequests(input: {
  tenantId: string;
  requesterUserId?: string;
  status?: QuotaIncrementStatus;
  limit?: number;
}): Promise<QuotaIncrementRequestRecord[]> {
  const tenant = tenantId(input.tenantId);
  const db = getAdminMysqlDb();
  const conditions = [eq(incTable.tenantId, tenant)];
  if (input.requesterUserId) conditions.push(eq(incTable.requesterUserId, input.requesterUserId));
  if (input.status) conditions.push(eq(incTable.status, input.status));
  const rows = await db
    .select()
    .from(incTable)
    .where(and(...conditions))
    .orderBy(desc(incTable.createdAt))
    .limit(input.limit ?? 100);
  return rows.map(rowToRecord);
}

export async function listActiveQuotaIncrements(
  tid?: string,
  requesterUserId?: string,
): Promise<QuotaIncrementRequestRecord[]> {
  const tenant = tenantId(tid);
  const db = getAdminMysqlDb();
  const conditions = [eq(incTable.tenantId, tenant), eq(incTable.status, "active")];
  if (requesterUserId) conditions.push(eq(incTable.requesterUserId, requesterUserId));
  const rows = await db.select().from(incTable).where(and(...conditions));
  return rows.map(rowToRecord);
}

export async function attachApprovalRequest(
  id: string,
  approvalRequestId: string,
  tid?: string,
): Promise<void> {
  const tenant = tenantId(tid);
  const db = getAdminMysqlDb();
  await db
    .update(incTable)
    .set({ approvalRequestId, updatedAt: new Date() })
    .where(and(eq(incTable.tenantId, tenant), eq(incTable.id, id)));
}

export async function markQuotaIncrementActive(
  id: string,
  input: {
    baseRule: QuotaRule;
    baseMonthlyTokens: number;
    effectiveMonthlyTokens: number;
    effectiveAt: Date;
  },
  tid?: string,
): Promise<QuotaIncrementRequestRecord> {
  const tenant = tenantId(tid);
  const current = await getQuotaIncrementRequest(id, tenant);
  if (!current) throw new Error("quota increment request not found");
  if (!canTransitionQuotaIncrement(current.status, "active")) {
    throw new Error(`cannot activate quota increment request in status ${current.status}`);
  }
  const db = getAdminMysqlDb();
  await db
    .update(incTable)
    .set({
      status: "active",
      baseMonthlyTokens: Math.floor(input.baseMonthlyTokens),
      effectiveMonthlyTokens: Math.floor(input.effectiveMonthlyTokens),
      baseRuleJson: input.baseRule as unknown as Record<string, unknown>,
      effectiveAt: input.effectiveAt,
      updatedAt: new Date(),
    })
    .where(and(eq(incTable.tenantId, tenant), eq(incTable.id, id)));
  return (await getQuotaIncrementRequest(id, tenant))!;
}

export async function markQuotaIncrementRejected(
  id: string,
  tid?: string,
): Promise<QuotaIncrementRequestRecord> {
  const tenant = tenantId(tid);
  const current = await getQuotaIncrementRequest(id, tenant);
  if (!current) throw new Error("quota increment request not found");
  if (!canTransitionQuotaIncrement(current.status, "rejected")) {
    throw new Error(`cannot reject quota increment request in status ${current.status}`);
  }
  const db = getAdminMysqlDb();
  await db
    .update(incTable)
    .set({ status: "rejected", updatedAt: new Date() })
    .where(and(eq(incTable.tenantId, tenant), eq(incTable.id, id)));
  return (await getQuotaIncrementRequest(id, tenant))!;
}

export async function updateQuotaIncrementBase(
  id: string,
  input: { baseRule: QuotaRule; baseMonthlyTokens: number; effectiveMonthlyTokens: number },
  tid?: string,
): Promise<void> {
  const tenant = tenantId(tid);
  const db = getAdminMysqlDb();
  await db
    .update(incTable)
    .set({
      baseMonthlyTokens: Math.floor(input.baseMonthlyTokens),
      effectiveMonthlyTokens: Math.floor(input.effectiveMonthlyTokens),
      baseRuleJson: input.baseRule as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .where(and(eq(incTable.tenantId, tenant), eq(incTable.id, id)));
}

/**
 * Coexistence guard (D4): re-apply every still-active, unexpired increment
 * on top of the config produced by plan (re)mapping. Called at the end of
 * rebuildQuotaMappingFromPlans and after cancelPlanAssignment removal so a
 * reassignment/rollover/pendingPlanId cycle cannot swallow the increment.
 * The tracked base snapshot is refreshed to the current mapped rule when
 * one exists, which is what expiry reclaim later restores to.
 */
export async function applyActiveQuotaIncrementsToConfig(
  config: QuotaConfig,
  tid?: string,
  now: Date = new Date(),
  requesterUserId?: string,
): Promise<QuotaConfig> {
  const tenant = tenantId(tid);
  const active = await listActiveQuotaIncrements(tenant, requesterUserId);
  let next = config;
  for (const request of active) {
    if (isQuotaIncrementExpired(request, now)) continue;
    const baseNow = next.users[request.requesterUserId] ?? null;
    const snapshotRule = asQuotaRule(request.baseRuleJson);
    const rule = computeIncrementedRule({
      baseRule: baseNow,
      snapshotRule,
      snapshotBaseMonthlyTokens: request.baseMonthlyTokens,
      incrementTokens: request.incrementTokens,
    });
    next = applyPlanRuleToScope(
      next,
      "user",
      request.requesterUserId,
      rule,
      quotaIncrementSourceKey(request.id),
    );
    if (baseNow) {
      await updateQuotaIncrementBase(
        request.id,
        {
          baseRule: baseNow,
          baseMonthlyTokens: baseNow.monthlyTokens,
          effectiveMonthlyTokens: rule.monthlyTokens,
        },
        tenant,
      );
    }
  }
  return next;
}

async function expireQuotaIncrement(
  id: string,
  reclaimedAt: Date,
  tenant: string,
): Promise<void> {
  const db = getAdminMysqlDb();
  await db
    .update(incTable)
    .set({ status: "expired", reclaimedAt, updatedAt: new Date() })
    .where(and(eq(incTable.tenantId, tenant), eq(incTable.id, id)));
}

/**
 * Schedule reclaim (D4): every active increment past its term end returns
 * the user rule to the tracked plan base and is marked expired. No-op
 * (no config write) when nothing is due.
 */
export async function reclaimExpiredQuotaIncrements(
  tid?: string,
  now: Date = new Date(),
): Promise<{ expiredIds: string[] }> {
  const tenant = tenantId(tid);
  const active = await listActiveQuotaIncrements(tenant);
  const due = active.filter((request) => isQuotaIncrementExpired(request, now));
  if (due.length === 0) return { expiredIds: [] };
  let config = await getQuotaConfig();
  for (const request of due) {
    const current = config.users[request.requesterUserId] ?? null;
    const restoredMonthly = resolveRestoredMonthlyTokens(
      request,
      current?.monthlyTokens ?? null,
    );
    const restoredRule: QuotaRule = current
      ? { ...current, monthlyTokens: restoredMonthly, poolScope: "" }
      : {
          ...(asQuotaRule(request.baseRuleJson) ?? { monthlyTokens: restoredMonthly, action: "block" as const }),
          monthlyTokens: restoredMonthly,
          poolScope: "",
        };
    config = applyPlanRuleToScope(
      config,
      "user",
      request.requesterUserId,
      restoredRule,
      quotaIncrementSourceKey(request.id),
    );
    await expireQuotaIncrement(request.id, now, tenant);
  }
  await persistQuotaConfig(config);
  return { expiredIds: due.map((request) => request.id) };
}
