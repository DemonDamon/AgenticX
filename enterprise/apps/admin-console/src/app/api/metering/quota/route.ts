import { AgentNotFoundError, getAgent } from "@agenticx/iam-core";
import { NextResponse } from "next/server";
import { requireAdminScope } from "../../../../lib/admin-auth";
import { QUOTA_PATCH_KEYS, QuotaConflictError, mergeQuotaPatch } from "../../../../lib/quota-config-patch";
import { getQuotaConfig, setQuotaConfig } from "../../../../lib/token-quota-store";

const FEATURE_USAGE_FIELDS = new Set([
  "searchCallsPerDay",
  "searchCallsPerWeek",
  "searchCallsPerMonth",
  "deepResearchRunsPerDay",
  "deepResearchRunsPerWeek",
  "deepResearchRunsPerMonth",
]);

function invalidRule(value: unknown, path: string): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return `${path} must be an object`;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!FEATURE_USAGE_FIELDS.has(key)) return `${path}.${key} is not a feature usage field`;
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
      return `${path}.${key} must be a non-negative integer`;
    }
  }
  return null;
}

function invalidRuleMap(value: unknown, path: string): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return `${path} must be an object`;
  for (const [id, rule] of Object.entries(value as Record<string, unknown>)) {
    const problem = invalidRule(rule, `${path}.${id}`);
    if (problem) return problem;
  }
  return null;
}

/** Reject a featureUsage document that is not the ceiling contract. 0 means unlimited. */
function invalidFeatureUsage(value: unknown): string | null {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return "featureUsage must be an object";
  const record = value as Record<string, unknown>;
  const allowed = new Set(["defaults", "company", "departments", "groups", "users"]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return `featureUsage.${key} is not a feature usage field`;
  }
  if (record.defaults !== undefined) {
    if (!record.defaults || typeof record.defaults !== "object" || Array.isArray(record.defaults)) {
      return "featureUsage.defaults must be an object";
    }
    const defaults = record.defaults as Record<string, unknown>;
    for (const key of Object.keys(defaults)) {
      if (key !== "role") return `featureUsage.defaults.${key} is not a feature usage field`;
    }
    if (defaults.role !== undefined) {
      const problem = invalidRuleMap(defaults.role, "featureUsage.defaults.role");
      if (problem) return problem;
    }
  }
  if (record.company !== undefined) {
    const problem = invalidRule(record.company, "featureUsage.company");
    if (problem) return problem;
  }
  for (const scope of ["departments", "groups", "users"] as const) {
    if (record[scope] !== undefined) {
      const problem = invalidRuleMap(record[scope], `featureUsage.${scope}`);
      if (problem) return problem;
    }
  }
  return null;
}

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const AGENT_LIMIT_FIELDS = new Set([
  "monthlyTokens",
  "dailyTokens",
  "weeklyTokens",
  "tpm",
  "rpm",
  "maxConcurrency",
  "requestsPerDay",
  "requestsPerWeek",
  "requestsPerMonth",
  "poolScope",
  "action",
]);
const AGENT_LIMIT_TOKEN_FIELDS = new Set(["monthlyTokens", "dailyTokens", "weeklyTokens"]);

function invalidAgentLimits(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "agentLimits must be an object";
  for (const [agentId, rule] of Object.entries(value as Record<string, unknown>)) {
    if (!ULID_RE.test(agentId)) return `agentLimits.${agentId} is not a valid agent id`;
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) return `agentLimits.${agentId} must be an object`;
    for (const [field, raw] of Object.entries(rule as Record<string, unknown>)) {
      if (!AGENT_LIMIT_FIELDS.has(field)) return `agentLimits.${agentId}.${field} is not a supported field`;
      if (field === "action") {
        if (raw !== "block" && raw !== "warn" && raw !== "fallback") return `agentLimits.${agentId}.action is invalid`;
      } else if (field === "poolScope") {
        if (raw !== "" && raw !== "dept" && raw !== "tenant") return `agentLimits.${agentId}.poolScope is invalid`;
      } else {
        const max = AGENT_LIMIT_TOKEN_FIELDS.has(field) ? 1_000_000_000_000 : 2_147_483_647;
        if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > max) {
          return `agentLimits.${agentId}.${field} must be a non-negative integer`;
        }
      }
    }
  }
  return null;
}

async function unknownAgentLimitTenant(value: Record<string, unknown>): Promise<string | null> {
  const tenantId = process.env.DEFAULT_TENANT_ID?.trim() ?? "";
  for (const agentId of Object.keys(value)) {
    try {
      await getAgent(tenantId, agentId);
    } catch (error) {
      if (error instanceof AgentNotFoundError) return `agentLimits.${agentId}: agent not found in tenant`;
      throw error;
    }
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isQuotaConflict(error: unknown): boolean {
  return error instanceof QuotaConflictError || (error instanceof Error && error.name === "QuotaConflictError");
}

export async function GET() {
  const guard = await requireAdminScope(["metering:read"]);
  if (!guard.ok) return guard.response;
  return NextResponse.json({
    code: "00000",
    message: "ok",
    data: { quota: await getQuotaConfig() },
  });
}

export async function PUT(request: Request) {
  const guard = await requireAdminScope(["metering:manage"]);
  if (!guard.ok) return guard.response;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: "40001", message: "invalid json" }, { status: 400 });
  }
  if (!isRecord(body)) {
    return NextResponse.json({ code: "40001", message: "invalid quota payload" }, { status: 400 });
  }
  if ("featureUsage" in body) {
    const problem = invalidFeatureUsage(body.featureUsage);
    if (problem) {
      return NextResponse.json({ code: "40001", message: problem }, { status: 400 });
    }
  }
  if ("consumerV1" in body) {
    return NextResponse.json({ code: "40001", message: "consumerV1 is a read-only snapshot field" }, { status: 400 });
  }
  if ("agentLimits" in body) {
    const problem = invalidAgentLimits(body.agentLimits);
    if (problem) {
      return NextResponse.json({ code: "40001", message: problem }, { status: 400 });
    }
    const unknown = await unknownAgentLimitTenant(body.agentLimits as Record<string, unknown>);
    if (unknown) {
      return NextResponse.json({ code: "40001", message: unknown }, { status: 400 });
    }
  }

  let expectedUpdatedAt: string | undefined;
  if (Object.prototype.hasOwnProperty.call(body, "expectedUpdatedAt")) {
    const raw = body.expectedUpdatedAt;
    if (typeof raw !== "string" || Number.isNaN(new Date(raw).getTime())) {
      return NextResponse.json({ code: "40001", message: "invalid quota version" }, { status: 400 });
    }
    expectedUpdatedAt = raw;
  }

  const hasPatch = QUOTA_PATCH_KEYS.some((key) => Object.prototype.hasOwnProperty.call(body, key));
  try {
    const quota = hasPatch
      ? await setQuotaConfig(
          mergeQuotaPatch((await getQuotaConfig()) as unknown as Record<string, unknown>, body),
          expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : undefined,
        )
      : await setQuotaConfig(body);
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { quota },
    });
  } catch (error) {
    if (isQuotaConflict(error)) {
      return NextResponse.json(
        { code: "40900", message: "次数上限刚被其他管理员修改，请刷新后重试" },
        { status: 409 },
      );
    }
    throw error;
  }
}
