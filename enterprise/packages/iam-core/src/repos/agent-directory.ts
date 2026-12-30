/** 外部 Agent 导入、名片差异与目录检索。检索先按可见范围过滤，再做关键词匹配。 */

import { createHash } from "node:crypto";
import { ulid } from "ulid";

import {
  AgentNotFoundError,
  AgentValidationError,
  createAgent,
  getAgent,
  listAgents,
  listAgentsVisibleToKeys,
  type EnterpriseAgent,
} from "./agents";
import {
  getAgentEndpoint,
  insertAgentEndpoint,
  listAgentEndpoints,
  updateAgentEndpoint,
  type AgentEndpoint,
  type AgentSignatureStatus,
  type AgentSupportedInterface,
} from "./agent-endpoints";
import { ensureDefaultAgentSpace } from "./agent-spaces";

export type ParsedAgentCard = {
  name: string;
  description: string | null;
  url: string | null;
  protocolVersion: string;
  signatureStatus: AgentSignatureStatus;
  supportedInterfaces: AgentSupportedInterface[];
  skills: Array<{ name: string; description: string }>;
  raw: Record<string, unknown>;
};

export type AgentCardDiffItem = {
  field: string;
  before: unknown;
  after: unknown;
};

export type ImportExternalAgentInput = {
  slug: string;
  displayName: string;
  description?: string | null;
  assignmentKeys?: string[];
  cardUrl?: string | null;
  card: unknown;
};

function canonicalJson(value: unknown): string {
  return JSON.stringify(value);
}

