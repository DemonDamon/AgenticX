import { NextResponse } from "next/server";
import { AgentValidationError, importExternalAgent, parseAgentCard } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../../lib/admin-auth";
import { fetchAgentCard } from "../../../../../lib/agent-card-fetch";
import { agentErrorResponse, requiredTenantId } from "../shared";

export async function POST(request: Request) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") throw new AgentValidationError("请求体不是合法 JSON");
    const source = body.source === "url" || body.source === "json" ? body.source : "";
    if (!source) throw new AgentValidationError("请提供名片地址或名片内容");
    let card: unknown;
    let cardUrl: string | null = null;
    if (source === "url") {
      cardUrl = typeof body.cardUrl === "string" ? body.cardUrl.trim() : "";
      if (!cardUrl) throw new AgentValidationError("请提供名片地址或名片内容");
      try {
        card = await fetchAgentCard(cardUrl);
      } catch (error) {
        const message = error instanceof Error ? error.message : "名片地址不可访问";
        throw new AgentValidationError(message);
      }
    } else {
      card = body.card;
    }
    const parsed = parseAgentCard(card);
    const slug = typeof body.slug === "string" && body.slug.trim() ? body.slug.trim() : parsed.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 63);
    const assignmentKeys = Array.isArray(body.assignmentKeys) ? body.assignmentKeys.map(String) : ["all"];
    const agent = await importExternalAgent(requiredTenantId(), {
      slug: slug.length >= 2 ? slug : "external-agent",
      displayName: parsed.name,
      description: parsed.description,
      assignmentKeys,
      cardUrl,
      card,
    });
    return NextResponse.json({ code: "00000", message: "ok", data: { agent } });
  } catch (error) {
    return agentErrorResponse(error);
  }
}
