/**
 * 任务详情引用（TaskDetailRef）：项目概览统一任务行（UnifiedTaskRow）的
 * 驼峰快照，供右侧工作台任务详情与「添加到对话」引用正文共用。
 *
 * 这里不 import `components/teams/api` 的实体类型：`taskRefFromRow` 只依赖
 * 行字段形状（本地结构型参数类型 `TaskDetailRowLike`），避免 utils 反向
 * 依赖组件层类型在 store 引入本模块时形成循环。
 *
 * Author: Damon Li
 */

export type TaskDetailSource =
  | "work_item"
  | "flow_run"
  | "graph_run"
  | "chat_session"
  | "expert_session";

export type TaskDetailStatus = "in_progress" | "review" | "done" | "stopped";

export type TaskDetailRef = {
  source: TaskDetailSource;
  id: string;
  title: string;
  status: TaskDetailStatus;
  rawStatus: string;
  ownerKind: string;
  ownerId: string;
  ownerName: string;
  initiatorName: string;
  groupId: string;
  groupName: string;
  groupKind: string;
  sessionId: string;
  artifactPaths: string[];
  createdAtTs: number;
  updatedAtTs: number;
};

/** `UnifiedTaskRow` 的蛇形字段形状（全部可选，缺省在映射时补齐）。 */
export type TaskDetailRowLike = {
  source?: string;
  id?: string;
  title?: string;
  status?: string;
  raw_status?: string;
  owner_kind?: string;
  owner_id?: string;
  owner_name?: string;
  initiator_name?: string;
  group_id?: string;
  group_name?: string;
  group_kind?: string;
  session_id?: string;
  artifact_paths?: string[] | null;
  created_at_ts?: number;
  updated_at_ts?: number;
};

function str(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** 统一任务行 → 任务详情引用：蛇形转驼峰，数组缺省 `[]`、字符串缺省 `""`。 */
export function taskRefFromRow(row: TaskDetailRowLike): TaskDetailRef {
  const source = str(row?.source) as TaskDetailSource;
  const status = str(row?.status) as TaskDetailStatus;
  return {
    source: source || "chat_session",
    id: str(row?.id),
    title: str(row?.title),
    status: status || "review",
    rawStatus: str(row?.raw_status),
    ownerKind: str(row?.owner_kind),
    ownerId: str(row?.owner_id),
    ownerName: str(row?.owner_name),
    initiatorName: str(row?.initiator_name),
    groupId: str(row?.group_id),
    groupName: str(row?.group_name),
    groupKind: str(row?.group_kind),
    sessionId: str(row?.session_id),
    artifactPaths: Array.isArray(row?.artifact_paths)
      ? row.artifact_paths.filter((p) => typeof p === "string" && p.length > 0)
      : [],
    createdAtTs: num(row?.created_at_ts),
    updatedAtTs: num(row?.updated_at_ts),
  };
}

function taskSourceLabel(source: TaskDetailSource): string {
  switch (source) {
    case "work_item":
      return "正式事项";
    case "flow_run":
      return "Flow 运行";
    case "graph_run":
      return "图运行";
    case "chat_session":
      return "聊天任务";
    case "expert_session":
      return "专家会话";
    default: {
      const exhaustive: never = source;
      void exhaustive;
      return "";
    }
  }
}

/**
 * 「添加到对话」引用正文：行序固定为标题 / 来源 / 状态 / 负责人 /
 * 会话（有才加）/ 产物（有才加），拼成多行纯文本供引用芯片注入。
 */
export function buildTaskQuoteBody(ref: TaskDetailRef): string {
  const lines: string[] = [`任务：${ref.title}`];
  const sourceLabel = taskSourceLabel(ref.source);
  if (sourceLabel) {
    lines.push(`来源：${sourceLabel}`);
  }
  lines.push(`状态：${ref.status}`);
  lines.push(`负责人：${ref.ownerName || ref.ownerId || "-"}`);
  if (ref.sessionId) {
    lines.push(`会话：${ref.sessionId}`);
  }
  if (ref.artifactPaths.length > 0) {
    lines.push(`产物：${ref.artifactPaths.join("、")}`);
  }
  return lines.join("\n");
}

/** 任务状态 → 干净中文标签（绝不回显后端原始状态字符串）。 */
export function formatTaskStatusLabel(status: TaskDetailStatus): string {
  switch (status) {
    case "in_progress":
      return "进行中";
    case "review":
      return "待确认";
    case "done":
      return "已完成";
    case "stopped":
      return "已停止";
    default: {
      const exhaustive: never = status;
      void exhaustive;
      return "";
    }
  }
}

/** 耗时毫秒 → 短文本：<1s 为空，<1m 为秒数，否则 `Xm Ys`。 */
export function formatTaskElapsed(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 1000) return "";
  if (elapsedMs < 60_000) return `${Math.round(elapsedMs / 1000)}s`;
  const sec = Math.floor(elapsedMs / 1000);
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

/** 剥离 `<think>...</think>` 思考块（含多行与未闭合前导块），trim 后返回。 */
export function stripThinkBlocks(text: string): string {
  if (typeof text !== "string" || !text) return "";
  let out = text.replace(/<think\b[^>]*>[\s\S]*?<\/think\s*>/gi, "");
  const trimmed = out.trimStart();
  if (/^<think\b[^>]*>/i.test(trimmed)) {
    // 未闭合的前导思考块：其后内容同属未完成思考，一并去掉。
    return "";
  }
  out = trimmed;
  return out.trim();
}

export type TaskTranscript = {
  instruction: string;
  instructionAt?: number;
  deliverable: string;
  deliverableAt?: number;
  steps: string[];
  elapsedMs: number;
};

function messageText(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === "string") parts.push(part);
      else if (part && typeof part === "object") {
        const record = part as Record<string, unknown>;
        const partText = record.text ?? record.content;
        if (typeof partText === "string") parts.push(partText);
      }
    }
    return parts.join("");
  }
  return "";
}

