import type { Message } from "../../store";
import { assistantVisibleBodyForUi } from "../../utils/assistant-output";
import { isNoisyToolStatusMessage } from "../../utils/noisy-chat-messages";
import { canonicalSearchToolName } from "../../utils/search-tool-name";
import type { GroupedChatRow } from "./group-tool-messages";
import {
  classifyToolAction,
  summarizeProcessDurationSec,
  type ProcessPrimaryKind,
} from "./react-process-summary";

export type ProcessTimelineNode =
  | { kind: "reasoning"; key: string; text: string; seconds?: number }
  | { kind: "narration"; key: string; message: Message }
  | { kind: "tool_batch"; key: string; category: ProcessPrimaryKind; messages: Message[] };

export type ToolBatchStatus = "running" | "error" | "cancelled" | "done";

function isTimelineVisibleTool(message: Message): boolean {
  if (isNoisyToolStatusMessage(message)) return false;
  if ((message.toolName ?? "").trim() === "todo_write") return false;
  return true;
}

function splitToolGroupByCategory(groupId: string, messages: Message[]): ProcessTimelineNode[] {
  const visible = messages.filter(isTimelineVisibleTool);
  if (visible.length === 0) return [];
  const batches: ProcessTimelineNode[] = [];
  let currentCategory: ProcessPrimaryKind | null = null;
  let currentBucket: Message[] = [];
  let runIndex = 0;

  const flush = () => {
    if (!currentCategory || currentBucket.length === 0) return;
    batches.push({
      kind: "tool_batch",
      key: `batch-${groupId}-${runIndex}-${currentBucket[0].id}`,
      category: currentCategory,
      messages: currentBucket,
    });
    runIndex += 1;
    currentBucket = [];
  };

  for (const msg of visible) {
    const category = classifyToolAction(String(msg.toolName ?? ""));
    if (category !== currentCategory) {
      flush();
      currentCategory = category;
    }
    currentBucket.push(msg);
  }
  flush();
  return batches;
}

/**
 * Turns a process span (`processHeadRows`) into an ordered vertical timeline
 * keeping reasoning, mid-turn assistant narration, and consecutive same-kind
 * tool batches in their original sequence.
 */
export function buildProcessTimelineNodes(
  rows: GroupedChatRow[],
  tailReasoning?: { id: string; text: string; seconds?: number } | null,
): ProcessTimelineNode[] {
  const nodes: ProcessTimelineNode[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.kind === "tool_group") {
      nodes.push(...splitToolGroupByCategory(row.groupId, row.messages));
      continue;
    }
    if (row.message.role !== "assistant") continue;
    const reasoningText = String(row.message.reasoning ?? "").trim();
    if (reasoningText) {
      nodes.push({
        kind: "reasoning",
        key: `think-${row.message.id}-${i}`,
        text: reasoningText,
        seconds: row.message.reasoningSeconds,
      });
    }
    const visibleProse = assistantVisibleBodyForUi(String(row.message.content ?? "")).trim();
    if (visibleProse) {
      nodes.push({
        kind: "narration",
        key: `narration-${row.message.id}-${i}`,
        message: row.message,
      });
    }
  }

  if (tailReasoning && tailReasoning.text.trim()) {
    nodes.push({
      kind: "reasoning",
      key: `think-tail-${tailReasoning.id}`,
      text: tailReasoning.text.trim(),
      seconds: tailReasoning.seconds,
    });
  }

  return nodes;
}

export function resolveToolBatchStatus(messages: Message[]): ToolBatchStatus {
  if (messages.some((m) => m.toolStatus === "running" || m.toolStatus === "pending")) {
    return "running";
  }
  if (messages.some((m) => m.toolStatus === "error")) {
    return "error";
  }
  if (messages.some((m) => m.toolStatus === "cancelled")) {
    return "cancelled";
  }
  return "done";
}

