import type { AuditEvent } from "@agenticx/core-api";
import { evaluateAccess, type AccessEvalRule } from "./access-rules-eval";

export type ReplayAccessResult = {
  newlyDenied: number;
  newlyAllowed: number;
  unknown: number;
  userIds: string[];
  agentIds: string[];
  tools: string[];
  models: string[];
};

export type ReplayRoutingResult = {
  estimate: true;
  distribution: Record<string, number>;
  costUsd: Record<string, number>;
  unknown: number;
};

export type DraftVirtualModel = {
  name: string;
  targets: Array<{ model: string; weight: number }>;
};

function userOf(event: AuditEvent): string {
  return (event.business_user_id || event.user_id || "").trim();
}

function resourceOf(event: AuditEvent): { type: string; value: string } | null {
  if (event.mcp_tool_name) {
    const server = (event.mcp_server || "").trim();
    if (!server) return null;
    return { type: "tool", value: `${server}/${event.mcp_tool_name}` };
  }
  if (event.model) return { type: "model", value: event.model };
  return null;
}

function chainOf(event: AuditEvent): string[] {
  const agent = (event.execution_agent_id || event.agent_id || "").trim();
  return agent ? [agent] : [];
}

export function replayAccessRules(
  events: AuditEvent[],
  published: AccessEvalRule[],
  draft: AccessEvalRule[],
  tenantId: string,
): ReplayAccessResult {
  const sorted = [...events].sort((a, b) => a.id.localeCompare(b.id));
  const userIds = new Set<string>();
  const agentIds = new Set<string>();
  const tools = new Set<string>();
  const models = new Set<string>();
  let newlyDenied = 0;
  let newlyAllowed = 0;
  let unknown = 0;
  for (const event of sorted) {
    const user = userOf(event);
    const resource = resourceOf(event);
    if (!user || !resource) {
      unknown += 1;
      continue;
    }
    const inputBase = {
      tenantId,
      assignmentKeys: ["all", user],
      agentChain: chainOf(event),
      resourceType: resource.type,
      resourceValue: resource.value,
    };
    const baseline = evaluateAccess({ ...inputBase, rules: published });
    const next = evaluateAccess({ ...inputBase, rules: draft });
    const baseAllow = baseline.allowed;
    const draftAllow = next.allowed;
    if (baseAllow && !draftAllow) {
      newlyDenied += 1;
      userIds.add(user);
      for (const agent of chainOf(event)) agentIds.add(agent);
      if (resource.type === "tool") tools.add(resource.value);
      if (resource.type === "model") models.add(resource.value);
    } else if (!baseAllow && draftAllow) {
      newlyAllowed += 1;
      userIds.add(user);
    }
  }
  return {
    newlyDenied,
    newlyAllowed,
    unknown,
    userIds: [...userIds].sort(),
    agentIds: [...agentIds].sort(),
    tools: [...tools].sort(),
    models: [...models].sort(),
  };
}

export function replayRouting(events: AuditEvent[], drafts: DraftVirtualModel[]): ReplayRoutingResult {
  const sorted = [...events].sort((a, b) => a.id.localeCompare(b.id));
  const distribution: Record<string, number> = {};
  const costUsd: Record<string, number> = {};
  let unknown = 0;
  const byName = new Map(drafts.map((item) => [item.name, item]));
  for (const event of sorted) {
    if (event.event_type !== "chat_call") continue;
    const model = (event.model || "").trim();
    if (!model) {
      unknown += 1;
      continue;
    }
    const draft = byName.get(model);
    const tokens = event.total_tokens ?? 0;
    if (!draft || draft.targets.length === 0) {
      distribution[model] = (distribution[model] ?? 0) + 1;
      costUsd[model] = (costUsd[model] ?? 0) + tokens * 0.000001;
      continue;
    }
    const totalWeight = draft.targets.reduce((sum, item) => sum + Math.max(item.weight, 0), 0) || 1;
    for (const target of draft.targets) {
      const share = Math.max(target.weight, 0) / totalWeight;
      distribution[target.model] = (distribution[target.model] ?? 0) + share;
      costUsd[target.model] = (costUsd[target.model] ?? 0) + tokens * 0.000001 * share;
    }
  }
  return { estimate: true, distribution, costUsd, unknown };
}
