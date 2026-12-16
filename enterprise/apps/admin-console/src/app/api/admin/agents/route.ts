import { NextResponse } from "next/server";
import { AgentValidationError, createAgent, listAgentsWithMa } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../lib/admin-auth";
import { emitMaResourceEvent } from "../../../../lib/ma/webhook-events";
import { agentErrorResponse, prepareCreateInput, requiredTenantId } from "./shared";

export async function GET() {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  try {
    const agents = await listAgentsWithMa(requiredTenantId());
    return NextResponse.json({ code: "00000", message: "ok", data: { agents } });
  } catch (error) {
    return agentErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const input = await prepareCreateInput(request);
    // ED-115 seams: 发布前置状态只能经已门禁的 PATCH 进入，直建已发布拒绝。
    if (input.lifecycle === "published") {
      throw new AgentValidationError("智能体须先以草稿创建，再经发布审批转为已发布");
    }
    const agent = await createAgent(requiredTenantId(), input);
    emitMaResourceEvent({ tenantId: requiredTenantId(), type: "agent.created", resourceId: agent.id, extra: { agent_id: agent.id } });
    return NextResponse.json({ code: "00000", message: "ok", data: { agent } });
  } catch (error) {
    return agentErrorResponse(error);
  }
}