/** 数字时间戳归一为毫秒：>1e11 视为毫秒，否则视为秒并 *1000。 */
function messageTimestampMs(message: Record<string, unknown>): number | undefined {
  const raw =
    message.timestamp ?? message.ts ?? message.created_at_ts ?? message.created_at;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n > 1e11 ? n : n * 1000;
}

type GraphNodeLike = Record<string, unknown>;

function graphNodeList(graphRun: Record<string, unknown> | null | undefined): GraphNodeLike[] {
  if (!graphRun || typeof graphRun !== "object") return [];
  const run =
    graphRun.run && typeof graphRun.run === "object" && !Array.isArray(graphRun.run)
      ? (graphRun.run as Record<string, unknown>)
      : graphRun;
  const nodes = run.nodes;
  if (Array.isArray(nodes)) {
    return nodes.filter(
      (node): node is GraphNodeLike =>
        !!node && typeof node === "object" && !Array.isArray(node),
    );
  }
  if (nodes && typeof nodes === "object") {
    return Object.entries(nodes as Record<string, unknown>)
      .filter(([, v]) => !!v && typeof v === "object" && !Array.isArray(v))
      .map(([id, v]) => ({ id, ...(v as GraphNodeLike) }));
  }
  return [];
}

function graphTaskText(nodes: readonly GraphNodeLike[]): string {
  for (const node of nodes) {
    if (String(node.kind ?? "").trim() !== "task") continue;
    const candidates = [
      node.task_text,
      node.taskText,
      (node.meta as Record<string, unknown> | undefined)?.task_text,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
  }
  return "";
}

function graphSteps(nodes: readonly GraphNodeLike[]): string[] {
  const steps: string[] = [];
  for (const node of nodes) {
    const label =
      (typeof node.label === "string" && node.label.trim()) ||
      (typeof node.name === "string" && node.name.trim()) ||
      (typeof node.id === "string" && node.id.trim()) ||
      "";
    if (!label) continue;
    const status = typeof node.status === "string" ? node.status.trim() : "";
    steps.push(status ? `${label} · ${status}` : label);
  }
  return steps;
}

function toolStepSummaries(messages: readonly Record<string, unknown>[]): string[] {
  const steps: string[] = [];
  for (const message of messages) {
    const role = typeof message.role === "string" ? message.role : "";
    const toolName =
      (typeof message.tool_name === "string" && message.tool_name) ||
      (typeof message.toolName === "string" && message.toolName) ||
      (typeof message.name === "string" && role === "tool" ? message.name : "") ||
      "";
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : null;
    if (role === "tool") {
      const text = stripThinkBlocks(messageText(message)).replace(/\s+/g, " ").trim();
      const label = toolName || "工具调用";
      steps.push(text ? `${label}：${text.slice(0, 80)}` : label);
      continue;
    }
    if (toolCalls && toolCalls.length > 0) {
      for (const call of toolCalls) {
        if (!call || typeof call !== "object") continue;
        const record = call as Record<string, unknown>;
        const fn = record.function as Record<string, unknown> | undefined;
        const name =
          (typeof fn?.name === "string" && fn.name) ||
          (typeof record.name === "string" && record.name) ||
          toolName;
        if (name) steps.push(`调用工具：${name}`);
      }
    } else if (toolName && (role === "assistant" || role === "user")) {
      steps.push(`调用工具：${toolName}`);
    }
  }
  return steps;
}

const PURE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PURE_STATUS_RE =
  /^(状态[:：]?\s*)?(in_progress|review|done|stopped|open|running|submitted|paused|accepted)$/i;

function usefulFallback(lines: readonly string[] | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of lines ?? []) {
    const line = typeof raw === "string" ? raw.trim() : "";
    if (!line || seen.has(line)) continue;
    if (PURE_UUID_RE.test(line)) continue;
    if (PURE_STATUS_RE.test(line)) continue;
    if (/^会话[:：]?\s*\S+$/.test(line) && PURE_UUID_RE.test(line.replace(/^会话[:：]?\s*/, ""))) {
      continue;
    }
    seen.add(line);
    out.push(line);
  }
  return out;
}

