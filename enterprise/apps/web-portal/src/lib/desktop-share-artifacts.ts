/**
 * 桌面分享制品入参校验（ED-131）：桌面把会话工作区文本文件随快照送至门户，
 * 本模块先于物化做整批严格校验，任一条不合规整批拒绝（fail-closed，
 * 路由转 400 且零建行）。上限与制品库同口径（字节数按 UTF-8 计）。
 */
import { MAX_ARTIFACTS_PER_RUN, MAX_ARTIFACT_BYTES } from "./deep-research/artifact-store";

export type DesktopShareArtifactInput = {
  path: string;
  title: string;
  mimeType: string;
  content: string;
};

const MAX_PATH_CHARS = 200;
const MAX_TITLE_CHARS = 200;
const MAX_MIME_TYPE_CHARS = 100;

function isValidArtifactPath(path: string): boolean {
  if (!path || path.length > MAX_PATH_CHARS) return false;
  if (path.startsWith("/")) return false;
  // 拒绝穿越段（"." 段放行，如 "./a.md" 归一前先挡 ".."）
  return !path.split("/").some((segment) => segment === "..");
}

/**
 * 严格解析 `body.artifacts`：undefined 视为无制品（旧客户端）；其余不合规整批抛错。
 * 错误信息为行内短码（路由层原样透出为 400 message，不回显文件内容）。
 */
export function parseDesktopShareArtifacts(raw: unknown): DesktopShareArtifactInput[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("artifacts must be an array");
  if (raw.length > MAX_ARTIFACTS_PER_RUN) {
    throw new Error(`artifacts exceeds max ${MAX_ARTIFACTS_PER_RUN}`);
  }
  const encoder = new TextEncoder();
  return raw.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new Error(`invalid artifact entry at index ${index}`);
    }
    const row = item as Record<string, unknown>;
    const path = typeof row.path === "string" ? row.path.trim() : "";
    if (!isValidArtifactPath(path)) {
      throw new Error(`invalid artifact path at index ${index}`);
    }
    if (typeof row.content !== "string") {
      throw new Error(`invalid artifact content at index ${index}`);
    }
    if (encoder.encode(row.content).length > MAX_ARTIFACT_BYTES) {
      throw new Error(`artifact content too large at index ${index}`);
    }
    const titleRaw = typeof row.title === "string" ? row.title.trim() : "";
    const title = (titleRaw || path.split("/").filter(Boolean).pop() || path).slice(
      0,
      MAX_TITLE_CHARS,
    );
    const mimeRaw = typeof row.mimeType === "string" ? row.mimeType.trim() : "";
    const mimeType = (mimeRaw || "text/plain").slice(0, MAX_MIME_TYPE_CHARS);
    return { path, title, mimeType, content: row.content };
  });
}
