import { NextResponse } from "next/server";
import {
  AgentValidationError,
  createAgent,
  listAgentEndpoints,
  listAgentsWithMa,
  searchAgentsForAdmin,
} from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../lib/admin-auth";
import { emitMaResourceEvent } from "../../../../lib/ma/webhook-events";
import { agentErrorResponse, prepareCreateInput, requiredTenantId } from "./shared";

export async function GET(request?: Request) {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  try {
    const tenantId = requiredTenantId();
    const query = request ? new URL(request.url).searchParams.get("q")?.trim() ?? "" : "";
    const agents = query ? await searchAgentsForAdmin(tenantId, query) : await listAgentsWithMa(tenantId);
    const endpoints = await listAgentEndpoints(tenantId).catch(() => []);
    const endpointByAgent = new Map(endpoints.map((item) => [item.agentId, item]));
    const enriched = agents.map((agent) => {
      const endpoint = endpointByAgent.get(agent.id);
      return {
        ...agent,
        cardUrl: endpoint?.cardUrl ?? null,
        protocolVersion: endpoint?.protocolVersion ?? null,
        signatureStatus: endpoint?.signatureStatus ?? null,
        pendingCardDigest: endpoint?.pendingCardDigest ?? null,
      };
    });
    return NextResponse.json({ code: "00000", message: "ok", data: { agents: enriched } });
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
