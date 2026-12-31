import { createHash } from "node:crypto";

export type ToolsetReturnMode = "full" | "search" | "tag";
export type ToolsetStatus = "active" | "disabled";

export interface ToolsetItemInput {
  sourceServerId: string;
  sourceServerName: string;
  sourceVersionId?: string | null;
  sourceToolName: string;
  publicName: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown> | null;
  tags?: string[];
  enabled?: boolean;
  sourceUrl?: string;
}

export interface ToolsetSaveInput {
  name: string;
  displayName?: string;
  returnMode?: string;
  returnTags?: string[];
  status?: ToolsetStatus;
  items: ToolsetItemInput[];
  existingServerNames: string[];
  existingToolsetNames: string[];
}

export interface ToolsetSaveValue {
  name: string;
  displayName: string;
  returnMode: ToolsetReturnMode;
  returnTags: string[];
  status: ToolsetStatus;
  items: Array<ToolsetItemInput & { publicName: string; enabled: boolean; tags: string[]; sourceFingerprint: string }>;
}

const RESERVED_NAMES = new Set(["demo", "catalog"]);

export function normalizeReturnMode(mode: string | undefined): ToolsetReturnMode {
  if (mode === "full" || mode === "tag") return mode;
  return "search";
}

export function fingerprintTool(toolName: string, description: string, inputSchema: Record<string, unknown> | undefined): string {
  const canonical = JSON.stringify(inputSchema ?? {}, Object.keys(inputSchema ?? {}).sort());
  return createHash("sha256").update(`${toolName}\n${description}\n${canonical}`).digest("hex");
}

export function detectSourceChanged(
  savedFingerprint: string,
  currentFingerprint: string,
  savedVersionId: string | null | undefined,
  currentVersionId: string | null | undefined,
): boolean {
  if ((savedFingerprint || "") !== (currentFingerprint || "")) return true;
  return (savedVersionId || "") !== (currentVersionId || "");
}

export function validateToolsetSave(input: ToolsetSaveInput): ToolsetSaveValue {
  const name = (input.name || "").trim();
  if (!name) throw new Error("工具集名称不能为空");
  if (RESERVED_NAMES.has(name) || input.existingServerNames.includes(name) || input.existingToolsetNames.includes(name)) {
    throw new Error(`名称冲突：${name}`);
  }
  const seen = new Set<string>();
  const items = (input.items || []).map((item) => {
    const publicName = (item.publicName || item.sourceToolName || "").trim();
    if (!publicName) throw new Error("公开名不能为空");
    if (seen.has(publicName)) throw new Error(`公开名冲突：${publicName}`);
    seen.add(publicName);
    const description = item.description ?? "";
    const inputSchema = item.inputSchema ?? {};
    return {
      ...item,
      publicName,
      description,
      inputSchema,
      tags: item.tags ?? [],
      enabled: item.enabled !== false,
      sourceFingerprint: fingerprintTool(item.sourceToolName, description, inputSchema),
    };
  });
  return {
    name,
    displayName: (input.displayName || "").trim(),
    returnMode: normalizeReturnMode(input.returnMode),
    returnTags: input.returnTags ?? [],
    status: input.status === "disabled" ? "disabled" : "active",
    items,
  };
}
