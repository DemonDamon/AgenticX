import { AgentNotFoundError, getAgent } from "@agenticx/iam-core";
import { NextResponse } from "next/server";
import {
  BUDGET_PATCH_KEYS,
  BudgetConflictError,
  getBudgetConfig,
  listBudgetAlerts,
  mergeBudgetPatch,
  setBudgetConfig,
  type BudgetConfigPatch,
} from "../../../../lib/budget-store";
import { requireAdminScope } from "../../../../lib/admin-auth";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const AGENT_BUDGET_FIELDS = new Set(["unit", "period", "limit", "warnThresholdPct", "action", "fallbackModel"]);

function invalidAgentBudgets(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "agents must be an object";
  for (const [agentId, rule] of Object.entries(value as Record<string, unknown>)) {
    if (!ULID_RE.test(agentId)) return `agents.${agentId} is not a valid agent id`;
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) return `agents.${agentId} must be an object`;
    const record = rule as Record<string, unknown>;
    for (const field of Object.keys(record)) {
      if (!AGENT_BUDGET_FIELDS.has(field)) return `agents.${agentId}.${field} is not a supported field`;
    }
    if (record.unit !== "cost_usd" && record.unit !== "tokens") return `agents.${agentId}.unit is invalid`;
    if (record.period !== "day" && record.period !== "week" && record.period !== "month") return `agents.${agentId}.period is invalid`;
    if (typeof record.limit !== "number" || !Number.isFinite(record.limit) || record.limit < 0) {
      return `agents.${agentId}.limit must be a non-negative number`;
    }
    if (
      record.warnThresholdPct !== undefined &&
      (typeof record.warnThresholdPct !== "number" || !Number.isFinite(record.warnThresholdPct) || record.warnThresholdPct < 0 || record.warnThresholdPct > 100)
    ) {
      return `agents.${agentId}.warnThresholdPct must be between 0 and 100`;
    }
    if (record.action !== "block" && record.action !== "warn" && record.action !== "fallback") {
      return `agents.${agentId}.action is invalid`;
    }
    if (record.fallbackModel !== undefined && typeof record.fallbackModel !== "string") {
      return `agents.${agentId}.fallbackModel must be a string`;
    }
  }
  return null;
}

async function unknownAgentBudgetTenant(value: Record<string, unknown>): Promise<string | null> {
  const tenantId = process.env.DEFAULT_TENANT_ID?.trim() ?? "";
  for (const agentId of Object.keys(value)) {
    try {
      await getAgent(tenantId, agentId);
    } catch (error) {
      if (error instanceof AgentNotFoundError) return `agents.${agentId}: agent not found in tenant`;
      throw error;
    }
  }
  return null;
}

function isBudgetConflict(error: unknown): boolean {
  return error instanceof BudgetConflictError || (error instanceof Error && error.name === "BudgetConflictError");
}

export async function GET(request: Request) {
  const guard = await requireAdminScope(["metering:read"]);
  if (!guard.ok) return guard.response;
  const url = new URL(request.url);
  const view = url.searchParams.get("view");
  if (view === "alerts") {
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { alerts: await listBudgetAlerts(Number(url.searchParams.get("limit") ?? 50)) },
    });
  }
  const budget = await getBudgetConfig();
  return NextResponse.json({
    code: "00000",
    message: "ok",
    data: { budget, tenantId: process.env.DEFAULT_TENANT_ID?.trim() ?? "" },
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
    return NextResponse.json({ code: "40001", message: "invalid budget payload" }, { status: 400 });
  }

  let expectedUpdatedAt: string | undefined;
  if (Object.prototype.hasOwnProperty.call(body, "expectedUpdatedAt")) {
    const raw = body.expectedUpdatedAt;
    if (typeof raw !== "string" || Number.isNaN(new Date(raw).getTime())) {
      return NextResponse.json({ code: "40001", message: "invalid budget version" }, { status: 400 });
    }
    expectedUpdatedAt = raw;
  }

  const patch: BudgetConfigPatch = {};
  for (const key of BUDGET_PATCH_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      (patch as Record<string, unknown>)[key] = body[key];
    }
  }
  if (!BUDGET_PATCH_KEYS.some((key) => Object.prototype.hasOwnProperty.call(patch, key))) {
    return NextResponse.json({ code: "40001", message: "no budget fields to update" }, { status: 400 });
  }
  if ("agents" in body) {
    const problem = invalidAgentBudgets(body.agents);
    if (problem) {
      return NextResponse.json({ code: "40001", message: problem }, { status: 400 });
    }
    const unknown = await unknownAgentBudgetTenant(body.agents as Record<string, unknown>);
    if (unknown) {
      return NextResponse.json({ code: "40001", message: unknown }, { status: 400 });
    }
  }

  try {
    const current = await getBudgetConfig();
    const budget = await setBudgetConfig(mergeBudgetPatch(current, patch), expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : undefined);
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { budget },
    });
  } catch (error) {
    if (isBudgetConflict(error)) {
      return NextResponse.json(
        { code: "40900", message: "预算刚被其他管理员修改，请刷新后重试" },
        { status: 409 },
      );
    }
    throw error;
  }
}
