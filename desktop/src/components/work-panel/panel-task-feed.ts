/**
 * WorkPanel「最近任务」分区纯函数：按当前群与发起范围过滤统一任务行，
 * 并把项目概览的最近产物合并成面板产物路径集合。零 React 依赖，供渲染与单测共用。
 *
 * Author: Damon Li
 */

import type { TeamOverview, UnifiedTaskRow } from "../teams/api";

export type PanelTaskScope = "mine" | "all";

/**
 * 本群最近任务：先按 `group_id` 收窄到当前群；「由我发起」再要求
 * `initiator_kind === "human"`。`groupId` 为空返回 `[]`。
 */
export function filterPanelTasks(
  tasks: UnifiedTaskRow[],
  groupId: string,
  scope: PanelTaskScope,
): UnifiedTaskRow[] {
  if (!groupId) return [];
  return (tasks ?? []).filter((row) => {
    if (row.group_id !== groupId) return false;
    if (scope === "mine") return row.initiator_kind === "human";
    return true;
  });
}

/**
 * 面板产物路径：先取概览 `recent_artifacts` 中来源会话为当前会话的路径，
 * 再补本群正式事项行（`source === "work_item"`）的 `artifact_paths`，
 * 按出现顺序去重返回。
 */
export function collectPanelArtifactPaths(args: {
  overview: TeamOverview | null;
  groupId: string;
  sessionId: string;
}): string[] {
  const { overview, groupId, sessionId } = args;
  if (!overview) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  const push = (path: string) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    paths.push(path);
  };
  for (const artifact of overview.recent_artifacts ?? []) {
    if (artifact.source_session === sessionId) push(artifact.path);
  }
  for (const task of overview.tasks ?? []) {
    if (task.source !== "work_item" || task.group_id !== groupId) continue;
    for (const path of task.artifact_paths ?? []) push(path);
  }
  return paths;
}

export type PanelSessionTaskStatus = "in_progress" | "review" | "done" | "stopped";

/** 「本会话任务」分区行：图运行 / 子智能体委派 / 待办汇总统一形状。 */
export type PanelSessionTaskRow = {
  key: string;
  kind: "graph" | "subagent" | "todo";
  title: string;
  status: PanelSessionTaskStatus;
  ownerName?: string;
  sessionId: string;
  graphRunId?: string;
  artifactPaths: string[];
};

const GRAPH_DONE_STATUSES = new Set(["succeeded", "completed", "done", "closed"]);
const GRAPH_STOPPED_STATUSES = new Set(["failed", "cancelled", "returned"]);
const GRAPH_RUNNING_NODE_STATUSES = new Set(["running", "in_progress"]);
const TASK_NAME_MARKER = "【任务名称】";
const TITLE_MAX_LENGTH = 80;

type GraphNodeLike = {
  id?: unknown;
  kind?: unknown;
  label?: unknown;
  status?: unknown;
  agent_id?: unknown;
  artifact_paths?: unknown;
  meta?: unknown;
};

/** 图详情接口返回 `{ run }` 或直接 run dict 两种形状都接受，取内层 run。 */
function unwrapGraphRun(raw: any): any | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.run && typeof raw.run === "object" && !Array.isArray(raw.run)) return raw.run;
  return raw;
}

function graphNodeList(run: any): GraphNodeLike[] {
  const nodes = run?.nodes;
  if (Array.isArray(nodes)) return nodes;
  if (nodes && typeof nodes === "object") {
    return Object.entries(nodes as Record<string, unknown>).map(([id, node]) => {
      const record = (node ?? {}) as GraphNodeLike;
      return { ...record, id: record.id ?? id };
    });
  }
  return [];
}

/** 标题与后端任务归一一致：`【任务名称】` 前缀只留名称，截断 80 字。 */
function cleanGraphTitle(label: unknown): string {
  let text = typeof label === "string" ? label : label == null ? "" : String(label);
  const markerAt = text.indexOf(TASK_NAME_MARKER);
  if (markerAt >= 0) {
    let rest = text.slice(markerAt + TASK_NAME_MARKER.length);
    let cut = rest.length;
    for (const stop of ["\n", "【"]) {
      const at = rest.indexOf(stop);
      if (at >= 0) cut = Math.min(cut, at);
    }
    text = rest.slice(0, cut);
  } else {
    text = text.split("\n", 1)[0] ?? "";
  }
  text = text.replace(/^[\s:：、\-·]+/, "").trim();
  return text.slice(0, TITLE_MAX_LENGTH);
}

function graphRowStatus(run: any, taskNodes: GraphNodeLike[]): PanelSessionTaskStatus {
  const rawStatus = String(run?.status ?? "").trim();
  if (GRAPH_DONE_STATUSES.has(rawStatus)) return "done";
  if (GRAPH_STOPPED_STATUSES.has(rawStatus)) return "stopped";
  if (
    taskNodes.some((node) =>
      GRAPH_RUNNING_NODE_STATUSES.has(String(node?.status ?? "").trim()),
    )
  ) {
    return "in_progress";
  }
  return "review";
}

