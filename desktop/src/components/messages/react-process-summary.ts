import type { Message } from "../../store";
import { canonicalSearchToolName } from "../../utils/search-tool-name";

export type ProcessPrimaryKind = "command" | "read" | "edit" | "search" | "web" | "other";

type ActionBucket = ProcessPrimaryKind;

export function resolveProcessPrimaryKind(tools: Message[]): ProcessPrimaryKind {
  const counts: Record<ActionBucket, number> = {
    command: 0,
    read: 0,
    edit: 0,
    search: 0,
    web: 0,
    other: 0,
  };
  for (const msg of tools) {
    counts[classifyToolAction(String(msg.toolName ?? ""))] += 1;
  }
  const order: ActionBucket[] = ["command", "web", "search", "edit", "read", "other"];
  let best: ActionBucket = "other";
  let max = 0;
  for (const kind of order) {
    if (counts[kind] > max) {
      max = counts[kind];
      best = kind;
    }
  }
  return best;
}

export function classifyToolAction(name: string): ProcessPrimaryKind {
  const n = name.trim().toLowerCase();
  if (!n) return "other";
  if (
    n === "bash_exec" ||
    n === "bash_bg" ||
    n === "shell" ||
    n === "run_command" ||
    n.includes("terminal") ||
    n.startsWith("exec_")
  ) {
    return "command";
  }
  if (
    n === "file_read" ||
    n === "read_file" ||
    n === "view_file" ||
    n === "list_dir" ||
    n === "glob" ||
    n === "grep" ||
    n === "liteparse" ||
    n === "view_image"
  ) {
    return "read";
  }
  if (
    n === "file_write" ||
    n === "file_edit" ||
    n === "write_file" ||
    n === "edit_file" ||
    n === "str_replace" ||
    n === "apply_patch"
  ) {
    return "edit";
  }
  if (
    n === "web_search" ||
    n === "knowledge_search" ||
    n === "tool_search" ||
    n.includes("search")
  ) {
    return "search";
  }
  if (
    n === "web_fetch" ||
    n === "fetch" ||
    n.includes("crawl") ||
    n.includes("browser") ||
    n.includes("webpage")
  ) {
    return "web";
  }
  return "other";
}

function shortBasename(rawPath: string): string {
  const clean = rawPath.trim().replace(/[\\/]+$/, "");
  if (!clean) return "";
  const segs = clean.split(/[\\/]/);
  return segs[segs.length - 1] || clean;
}

function shortHostOrUrl(rawUrl: string): string {
  const clean = rawUrl.trim();
  if (!clean) return "";
  try {
    const parsed = new URL(clean);
    const tail = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    const combined = `${parsed.hostname}${tail}`;
    return combined.length > 48 ? `${combined.slice(0, 48)}…` : combined;
  } catch {
    return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
  }
}

function clipText(raw: string, max = 56): string {
  const compact = raw.replace(/\s+/g, " ").trim();
  if (compact.length <= max) return compact;
  return `${compact.slice(0, max)}…`;
}

export function summarizeProcessActions(tools: Message[], lang: string): string {
  const isEn = lang.toLowerCase().startsWith("en");
  const counts: Record<ActionBucket, number> = {
    command: 0,
    read: 0,
    edit: 0,
    search: 0,
    web: 0,
    other: 0,
  };
  for (const msg of tools) {
    counts[classifyToolAction(String(msg.toolName ?? ""))] += 1;
  }

  const parts: string[] = [];
  if (isEn) {
    if (counts.read > 0) parts.push(`Read ${counts.read} ${counts.read === 1 ? "file" : "files"}`);
    if (counts.edit > 0) parts.push(`edited ${counts.edit} ${counts.edit === 1 ? "file" : "files"}`);
    if (counts.command > 0) parts.push(`ran ${counts.command} ${counts.command === 1 ? "command" : "commands"}`);
    if (counts.search > 0) parts.push(`searched ${counts.search} ${counts.search === 1 ? "time" : "times"}`);
    if (counts.web > 0) parts.push(`visited ${counts.web} ${counts.web === 1 ? "page" : "pages"}`);
    if (counts.other > 0) parts.push(`ran ${counts.other} ${counts.other === 1 ? "tool" : "tools"}`);
    if (parts.length === 0) return "";
    const joined = parts.join(", ");
    return joined.charAt(0).toUpperCase() + joined.slice(1);
  }

  if (counts.command > 0) parts.push(`执行了 ${counts.command} 条命令`);
  if (counts.read > 0) parts.push(`读取了 ${counts.read} 个文件`);
  if (counts.edit > 0) parts.push(`修改了 ${counts.edit} 个文件`);
  if (counts.search > 0) parts.push(`搜索了 ${counts.search} 次`);
  if (counts.web > 0) parts.push(`查了 ${counts.web} 次网页`);
  if (counts.other > 0) {
    parts.push(parts.length > 0 ? `调用了 ${counts.other} 次其他工具` : `调用了 ${counts.other} 次工具`);
  }
  return parts.join("，");
}

