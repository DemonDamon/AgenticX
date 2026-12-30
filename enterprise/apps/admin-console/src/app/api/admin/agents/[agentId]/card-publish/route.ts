import { NextResponse } from "next/server";
import { publishExternalAgentCard } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../../../lib/admin-auth";
import { agentErrorResponse, requiredTenantId } from "../../shared";

export async function POST(_request: Request, context: { params: Promise<{ agentId: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const { agentId } = await context.params;
    const endpoint = await publishExternalAgentCard(requiredTenantId(), agentId);
    return NextResponse.json({ code: "00000", message: "ok", data: { endpoint } });
  } catch (error) {
    return agentErrorResponse(error);
  }
}
