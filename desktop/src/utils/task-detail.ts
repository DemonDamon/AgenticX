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

export type TaskDetailSource = "work_item" | "flow_run" | "graph_run" | "chat_session";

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
      return "图任务";
    case "chat_session":
      return "聊天任务";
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
