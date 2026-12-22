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