function graphRowArtifactPaths(taskNodes: GraphNodeLike[]): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const push = (value: unknown) => {
    if (typeof value !== "string" || !value || seen.has(value)) return;
    seen.add(value);
    paths.push(value);
  };
  for (const node of taskNodes) {
    if (Array.isArray(node?.artifact_paths)) {
      for (const path of node.artifact_paths) push(path);
    }
    const meta = node?.meta as { artifact_paths?: unknown } | null | undefined;
    if (meta && Array.isArray(meta.artifact_paths)) {
      for (const path of meta.artifact_paths) push(path);
    }
  }
  return paths;
}

function graphTaskRows(graphRuns: readonly any[]): PanelSessionTaskRow[] {
  const rows: PanelSessionTaskRow[] = [];
  (graphRuns ?? []).forEach((raw, index) => {
    const run = unwrapGraphRun(raw);
    if (!run) return;
    const meta =
      run.meta && typeof run.meta === "object" && !Array.isArray(run.meta) ? run.meta : {};
    if (meta.ephemeral) return;
    if (String(meta.source ?? "").trim() === "presence") return;
    const taskNodes = graphNodeList(run).filter(
      (node) => String(node?.kind ?? "").trim() === "task",
    );
    if (taskNodes.length === 0) return;
    const graphRunId = String(run.run_id ?? run.id ?? "").trim();
    const title = cleanGraphTitle(taskNodes[0]?.label) || "图任务";
    rows.push({
      key: `graph:${graphRunId || `index-${index}`}`,
      kind: "graph",
      title,
      status: graphRowStatus(run, taskNodes),
      sessionId: String(run.session_id ?? "").trim(),
      graphRunId: graphRunId || undefined,
      artifactPaths: graphRowArtifactPaths(taskNodes),
    });
  });
  return rows;
}

function subAgentRowStatus(status: unknown): PanelSessionTaskStatus {
  switch (String(status ?? "").trim()) {
    case "running":
    case "pending":
      return "in_progress";
    case "awaiting_confirm":
    case "awaiting_input":
    case "paused":
      return "review";
    case "completed":
    case "done":
      return "done";
    case "failed":
    case "cancelled":
      return "stopped";
    default:
      return "in_progress";
  }
}

function subAgentTaskRows(subAgents: readonly any[]): PanelSessionTaskRow[] {
  const rows: PanelSessionTaskRow[] = [];
  (subAgents ?? []).forEach((agent, index) => {
    if (!agent || typeof agent !== "object") return;
    const task = typeof agent.task === "string" ? agent.task.trim() : "";
    const name = typeof agent.name === "string" ? agent.name.trim() : "";
    const title = (task || name || "子任务").slice(0, TITLE_MAX_LENGTH);
    const artifactPaths: string[] = [];
    if (Array.isArray(agent.outputFiles)) {
      for (const path of agent.outputFiles) {
        if (typeof path === "string" && path) artifactPaths.push(path);
      }
    }
    if (typeof agent.resultFile === "string" && agent.resultFile) {
      artifactPaths.push(agent.resultFile);
    }
    rows.push({
      key: `subagent:${String(agent.id ?? "").trim() || `index-${index}`}`,
      kind: "subagent",
      title,
      status: subAgentRowStatus(agent.status),
      ownerName: name || undefined,
      sessionId: String(agent.avatarSessionId ?? agent.sessionId ?? "").trim(),
      artifactPaths: [...new Set(artifactPaths)],
    });
  });
  return rows;
}

type TodoItemLike = { content?: unknown; status?: unknown };

/** todo 仅在图行或子智能体行至少一行时作为汇总行出现。 */
function todoSummaryRow(
  todo: any,
  hasEvidenceRows: boolean,
): PanelSessionTaskRow | null {
  if (!hasEvidenceRows || !todo || typeof todo !== "object") return null;
  const items: TodoItemLike[] = Array.isArray(todo.items) ? todo.items : [];
  if (items.length === 0) return null;
  const total = typeof todo.total === "number" ? todo.total : items.length;
  const completed =
    typeof todo.completed === "number"
      ? todo.completed
      : items.filter((item) => item?.status === "completed" || item?.status === "done").length;
  const firstInProgress = items.find((item) => item?.status === "in_progress");
  const titleSource = firstInProgress?.content ?? items[0]?.content;
  const title =
    (typeof titleSource === "string" && titleSource.trim()
      ? titleSource.trim()
      : "会话待办"
    ).slice(0, TITLE_MAX_LENGTH);
  let status: PanelSessionTaskStatus = "review";
  if (total > 0 && completed >= total) status = "done";
  else if (firstInProgress) status = "in_progress";
  return {
    key: "todo:summary",
    kind: "todo",
    title,
    status,
    sessionId: "",
    artifactPaths: [],
  };
}

/**
 * 本会话任务行：图运行（过滤投影图）+ 子智能体委派 + 条件待办汇总。
 * 图运行接受详情 dict 形状 `{ run: {...} }` 或直接 run dict。
 */
export function buildSessionTaskRows(args: {
  graphRuns: readonly any[];
  subAgents: readonly any[];
  todo: any;
}): PanelSessionTaskRow[] {
  const graphRows = graphTaskRows(args?.graphRuns ?? []);
  const subRows = subAgentTaskRows(args?.subAgents ?? []);
  const rows = [...graphRows, ...subRows];
  const todoRow = todoSummaryRow(args?.todo, rows.length > 0);
  if (todoRow) rows.push(todoRow);
  return rows;
}