export function formatToolBatchLabel(
  category: ProcessPrimaryKind,
  count: number,
  status: ToolBatchStatus,
  lang: string,
): string {
  const isEn = lang.toLowerCase().startsWith("en");
  const running = status === "running";
  const cancelled = status === "cancelled";

  if (isEn) {
    const plural = (singular: string, many: string) => (count === 1 ? singular : many);
    switch (category) {
      case "command":
        if (running) return `Running ${count} ${plural("command", "commands")}`;
        if (cancelled) return `Cancelled ${count} ${plural("command", "commands")}`;
        return `Ran ${count} ${plural("command", "commands")}`;
      case "read":
        if (running) return `Reading ${count} ${plural("file", "files")}`;
        if (cancelled) return `Cancelled ${count} ${plural("file", "files")}`;
        return `Read ${count} ${plural("file", "files")}`;
      case "edit":
        if (running) return `Editing ${count} ${plural("file", "files")}`;
        if (cancelled) return `Cancelled ${count} ${plural("file", "files")}`;
        return `Edited ${count} ${plural("file", "files")}`;
      case "search":
        if (running) return `Searching ${count} ${plural("time", "times")}`;
        if (cancelled) return `Cancelled ${count} ${plural("search", "searches")}`;
        return `Searched ${count} ${plural("time", "times")}`;
      case "web":
        if (running) return `Visiting ${count} ${plural("page", "pages")}`;
        if (cancelled) return `Cancelled ${count} ${plural("page", "pages")}`;
        return `Visited ${count} ${plural("page", "pages")}`;
      default:
        if (running) return `Calling ${count} ${plural("tool", "tools")}`;
        if (cancelled) return `Cancelled ${count} ${plural("tool", "tools")}`;
        return `Called ${count} ${plural("tool", "tools")}`;
    }
  }

  switch (category) {
    case "command":
      if (running) return `正在执行 ${count} 条命令`;
      if (cancelled) return `已取消 ${count} 条命令`;
      return `已执行 ${count} 条命令`;
    case "read":
      if (running) return `正在读取 ${count} 个文件`;
      if (cancelled) return `已取消 ${count} 个文件读取`;
      return `已读取 ${count} 个文件`;
    case "edit":
      if (running) return `正在修改 ${count} 个文件`;
      if (cancelled) return `已取消 ${count} 个文件修改`;
      return `已修改 ${count} 个文件`;
    case "search":
      if (running) return `正在搜索 ${count} 次`;
      if (cancelled) return `已取消 ${count} 次搜索`;
      return `已搜索 ${count} 次`;
    case "web":
      if (running) return `正在访问 ${count} 个网页`;
      if (cancelled) return `已取消 ${count} 个网页访问`;
      return `已访问 ${count} 个网页`;
    default:
      if (running) return `正在调用 ${count} 次工具`;
      if (cancelled) return `已取消 ${count} 次工具调用`;
      return `已调用 ${count} 次工具`;
  }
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

function clipText(raw: string, max = 64): string {
  const compact = raw.replace(/\s+/g, " ").trim();
  if (compact.length <= max) return compact;
  return `${compact.slice(0, max)}…`;
}

/**
 * Layer-2 status title for a single timeline step row, matching the calm
 * "命令已执行 <label>" / "已读取 <file>" pattern.
 */
export function formatStepStatusTitle(
  message: Message,
  fallbackTitle: string,
  lang: string,
): string {
  const isEn = lang.toLowerCase().startsWith("en");
  const name = String(message.toolName ?? "").trim();
  const args = message.toolArgs ?? {};
  const status = message.toolStatus;
  const active = status === "running" || status === "pending";
  const failed = status === "error";
  const cancelled = status === "cancelled";

  if (name === "bash_exec" || name === "bash_bg" || name === "shell" || name === "run_command") {
    const cmd = clipText(String(args.command ?? args.cmd ?? ""), 64);
    const label = cmd || name;
    if (isEn) {
      if (active) return `Running ${label}`;
      if (failed) return `Command failed ${label}`;
      if (cancelled) return `Command cancelled ${label}`;
      return `Command ran ${label}`;
    }
    if (active) return `命令执行中 ${label}`;
    if (failed) return `命令执行失败 ${label}`;
    if (cancelled) return `命令已取消 ${label}`;
    return `命令已执行 ${label}`;
  }

  if (name === "file_read" || name === "read_file" || name === "view_file") {
    const file = shortBasename(String(args.path ?? args.file_path ?? ""));
    const sl = args.start_line;
    const el = args.end_line;
    const target = file && sl != null && el != null ? `${file} (L${sl}-${el})` : file;
    if (target) {
      if (isEn) return active ? `Reading ${target}` : `Read ${target}`;
      return active ? `正在读取 ${target}` : `已读取 ${target}`;
    }
  }

  if (name === "file_edit" || name === "edit_file" || name === "str_replace") {
    const file = shortBasename(String(args.path ?? args.file_path ?? ""));
    if (file) {
      if (isEn) return active ? `Editing ${file}` : `Edited ${file}`;
      return active ? `正在修改 ${file}` : `已修改 ${file}`;
    }
  }

  if (name === "file_write" || name === "write_file") {
    const file = shortBasename(String(args.path ?? args.file_path ?? ""));
    if (file) {
      if (isEn) return active ? `Writing ${file}` : `Wrote ${file}`;
      return active ? `正在写入 ${file}` : `已写入 ${file}`;
    }
  }

  const canonicalSearch = canonicalSearchToolName(name);
  if (canonicalSearch === "web_search") {
    const q = clipText(String(args.query ?? args.q ?? ""), 52);
    if (q) {
      if (isEn) return active ? `Searching ${q}` : `Searched ${q}`;
      return active ? `正在搜索 ${q}` : `已搜索 ${q}`;
    }
  }

  if (canonicalSearch === "knowledge_search") {
    const q = clipText(String(args.query ?? args.q ?? ""), 52);
    if (isEn) {
      return q
        ? active ? `Searching KB ${q}` : `Searched KB ${q}`
        : active ? "Searching knowledge base" : "Searched knowledge base";
    }
    return q
      ? active ? `正在检索知识库 ${q}` : `已检索知识库 ${q}`
      : active ? "正在检索知识库" : "已检索知识库";
  }

  if (canonicalSearch === "web_fetch") {
    const target = shortHostOrUrl(String(args.url ?? ""));
    if (target) {
      if (isEn) return active ? `Visiting ${target}` : `Visited ${target}`;
      return active ? `正在访问 ${target}` : `已访问 ${target}`;
    }
  }

  return fallbackTitle;
}

/**
 * Uses the larger of summed tool/reasoning elapsed seconds and wall-clock span
 * across turn message timestamps so missing `toolElapsedSec` fields do not
 * under-report real task duration.
 */
export function resolveTurnDurationSec(
  workMessages: Message[],
  tools: Message[],
  reasoningSeconds = 0,
): number {
  const summed = summarizeProcessDurationSec(tools, reasoningSeconds);
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (const msg of workMessages) {
    const ts = Number(msg.timestamp);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    if (ts < minTs) minTs = ts;
    if (ts > maxTs) maxTs = ts;
    count += 1;
  }
  const wallClock =
    count >= 2 && maxTs - minTs >= 1000 ? Math.floor((maxTs - minTs) / 1000) : 0;
  return Math.max(summed, wallClock);
}

/**
 * Determines whether a command/tool output payload is large enough to fold
 * behind a bottom fade mask and full-width expand bar by default.
 */
export function shouldAutoCollapseOutput(
  text: string,
  maxLines = 6,
  maxChars = 320,
): boolean {
  const raw = String(text ?? "");
  if (!raw) return false;
  if (raw.length > maxChars) return true;
  const lineCount = raw.split(/\r\n|\r|\n/).length;
  return lineCount > maxLines;
}
