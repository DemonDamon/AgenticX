/**
 * ED-111 · 超限临时提额服务编排（自助申请 -> ECP 审批 -> plan mapping 生效 -> 到期回收）。
 *
 * - D1 仅本人 user 作用域：requester 恒取会话用户，scopeType=user。
 * - D2 审批复用 ECP approval（resource_type/action=quota_increment，
 *   dept_admin_only 预设），审批人须为申请人直属部门管理员且非本人。
 * - D3 批准后临时增量经 applyPlanRuleToScope(user) 写入（ED-110 已证路径），
 *   仅改月度 tokens（D5），到期由 reclaimExpiredQuotaIncrements 回收。
 */
import { QUOTA_INCREMENT_PRESET_SLUG } from "@agenticx/config";
import { getAdminUser } from "@agenticx/iam-core";
import {
  approveApprovalRequest,
  createApprovalRequest,
  rejectApprovalRequest,
  ApprovalWorkflowError,
} from "./ecp-approval-store";
import {
  applyPlanRuleToScope,
  getQuotaConfig,
  persistQuotaConfig,
} from "./token-quota-store";
import {
  attachApprovalRequest,
  createQuotaIncrementRequest,
  getQuotaIncrementRequest,
  markQuotaIncrementActive,
  markQuotaIncrementRejected,
  type QuotaIncrementRequestRecord,
} from "./quota-increment-store";
import {
  computeIncrementedRule,
  quotaIncrementSourceKey,
  resolveBaseRuleForIncrement,
  validateQuotaIncrementInput,
} from "./db-stores/quota-increment-logic";

export class QuotaIncrementError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "QuotaIncrementError";
    this.status = status;
  }
}

function isDeptAdminQualified(actorScopes: string[], actorRoleCodes: string[]): boolean {
  return (
    actorRoleCodes.includes("dept_admin") ||
    actorScopes.includes("*") ||
    actorScopes.includes("audit:read:dept") ||
    actorScopes.includes("metering:manage")
  );
}

export async function submitQuotaIncrementRequest(input: {
  tenantId: string;
  requesterUserId: string;
  incrementTokens: number;
  expiresAt: Date;
  reason?: string | null;
}): Promise<{ quotaRequest: QuotaIncrementRequestRecord; approvalRequestId: string }> {
  const requester = await getAdminUser(input.tenantId, input.requesterUserId);
  if (!requester || requester.status !== "active") {
    throw new QuotaIncrementError(403, "requester is not an active user");
  }
  if (!requester.deptId) {
    throw new QuotaIncrementError(
      400,
      "requester has no department; quota increment requires a direct department admin",
    );
  }
  const validationError = validateQuotaIncrementInput({
    scopeType: "user",
    incrementTokens: input.incrementTokens,
    expiresAt: input.expiresAt,
    now: new Date(),
  });
  if (validationError) throw new QuotaIncrementError(400, validationError);

  const quotaRequest = await createQuotaIncrementRequest({
    tenantId: input.tenantId,
    requesterUserId: requester.id,
    deptId: requester.deptId,
    incrementTokens: input.incrementTokens,
    reason: input.reason ?? null,
    expiresAt: input.expiresAt,
  });

  const approval = await createApprovalRequest({
    tenantId: input.tenantId,
    action: "quota_increment",
    resourceType: "quota_increment",
    resourceId: quotaRequest.id,
    presetSlug: QUOTA_INCREMENT_PRESET_SLUG,
    requesterUserId: requester.id,
    requesterEmail: requester.email,
    contextJson: {
      deptId: requester.deptId,
      quotaIncrementRequestId: quotaRequest.id,
      incrementTokens: quotaRequest.incrementTokens,
      expiresAt: quotaRequest.expiresAt,
    },
  });
  await attachApprovalRequest(quotaRequest.id, approval.id, input.tenantId);
  const attached = await getQuotaIncrementRequest(quotaRequest.id, input.tenantId);
  return { quotaRequest: attached ?? quotaRequest, approvalRequestId: approval.id };
}

