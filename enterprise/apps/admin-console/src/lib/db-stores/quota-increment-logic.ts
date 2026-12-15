/**
 * ED-111 · 超限临时提额纯逻辑（无 IO，双库共用）。
 *
 * 口径（第三批 A 裁决）：
 * - D1 仅 user 作用域（本人自助），tenant/dept 不在本期；
 * - D3 临时增量 = 当前生效月度 tokens + X，经既有 plan mapping 的
 *   user 路径（applyPlanRuleToScope）写入，到期回收；
 * - D4 提额优先于换绑计划：plan 重映射/rollover 后以
 *   max(当前基线, 审批时基线快照) + X 重新生效，不被吞没；
 * - D5 仅月度 tokens 计量，不改 cost / 速率窗口等其它字段。
 */
import type { QuotaConfig, QuotaRule } from "./postgresql/token-quota-store";

export type QuotaIncrementStatus = "pending" | "active" | "rejected" | "expired";

export type QuotaIncrementSnapshot = {
  id: string;
  tenantId: string;
  requesterUserId: string;
  deptId: string | null;
  scopeType: string;
  incrementTokens: number;
  status: QuotaIncrementStatus;
  /** 跟踪中的基线月度 tokens（审批快照，生效期间随重映射刷新）。 */
  baseMonthlyTokens: number | null;
  expiresAt: string | Date;
};

const TRANSITIONS: Record<QuotaIncrementStatus, QuotaIncrementStatus[]> = {
  pending: ["active", "rejected"],
  active: ["expired"],
  rejected: [],
  expired: [],
};

export function canTransitionQuotaIncrement(
  from: QuotaIncrementStatus,
  to: QuotaIncrementStatus,
): boolean {
  return (TRANSITIONS[from] ?? []).includes(to);
}

function toTime(value: string | Date): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/** 仅 active 提额参与到期判定；expiresAt <= now 即到期。 */
export function isQuotaIncrementExpired(
  request: Pick<QuotaIncrementSnapshot, "status" | "expiresAt">,
  now: Date,
): boolean {
  if (request.status !== "active") return false;
  const expiresAt = toTime(request.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt <= now.getTime();
}

export function validateQuotaIncrementInput(input: {
  scopeType: string;
  incrementTokens: number;
  expiresAt: Date;
  now: Date;
}): string | null {
  if (input.scopeType !== "user") {
    return "quota increment requests are user-scope only";
  }
  if (!Number.isFinite(input.incrementTokens) || !Number.isInteger(input.incrementTokens) || input.incrementTokens <= 0) {
    return "incrementTokens must be a positive integer";
  }
  const expiresAt = input.expiresAt.getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= input.now.getTime()) {
    return "expiresAt must be in the future";
  }
  return null;
}

/**
 * 生效月度 tokens = max(当前基线, 快照基线) + X（D4 不被吞没语义）。
 * 任一基线缺失时按 0 计；两者皆缺失时结果即 X 本身。
 */
export function computeIncrementedMonthlyTokens(input: {
  baseNowMonthlyTokens: number | null;
  snapshotBaseMonthlyTokens: number | null;
  incrementTokens: number;
}): number {
  const baseNow = input.baseNowMonthlyTokens ?? 0;
  const snapshot = input.snapshotBaseMonthlyTokens ?? 0;
  return Math.max(baseNow, snapshot) + input.incrementTokens;
}

/**
 * 由基线规则派生提额后规则：仅 monthlyTokens 变化（D5），
 * rpm/tpm/maxConcurrency/action 等原样保留；user 规则为个人口径，
 * poolScope 强制清空（不把部门池规则误写为池共享）。
 * baseRule 缺失时以 snapshotRuleJson 为基底，再缺失时仅月度增量生效。
 */
export function computeIncrementedRule(input: {
  baseRule: QuotaRule | null;
  snapshotRule?: QuotaRule | null;
  snapshotBaseMonthlyTokens: number | null;
  incrementTokens: number;
}): QuotaRule {
  const base = input.baseRule ?? input.snapshotRule ?? null;
  const monthlyTokens = computeIncrementedMonthlyTokens({
    baseNowMonthlyTokens: input.baseRule?.monthlyTokens ?? null,
    snapshotBaseMonthlyTokens: input.snapshotBaseMonthlyTokens,
    incrementTokens: input.incrementTokens,
  });
  return {
    monthlyTokens,
    dailyTokens: base?.dailyTokens ?? 0,
    weeklyTokens: base?.weeklyTokens ?? 0,
    tpm: base?.tpm ?? 0,
    rpm: base?.rpm ?? 0,
    maxConcurrency: base?.maxConcurrency ?? 0,
    requestsPerDay: base?.requestsPerDay ?? 0,
    requestsPerWeek: base?.requestsPerWeek ?? 0,
    requestsPerMonth: base?.requestsPerMonth ?? 0,
    poolScope: "",
    action: base?.action ?? "block",
  };
}

/**
 * 镜像网关 selectRule/selectRuleExtended 的可达顺序解析当前基线：
 * users[userId] > departments[deptId] > defaults.role.staff。
 * （apiTokens/agent/model 上下文管理端不可见，不参与提额基线。）
 */
export function resolveBaseRuleForIncrement(
  config: QuotaConfig,
  userId: string,
  deptId: string | null,
): QuotaRule | null {
  const userRule = config.users?.[userId];
  if (userRule) return userRule;
  if (deptId) {
    const deptRule = config.departments?.[deptId];
    if (deptRule) return deptRule;
  }
  return config.defaults?.role?.["staff"] ?? null;
}

/** 回收后恢复的月度 tokens：优先跟踪基线，缺失时由当前值反推。 */
export function resolveRestoredMonthlyTokens(
  request: Pick<QuotaIncrementSnapshot, "baseMonthlyTokens" | "incrementTokens">,
  currentMonthlyTokens: number | null,
): number {
  if (request.baseMonthlyTokens != null) return request.baseMonthlyTokens;
  const current = currentMonthlyTokens ?? 0;
  return Math.max(current - request.incrementTokens, 0);
}

/** 提额规则在 plan 来源表中的伪 planId（仅台账追踪，网关忽略）。 */
export function quotaIncrementSourceKey(requestId: string): string {
  return `quota-inc:${requestId}`;
}