/**
 * 从会话消息（及可选图运行）提取任务执行转录：任务指令、最终助手产出正文
 * （剥离思考块）、执行步骤与耗时。纯函数，不发请求。
 */
export function extractTaskTranscript(args: {
  messages: ReadonlyArray<Record<string, unknown>>;
  ref: TaskDetailRef;
  graphRun?: Record<string, unknown> | null;
  fallbackEvidence?: readonly string[];
}): TaskTranscript {
  const messages = (args.messages ?? []).filter(
    (m) => !!m && typeof m === "object" && !Array.isArray(m),
  ) as Record<string, unknown>[];
  const { ref } = args;
  const nodes = graphNodeList(args.graphRun ?? null);

  // 指令消息定位（图 task_text 优先时仍用它锚定时间与产出范围）。
  const titleNeedle = (ref.title || "").slice(0, 12);
  let instructionIndex = -1;
  if (titleNeedle) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg.role === "user" && messageText(msg).includes(titleNeedle)) {
        instructionIndex = i;
        break;
      }
    }
  }
  if (instructionIndex < 0) {
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      if (msg.role === "user" && messageText(msg).trim()) {
        instructionIndex = i;
        break;
      }
    }
  }

  const graphInstruction = graphTaskText(nodes);
  const instructionFromMessage =
    instructionIndex >= 0 ? messageText(messages[instructionIndex]).trim() : "";
  const instruction = stripThinkBlocks(graphInstruction || instructionFromMessage);
  const instructionAt =
    instructionIndex >= 0 ? messageTimestampMs(messages[instructionIndex]) : undefined;

  // 产出正文：指令之后优先匹配负责专家，最后一条非空可见助手消息。
  const startIndex = instructionIndex >= 0 ? instructionIndex + 1 : 0;
  const ownerId = (ref.ownerId || "").trim();
  const ownerName = (ref.ownerName || "").trim();
  let deliverableIndex = -1;
  let deliverable = "";
  for (let i = messages.length - 1; i >= startIndex; i--) {
    const msg = messages[i];
    if (msg.role !== "assistant") continue;
    const agentId = String(msg.agent_id ?? msg.agentId ?? "").trim();
    const avatarName = String(msg.avatar_name ?? msg.avatarName ?? "").trim();
    const matchesOwner =
      (!!ownerId && agentId === ownerId) || (!!ownerName && avatarName === ownerName);
    if (!matchesOwner) continue;
    const text = stripThinkBlocks(messageText(msg));
    if (!text) continue;
    deliverableIndex = i;
    deliverable = text;
    break;
  }
  if (deliverableIndex < 0) {
    for (let i = messages.length - 1; i >= startIndex; i--) {
      const msg = messages[i];
      if (msg.role !== "assistant") continue;
      const text = stripThinkBlocks(messageText(msg));
      if (!text) continue;
      deliverableIndex = i;
      deliverable = text;
      break;
    }
  }
  const deliverableAt =
    deliverableIndex >= 0 ? messageTimestampMs(messages[deliverableIndex]) : undefined;

  // 步骤：图节点在前、工具调用摘要在后，去重并截断 20 条。
  const seen = new Set<string>();
  const collected: string[] = [];
  for (const step of [...graphSteps(nodes), ...toolStepSummaries(messages)]) {
    const line = step.trim();
    if (!line || seen.has(line)) continue;
    seen.add(line);
    collected.push(line);
    if (collected.length >= 20) break;
  }
  const steps = collected.length > 0 ? collected : usefulFallback(args.fallbackEvidence);

  const elapsedMs =
    instructionAt != null &&
    deliverableAt != null &&
    deliverableAt > instructionAt &&
    instruction
      ? deliverableAt - instructionAt
      : 0;

  return {
    instruction,
    ...(instructionAt != null ? { instructionAt } : {}),
    deliverable,
    ...(deliverableAt != null ? { deliverableAt } : {}),
    steps,
    elapsedMs,
  };
}