export function formatTimelineToolTitle(
  message: Message,
  fallbackTitle: string,
  lang: string,
): string {
  const isEn = lang.toLowerCase().startsWith("en");
  const name = String(message.toolName ?? "").trim();
  const args = message.toolArgs ?? {};

  if (name === "file_read" || name === "read_file" || name === "view_file") {
    const file = shortBasename(String(args.path ?? args.file_path ?? ""));
    const sl = args.start_line;
    const el = args.end_line;
    if (file && sl != null && el != null) {
      return isEn ? `Read ${file} (L${sl}-${el})` : `读取 ${file} (L${sl}-${el})`;
    }
    if (file) return isEn ? `Read ${file}` : `读取 ${file}`;
  }

  if (name === "file_edit" || name === "edit_file" || name === "str_replace") {
    const file = shortBasename(String(args.path ?? args.file_path ?? ""));
    if (file) return isEn ? `Edit ${file}` : `修改 ${file}`;
  }

  if (name === "file_write" || name === "write_file") {
    const file = shortBasename(String(args.path ?? args.file_path ?? ""));
    if (file) return isEn ? `Write ${file}` : `写入 ${file}`;
  }

  if (name === "bash_exec" || name === "bash_bg" || name === "shell" || name === "run_command") {
    const cmd = clipText(String(args.command ?? args.cmd ?? ""), 64);
    if (cmd) return isEn ? `Run ${cmd}` : `执行 ${cmd}`;
  }

  const canonicalSearch = canonicalSearchToolName(name);
  if (canonicalSearch === "web_search") {
    const q = clipText(String(args.query ?? args.q ?? ""), 52);
    if (q) return isEn ? `Search ${q}` : `搜索 ${q}`;
  }

  if (canonicalSearch === "knowledge_search") {
    const q = clipText(String(args.query ?? args.q ?? ""), 52);
    return q ? (isEn ? `Search KB ${q}` : `检索知识库 ${q}`) : (isEn ? "Search knowledge base" : "检索知识库");
  }

  if (canonicalSearch === "web_fetch") {
    const target = shortHostOrUrl(String(args.url ?? ""));
    if (target) return isEn ? `Fetch ${target}` : `查看网页 ${target}`;
  }

  if (name === "tool_search") {
    const q = clipText(String(args.query ?? args.q ?? ""), 48);
    return q ? (isEn ? `Find tools ${q}` : `检索工具 ${q}`) : (isEn ? "Find tools" : "检索工具");
  }

  if (name === "tool_result_recall") {
    return isEn ? "Recall tool output" : "回溯工具结果";
  }

  if (name === "schedule_task") {
    const label = clipText(String(args.name ?? args.title ?? ""), 40);
    return label ? (isEn ? `Schedule ${label}` : `创建定时任务 ${label}`) : (isEn ? "Create scheduled task" : "创建定时任务");
  }

  if (name === "list_scheduled_tasks") {
    return isEn ? "List scheduled tasks" : "查看定时任务";
  }

  if (name === "cancel_scheduled_task") {
    return isEn ? "Cancel scheduled task" : "取消定时任务";
  }

  if (name === "mcp_call") {
    const tn = String(args.tool_name ?? "").trim();
    if (tn) return isEn ? `Call ${tn}` : `调用 ${tn}`;
  }

  return fallbackTitle;
}

export function summarizeProcessDurationSec(tools: Message[], reasoningSeconds = 0): number {
  let total = Number.isFinite(reasoningSeconds) && reasoningSeconds > 0 ? Math.floor(reasoningSeconds) : 0;
  for (const msg of tools) {
    const sec = Number(msg.toolElapsedSec);
    if (Number.isFinite(sec) && sec > 0) total += Math.floor(sec);
  }
  return total;
}
