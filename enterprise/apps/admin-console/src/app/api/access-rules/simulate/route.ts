import { getAdminUser, resolveAssignmentKeysForUser } from "@agenticx/iam-core";
import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../lib/admin-auth";
import { evaluateAccess } from "../../../../lib/access-rules-eval";
import { listAccessRules } from "../../../../lib/access-rules-store";

export async function POST(req: Request) {
  const guard = await requireAdminScope(["policy:read"]);
  if (!guard.ok) return guard.response;
  const body = (await req.json().catch(() => ({}))) as {
    userId?: string;
    agentChain?: unknown;
    resourceType?: string;
    resourceValue?: string;
  };
  const userId = String(body.userId ?? "").trim();
  const resourceType = String(body.resourceType ?? "").trim();
  const resourceValue = String(body.resourceValue ?? "").trim();
  if (!userId || !resourceType || !resourceValue) {
    return NextResponse.json({ code: "40000", message: "用户与资源为必填项" }, { status: 400 });
  }
  const user = await getAdminUser(guard.session.tenantId, userId);
  if (!user) {
    return NextResponse.json({ code: "40400", message: "用户不存在" }, { status: 404 });
  }
  const assignmentKeys = await resolveAssignmentKeysForUser(guard.session.tenantId, user.id, user.email, user.deptId);
  const published = (await listAccessRules(guard.session.tenantId)).filter((rule) => rule.status === "published");
  const agentChain = Array.isArray(body.agentChain)
    ? body.agentChain.filter((item): item is string => typeof item === "string")
    : [];
  const decision = evaluateAccess({
    tenantId: guard.session.tenantId,
    assignmentKeys,
    agentChain,
    resourceType,
    resourceValue,
    rules: published.map((rule) => ({
      id: rule.id,
      tenantId: rule.tenantId,
      subjectKind: rule.subjectKind,
      subjectValue: rule.subjectValue,
      agentChain: rule.agentChain,
      resourceType: rule.resourceType,
      resourceValue: rule.resourceValue,
      effect: rule.effect,
      priority: rule.priority,
    })),
  });
  return NextResponse.json({
    code: "00000",
    message: "ok",
    data: {
      allowed: decision.allowed,
      reason: decision.reason,
      hitRuleId: decision.hitRuleId,
      hitEffect: decision.hitEffect,
      modeNote: "simulation uses published rules only",
    },
  });
}