export function cardDigest(card: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(card)).digest("hex")}`;
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentValidationError("名片内容不合法");
  }
  return value as Record<string, unknown>;
}

function readSignatureStatus(raw: Record<string, unknown>): AgentSignatureStatus {
  if (!("signatures" in raw) || raw.signatures == null) return "none";
  if (!Array.isArray(raw.signatures)) return "invalid";
  return raw.signatures.length === 0 ? "none" : "unverified";
}

function readInterfaces(raw: Record<string, unknown>): AgentSupportedInterface[] {
  const out: AgentSupportedInterface[] = [];
  const primaryUrl = typeof raw.url === "string" ? raw.url.trim() : "";
  const transport = typeof raw.preferredTransport === "string" && raw.preferredTransport.trim()
    ? raw.preferredTransport.trim()
    : "JSONRPC";
  if (primaryUrl) out.push({ url: primaryUrl, transport });
  if (Array.isArray(raw.additionalInterfaces)) {
    for (const item of raw.additionalInterfaces) {
      if (!item || typeof item !== "object") continue;
      const url = String((item as { url?: unknown }).url ?? "").trim();
      const itemTransport = String((item as { transport?: unknown }).transport ?? "").trim() || "JSONRPC";
      if (url) out.push({ url, transport: itemTransport });
    }
  }
  return out;
}

function readSkills(raw: Record<string, unknown>): Array<{ name: string; description: string }> {
  if (!Array.isArray(raw.skills)) return [];
  return raw.skills.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const name = String((item as { name?: unknown }).name ?? "").trim();
    const description = String((item as { description?: unknown }).description ?? "").trim();
    return name ? [{ name, description }] : [];
  });
}

export function parseAgentCard(raw: unknown): ParsedAgentCard {
  const card = asObject(raw);
  const name = String(card.name ?? "").trim();
  if (!name || name.length > 64) throw new AgentValidationError("名片内容不合法");
  const description = typeof card.description === "string" ? card.description.trim() || null : null;
  const protocolVersion = String(card.protocolVersion ?? "unknown").trim().slice(0, 32) || "unknown";
  return {
    name,
    description,
    url: typeof card.url === "string" ? card.url.trim() || null : null,
    protocolVersion,
    signatureStatus: readSignatureStatus(card),
    supportedInterfaces: readInterfaces(card),
    skills: readSkills(card),
    raw: card,
  };
}

export function diffAgentCard(
  published: Pick<AgentEndpoint, "cardDigest" | "protocolVersion" | "signatureStatus" | "cardRaw">,
  pending: Pick<AgentEndpoint, "pendingCardDigest" | "pendingProtocolVersion" | "pendingSignatureStatus" | "pendingCardRaw">,
): AgentCardDiffItem[] {
  const items: AgentCardDiffItem[] = [];
  const pairs: Array<[string, unknown, unknown]> = [
    ["cardDigest", published.cardDigest, pending.pendingCardDigest],
    ["protocolVersion", published.protocolVersion, pending.pendingProtocolVersion],
    ["signatureStatus", published.signatureStatus, pending.pendingSignatureStatus],
    ["cardRaw", published.cardRaw, pending.pendingCardRaw],
  ];
  for (const [field, before, after] of pairs) {
    if (JSON.stringify(before) !== JSON.stringify(after)) items.push({ field, before, after });
  }
  return items;
}

function haystackFor(agent: EnterpriseAgent, endpoint: AgentEndpoint | undefined): string {
  const skills = endpoint?.cardRaw ? readSkills(endpoint.cardRaw).flatMap((skill) => [skill.name, skill.description]) : [];
  return [agent.displayName, agent.description ?? "", ...agent.capabilityIds, ...skills].join("\n").toLowerCase();
}

function matchesQuery(agent: EnterpriseAgent, endpoint: AgentEndpoint | undefined, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return haystackFor(agent, endpoint).includes(needle);
}

async function endpointsByAgent(tenantId: string): Promise<Map<string, AgentEndpoint>> {
  const rows = await listAgentEndpoints(tenantId);
  return new Map(rows.map((row) => [row.agentId, row]));
}

export async function searchAgentsVisibleToKeys(
  tenantId: string,
  keys: string[],
  query: string,
): Promise<EnterpriseAgent[]> {
  const visible = await listAgentsVisibleToKeys(tenantId, keys);
  const endpoints = await endpointsByAgent(tenantId);
  return visible.filter((agent) => matchesQuery(agent, endpoints.get(agent.id), query));
}

export async function searchAgentsForAdmin(tenantId: string, query: string): Promise<EnterpriseAgent[]> {
  const agents = await listAgents(tenantId);
  const endpoints = await endpointsByAgent(tenantId);
  return agents.filter((agent) => matchesQuery(agent, endpoints.get(agent.id), query));
}

export async function importExternalAgent(tenantId: string, input: ImportExternalAgentInput): Promise<EnterpriseAgent> {
  const parsed = parseAgentCard(input.card);
  const space = await ensureDefaultAgentSpace(tenantId);
  const agent = await createAgent(tenantId, {
    slug: input.slug,
    displayName: input.displayName || parsed.name,
    description: input.description ?? parsed.description,
    systemPrompt: "",
    model: "external/unspecified",
    runtime: "cloud",
    assignmentKeys: input.assignmentKeys ?? ["all"],
    lifecycle: "draft",
    origin: "external",
    spaceId: space.id,
  });
  const now = new Date();
  await insertAgentEndpoint({
    id: ulid(),
    tenantId,
    agentId: agent.id,
    cardUrl: input.cardUrl ?? parsed.url,
    cardRaw: parsed.raw,
    cardDigest: cardDigest(parsed.raw),
    protocolVersion: parsed.protocolVersion,
    signatureStatus: parsed.signatureStatus,
    supportedInterfaces: parsed.supportedInterfaces,
    publishedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  return agent;
}

export async function stageExternalAgentCardUpdate(
  tenantId: string,
  agentId: string,
  cardUrl: string | null,
  card: unknown,
): Promise<AgentCardDiffItem[]> {
  const agent = await getAgent(tenantId, agentId);
  if (agent.origin !== "external") throw new AgentValidationError("只能更新外部智能体的名片");
  const endpoint = await getAgentEndpoint(tenantId, agentId);
  if (!endpoint) throw new AgentNotFoundError();
  const parsed = parseAgentCard(card);
  const pending = {
    pendingCardUrl: cardUrl ?? parsed.url,
    pendingCardRaw: parsed.raw,
    pendingCardDigest: cardDigest(parsed.raw),
    pendingProtocolVersion: parsed.protocolVersion,
    pendingSignatureStatus: parsed.signatureStatus,
    pendingSupportedInterfaces: parsed.supportedInterfaces,
    pendingFetchedAt: new Date(),
  };
  await updateAgentEndpoint(tenantId, agentId, pending);
  return diffAgentCard(endpoint, {
    pendingCardDigest: pending.pendingCardDigest,
    pendingProtocolVersion: pending.pendingProtocolVersion,
    pendingSignatureStatus: pending.pendingSignatureStatus,
    pendingCardRaw: pending.pendingCardRaw,
  });
}

export async function publishExternalAgentCard(tenantId: string, agentId: string): Promise<AgentEndpoint> {
  const endpoint = await getAgentEndpoint(tenantId, agentId);
  if (!endpoint) throw new AgentNotFoundError();
  if (!endpoint.pendingCardDigest || !endpoint.pendingCardRaw) {
    throw new AgentValidationError("没有待发布的名片变更");
  }
  await updateAgentEndpoint(tenantId, agentId, {
    cardUrl: endpoint.pendingCardUrl,
    cardRaw: endpoint.pendingCardRaw,
    cardDigest: endpoint.pendingCardDigest,
    protocolVersion: endpoint.pendingProtocolVersion,
    signatureStatus: endpoint.pendingSignatureStatus ?? "none",
    supportedInterfaces: endpoint.pendingSupportedInterfaces ?? [],
    publishedAt: new Date(),
    pendingCardUrl: null,
    pendingCardRaw: null,
    pendingCardDigest: null,
    pendingProtocolVersion: null,
    pendingSignatureStatus: null,
    pendingSupportedInterfaces: null,
    pendingFetchedAt: null,
  });
  const published = await getAgentEndpoint(tenantId, agentId);
  if (!published) throw new AgentNotFoundError();
  return published;
}
