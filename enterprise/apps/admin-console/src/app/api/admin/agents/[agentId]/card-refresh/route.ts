import { NextResponse } from "next/server";
import { AgentValidationError, parseAgentCard, stageExternalAgentCardUpdate } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../../../lib/admin-auth";
import { fetchAgentCard } from "../../../../../../lib/agent-card-fetch";
import { agentErrorResponse, requiredTenantId } from "../../shared";

export async function POST(request: Request, context: { params: Promise<{ agentId: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const { agentId } = await context.params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    let card: unknown = body.card;
    let cardUrl: string | null = typeof body.cardUrl === "string" ? body.cardUrl.trim() : null;
    if (cardUrl) {
      try {
        card = await fetchAgentCard(cardUrl);
      } catch (error) {
        const message = error instanceof Error ? error.message : "名片地址不可访问";
        throw new AgentValidationError(message);
      }
    }
    parseAgentCard(card);
    const diff = await stageExternalAgentCardUpdate(requiredTenantId(), agentId, cardUrl, card);
    return NextResponse.json({ code: "00000", message: "ok", data: { diff } });
  } catch (error) {
    return agentErrorResponse(error);
  }
}
