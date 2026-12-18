/**
 * 桌面分享制品采集（ED-131）：分享时把会话工作区内本轮新增/修改的文本文件
 * 随快照一并送往门户冻结。口径与门户校验同源（512KB / 40 条）：
 * - 仅当 sinceMs>0（会话开始下界已知）才采集；未知则 fail-closed 返回空。
 * - 递归深度 ≤3（根计 0），跳过隐藏目录与 node_modules/__pycache__/dist/build。
 * - 扩展名白名单 + UTF-8 文本；秘密类文件名（.env 开头、.key/.pem 结尾、
 *   id_rsa 等私钥名前缀、含 credential 或 secret）永不采集；符号链接不跟随。
 * - 单文件 >512KB、mtime 早于 sinceMs、读取失败均跳过并计 skipped。
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export type DesktopShareArtifact = {
  path: string;
  title: string;
  mimeType: string;
  content: string;
};

export type CollectShareArtifactsInput = {
  roots: string[];
  sinceMs: number;
};

export type CollectShareArtifactsResult = {
  artifacts: DesktopShareArtifact[];
  skipped: number;
};

/** 与门户制品库同口径（enterprise deep-research/artifact-store）。 */
const MAX_ARTIFACT_BYTES = 512 * 1024;
const MAX_ARTIFACTS = 40;
const MAX_DEPTH = 3;

const SKIP_DIR_NAMES = new Set(["node_modules", "__pycache__", "dist", "build"]);

const TEXT_MIME_BY_EXT: Record<string, string> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".json": "application/json",
  ".log": "text/plain",
  ".py": "text/plain",
  ".js": "text/plain",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".jsx": "text/plain",
  ".html": "text/html",
  ".htm": "text/html",
  ".xml": "application/xml",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".toml": "text/plain",
  ".ini": "text/plain",
  ".sh": "text/plain",
  ".sql": "text/plain",
  ".go": "text/plain",
  ".rs": "text/plain",
  ".java": "text/plain",
  ".c": "text/plain",
  ".cpp": "text/plain",
  ".h": "text/plain",
  ".css": "text/css",
  ".scss": "text/plain",
};

function isSecretFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === ".env" ||
    lower.startsWith(".env.") ||
    lower.endsWith(".key") ||
    lower.endsWith(".pem") ||
    lower.startsWith("id_rsa") ||
    lower.startsWith("id_ed25519") ||
    lower.startsWith("id_ecdsa") ||
    lower.startsWith("id_dsa") ||
    lower.includes("credential") ||
    lower.includes("secret")
  );
}

function isSkippedDirName(name: string): boolean {
  return name.startsWith(".") || SKIP_DIR_NAMES.has(name);
}

export async function collectShareArtifacts(
  input: CollectShareArtifactsInput,
): Promise<CollectShareArtifactsResult> {
  const sinceMs = Number.isFinite(input.sinceMs) ? input.sinceMs : 0;
  if (sinceMs <= 0) return { artifacts: [], skipped: 0 };

  const collected: DesktopShareArtifact[] = [];
  const seenPaths = new Set<string>();
  let skipped = 0;

  const walk = async (root: string, dirAbs: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = path.join(dirAbs, entry.name);
      if (entry.isSymbolicLink()) {
        skipped += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !isSkippedDirName(entry.name)) {
          await walk(root, abs, depth + 1);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      const mimeType = TEXT_MIME_BY_EXT[ext];
      if (!mimeType || isSecretFileName(entry.name)) {
        skipped += 1;
        continue;
      }
      let size: number;
      let mtimeMs: number;
      try {
        const info = await stat(abs);
        size = info.size;
        mtimeMs = info.mtimeMs;
      } catch {
        skipped += 1;
        continue;
      }
      if (size > MAX_ARTIFACT_BYTES || mtimeMs < sinceMs) {
        skipped += 1;
        continue;
      }
      const rel = path.relative(root, abs).split(path.sep).join("/");
      if (seenPaths.has(rel)) continue;
      let content: string;
      try {
        content = await readFile(abs, "utf8");
      } catch {
        skipped += 1;
        continue;
      }
      seenPaths.add(rel);
      collected.push({ path: rel, title: entry.name, mimeType, content });
    }
  };

  for (const root of input.roots.slice(0, 3)) {
    const trimmed = typeof root === "string" ? root.trim() : "";
    if (!trimmed) continue;
    await walk(trimmed, trimmed, 0);
  }

  collected.sort((a, b) => a.path.localeCompare(b.path));
  const artifacts = collected.slice(0, MAX_ARTIFACTS);
  skipped += collected.length - artifacts.length;
  return { artifacts, skipped };
}
