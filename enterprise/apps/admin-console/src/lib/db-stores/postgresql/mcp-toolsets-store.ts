import { mcpServerVersions, mcpServers, mcpToolsetItems, mcpToolsets, mcpTools } from "@agenticx/db-schema";
import { getIamDb } from "@agenticx/iam-core";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";

import { storedJsonToTool } from "../../mcp-server-versions";
import {
  detectSourceChanged,
  fingerprintTool,
  validateToolsetSave,
  type ToolsetSaveInput,
  type ToolsetStatus,
} from "../../mcp-toolsets-shared";

export interface ToolsetItemRecord {
  id: string;
  sourceServerId: string;
  sourceServerName: string;
  sourceVersionId: string | null;
  sourceToolName: string;
  publicName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  tags: string[];
  enabled: boolean;
  sourceFingerprint: string;
  sourceChanged: boolean;
}

export interface ToolsetRecord {
  id: string;
  name: string;
  displayName: string;
  returnMode: string;
  returnTags: string[];
  status: ToolsetStatus;
  items: ToolsetItemRecord[];
  sourceChanged: boolean;
}

export interface SourceToolCandidate {
  sourceServerId: string;
  sourceServerName: string;
  sourceVersionId: string | null;
  sourceToolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  sourceUrl: string;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

async function currentSourceTools(tenantId: string, serverId: string) {
  const db = getIamDb();
  const [server] = await db
    .select()
    .from(mcpServers)
    .where(and(eq(mcpServers.tenantId, tenantId), eq(mcpServers.id, serverId)))
    .limit(1);
  if (!server) return { server: null, tools: [] as Array<{ toolName: string; description: string; inputSchema: Record<string, unknown> }> };
  if (server.publishedVersionId) {
    const [version] = await db
      .select()
      .from(mcpServerVersions)
      .where(eq(mcpServerVersions.id, server.publishedVersionId))
      .limit(1);
    const tools = Array.isArray(version?.toolsJson) ? version!.toolsJson.map(storedJsonToTool) : [];
    return {
      server,
      tools: tools
        .filter((tool) => tool.enabled !== false)
        .map((tool) => ({
          toolName: tool.toolName,
          description: tool.description ?? "",
          inputSchema: tool.inputSchema ?? {},
        })),
    };
  }
  const rows = await db.select().from(mcpTools).where(eq(mcpTools.serverId, serverId));
  return {
    server,
    tools: rows
      .filter((row) => row.enabled)
      .map((row) => ({
        toolName: row.toolName,
        description: row.description ?? "",
        inputSchema: asRecord(row.inputSchema),
      })),
  };
}

async function loadItems(tenantId: string, toolsetId: string): Promise<ToolsetItemRecord[]> {
  const db = getIamDb();
  const rows = await db
    .select()
    .from(mcpToolsetItems)
    .where(and(eq(mcpToolsetItems.tenantId, tenantId), eq(mcpToolsetItems.toolsetId, toolsetId)));
  const out: ToolsetItemRecord[] = [];
  for (const row of rows) {
    const current = await currentSourceTools(tenantId, row.sourceServerId);
    const live = current.tools.find((tool) => tool.toolName === row.sourceToolName);
    const currentFp = live ? fingerprintTool(live.toolName, live.description, live.inputSchema) : "";
    const currentVersion = current.server?.publishedVersionId ?? null;
    out.push({
      id: row.id,
      sourceServerId: row.sourceServerId,
      sourceServerName: row.sourceServerName,
      sourceVersionId: row.sourceVersionId ?? null,
      sourceToolName: row.sourceToolName,
      publicName: row.publicName,
      description: row.description ?? "",
      inputSchema: asRecord(row.inputSchema),
      tags: asStringArray(row.tags),
      enabled: row.enabled,
      sourceFingerprint: row.sourceFingerprint,
      sourceChanged: detectSourceChanged(row.sourceFingerprint, currentFp, row.sourceVersionId, currentVersion),
    });
  }
  return out;
}

export async function listMcpToolsets(tenantId: string): Promise<ToolsetRecord[]> {
  const db = getIamDb();
  const rows = await db.select().from(mcpToolsets).where(eq(mcpToolsets.tenantId, tenantId));
  const out: ToolsetRecord[] = [];
  for (const row of rows) {
    const items = await loadItems(tenantId, row.id);
    out.push({
      id: row.id,
      name: row.name,
      displayName: row.displayName ?? "",
      returnMode: row.returnMode,
      returnTags: asStringArray(row.returnTags),
      status: row.status === "disabled" ? "disabled" : "active",
      items,
      sourceChanged: items.some((item) => item.sourceChanged),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getMcpToolset(tenantId: string, id: string): Promise<ToolsetRecord | null> {
  const all = await listMcpToolsets(tenantId);
  return all.find((row) => row.id === id) ?? null;
}

export async function listToolsetSourceCandidates(tenantId: string): Promise<SourceToolCandidate[]> {
  const db = getIamDb();
  const servers = await db.select().from(mcpServers).where(eq(mcpServers.tenantId, tenantId));
  const out: SourceToolCandidate[] = [];
  for (const server of servers) {
    if (server.status !== "active") continue;
    const current = await currentSourceTools(tenantId, server.id);
    const url = typeof server.backendConfig?.url === "string" ? server.backendConfig.url : "";
    for (const tool of current.tools) {
      out.push({
        sourceServerId: server.id,
        sourceServerName: server.name,
        sourceVersionId: server.publishedVersionId ?? null,
        sourceToolName: tool.toolName,
        description: tool.description,
        inputSchema: tool.inputSchema,
        sourceUrl: url,
      });
    }
  }
  return out;
}

async function replaceItems(tenantId: string, toolsetId: string, items: ToolsetSaveInput["items"], published: Map<string, string | null>) {
  const db = getIamDb();
  await db.delete(mcpToolsetItems).where(and(eq(mcpToolsetItems.tenantId, tenantId), eq(mcpToolsetItems.toolsetId, toolsetId)));
  const now = new Date();
  for (const item of items) {
    await db.insert(mcpToolsetItems).values({
      id: ulid(),
      toolsetId,
      tenantId,
      sourceServerId: item.sourceServerId,
      sourceServerName: item.sourceServerName,
      sourceVersionId: item.sourceVersionId ?? published.get(item.sourceServerId) ?? null,
      sourceToolName: item.sourceToolName,
      publicName: item.publicName,
      description: item.description ?? "",
      inputSchema: item.inputSchema ?? {},
      outputSchema: item.outputSchema ?? null,
      tags: item.tags ?? [],
      enabled: item.enabled !== false,
      sourceFingerprint: fingerprintTool(item.sourceToolName, item.description ?? "", item.inputSchema ?? {}),
      createdAt: now,
      updatedAt: now,
    });
  }
}

export async function saveMcpToolset(tenantId: string, id: string | null, raw: ToolsetSaveInput): Promise<ToolsetRecord> {
  const db = getIamDb();
  const servers = await db.select().from(mcpServers).where(eq(mcpServers.tenantId, tenantId));
  const toolsets = await db.select().from(mcpToolsets).where(eq(mcpToolsets.tenantId, tenantId));
  const saved = validateToolsetSave({
    ...raw,
    existingServerNames: servers.map((row) => row.name),
    existingToolsetNames: toolsets.filter((row) => row.id !== id).map((row) => row.name),
  });
  for (const item of saved.items) {
    const server = servers.find((row) => row.id === item.sourceServerId);
    if (!server || server.status !== "active") throw new Error("源服务不可用");
  }
  const published = new Map(servers.map((row) => [row.id, row.publishedVersionId ?? null]));
  const now = new Date();
  const toolsetId = id ?? ulid();
  if (id) {
    const [existing] = await db
      .select()
      .from(mcpToolsets)
      .where(and(eq(mcpToolsets.tenantId, tenantId), eq(mcpToolsets.id, id)))
      .limit(1);
    if (!existing) throw new Error("toolset not found");
    await db
      .update(mcpToolsets)
      .set({
        name: saved.name,
        displayName: saved.displayName,
        returnMode: saved.returnMode,
        returnTags: saved.returnTags,
        status: saved.status,
        updatedAt: now,
      })
      .where(and(eq(mcpToolsets.tenantId, tenantId), eq(mcpToolsets.id, id)));
  } else {
    await db.insert(mcpToolsets).values({
      id: toolsetId,
      tenantId,
      name: saved.name,
      displayName: saved.displayName,
      returnMode: saved.returnMode,
      returnTags: saved.returnTags,
      status: saved.status,
      requiredScopes: [],
      rateLimit: {},
      createdAt: now,
      updatedAt: now,
    });
  }
  await replaceItems(tenantId, toolsetId, saved.items, published);
  const record = await getMcpToolset(tenantId, toolsetId);
  if (!record) throw new Error("save toolset failed");
  return record;
}

export async function setMcpToolsetStatus(tenantId: string, id: string, status: ToolsetStatus): Promise<ToolsetRecord> {
  const db = getIamDb();
  await db
    .update(mcpToolsets)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(mcpToolsets.tenantId, tenantId), eq(mcpToolsets.id, id)));
  const record = await getMcpToolset(tenantId, id);
  if (!record) throw new Error("toolset not found");
  return record;
}