async function loadActorAndRequest(input: {
  tenantId: string;
  quotaRequestId: string;
  actorUserId: string;
}) {
  const quotaRequest = await getQuotaIncrementRequest(input.quotaRequestId, input.tenantId);
  if (!quotaRequest) throw new QuotaIncrementError(404, "quota increment request not found");
  if (quotaRequest.status !== "pending") {
    throw new QuotaIncrementError(409, `quota increment request is not pending (${quotaRequest.status})`);
  }
  if (!quotaRequest.approvalRequestId) {
    throw new QuotaIncrementError(409, "quota increment request has no approval request");
  }
  const actor = await getAdminUser(input.tenantId, input.actorUserId);
  if (!actor || actor.status !== "active") {
    throw new QuotaIncrementError(403, "actor is not an active user");
  }
  if (actor.id === quotaRequest.requesterUserId) {
    throw new QuotaIncrementError(403, "requester cannot approve their own quota increment");
  }
  if (!quotaRequest.deptId || actor.deptId !== quotaRequest.deptId) {
    throw new QuotaIncrementError(403, "approver must belong to the requester's direct department");
  }
  if (!isDeptAdminQualified(actor.scopes, actor.roleCodes)) {
    throw new QuotaIncrementError(403, "approver must be a direct department admin");
  }
  return { quotaRequest, actor };
}

export async function approveQuotaIncrementRequest(input: {
  tenantId: string;
  quotaRequestId: string;
  actorUserId: string;
  note?: string;
}): Promise<QuotaIncrementRequestRecord> {
  const { quotaRequest, actor } = await loadActorAndRequest(input);
  let approval;
  try {
    approval = await approveApprovalRequest({
      requestId: quotaRequest.approvalRequestId!,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorTenantId: input.tenantId,
      actorScopes: actor.scopes,
      actorDeptId: actor.deptId,
      note: input.note,
    });
  } catch (err) {
    if (err instanceof ApprovalWorkflowError) throw new QuotaIncrementError(403, err.message);
    throw err;
  }
  if (approval.status !== "approved") {
    throw new QuotaIncrementError(409, `approval did not complete (status ${approval.status})`);
  }

  // D3 effect: current monthly tokens + X through the existing user
  // plan-mapping path (ED-110 proven). Tokens-only (D5): other fields
  // come from the resolved base rule unchanged.
  const config = await getQuotaConfig();
  const baseRule = resolveBaseRuleForIncrement(config, quotaRequest.requesterUserId, quotaRequest.deptId);
  const rule = computeIncrementedRule({
    baseRule,
    snapshotBaseMonthlyTokens: baseRule?.monthlyTokens ?? null,
    incrementTokens: quotaRequest.incrementTokens,
  });
  const next = applyPlanRuleToScope(
    config,
    "user",
    quotaRequest.requesterUserId,
    rule,
    quotaIncrementSourceKey(quotaRequest.id),
  );
  await persistQuotaConfig(next);

  return markQuotaIncrementActive(
    quotaRequest.id,
    {
      baseRule: baseRule ?? { monthlyTokens: 0, action: "block" },
      baseMonthlyTokens: baseRule?.monthlyTokens ?? 0,
      effectiveMonthlyTokens: rule.monthlyTokens,
      effectiveAt: new Date(),
    },
    input.tenantId,
  );
}

export async function rejectQuotaIncrementRequest(input: {
  tenantId: string;
  quotaRequestId: string;
  actorUserId: string;
  reason: string;
}): Promise<QuotaIncrementRequestRecord> {
  const reason = input.reason?.trim();
  if (!reason) throw new QuotaIncrementError(400, "rejection reason is required");
  const { quotaRequest, actor } = await loadActorAndRequest(input);
  try {
    await rejectApprovalRequest({
      requestId: quotaRequest.approvalRequestId!,
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorTenantId: input.tenantId,
      actorScopes: actor.scopes,
      actorDeptId: actor.deptId,
      reason,
    });
  } catch (err) {
    if (err instanceof ApprovalWorkflowError) throw new QuotaIncrementError(403, err.message);
    throw err;
  }
  // Rejected: quota config is untouched; only the request ledger changes.
  return markQuotaIncrementRejected(quotaRequest.id, input.tenantId);
}
