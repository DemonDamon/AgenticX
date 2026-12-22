/**
 * POV-03「最近任务」分区口径测试。
 *
 * WorkPanel 组件本身传递依赖过重（Electron / 子智能体 / 终端等），在 jsdom 下
 * 硬渲染整棵树成本高且易爆栈；这里只 import 纯函数模块 `panel-task-feed.ts`
 * 与 `summary-sections.ts` 做筛选 / 合并 / 展开口径断言，WorkPanel 本体只在
 * 类型编译（`npx tsc --noEmit`）与 `vite build` 层验证。
 *
 * Author: Damon Li
 */

import { describe, expect, it } from "vitest";
import type { TeamOverview, UnifiedTaskRow } from "../teams/api";
import { collectPanelArtifactPaths, filterPanelTasks } from "./panel-task-feed";
import {
  COLLAPSED_SUMMARY_SECTIONS,
  contentDrivenOpenSections,
} from "./summary-sections";

function makeRow(overrides: Partial<UnifiedTaskRow> = {}): UnifiedTaskRow {
  return {
    kind: "task",
    source: "chat_session",
    id: "row-1",
    title: "测试任务",
    status: "in_progress",
    raw_status: "running",
    initiator_kind: "human",
    initiator_id: "local-owner",
    initiator_name: "我",
    owner_kind: "avatar",
    owner_id: "avatar-a",
    owner_name: "成员A",
    group_id: "group-1",
    group_name: "讨论组",
    group_kind: "sub",
    session_id: "session-1",
    created_at_ts: 1,
    updated_at_ts: 2,
    artifact_paths: [],
    source_preview: "",
    ...overrides,
  };
}

function makeOverview(overrides: Partial<TeamOverview> = {}): TeamOverview {
  return {
    ok: true,
    team: { id: "team-1", name: "项目", description: "", norms: "", group_id: "group-0", scope: "local" },
    groups: [],
    tasks: [],
    running_tasks: [],
    recent_artifacts: [],
    stats: {
      member_count: 0,
      group_count: 0,
      task_count: 0,
      in_progress_count: 0,
      review_count: 0,
      done_count: 0,
      artifact_count: 0,
    },
    degraded: [],
    ...overrides,
  };
}

describe("filterPanelTasks", () => {
  const chatRow = makeRow({ id: "chat-1", title: "讨论组运行中任务" });
  const mineRow = makeRow({
    id: "wi-1",
    source: "work_item",
    initiator_kind: "human",
    title: "我发起的正式事项",
  });
  const agentRow = makeRow({
    id: "chat-2",
    initiator_kind: "agent",
    initiator_name: "成员A",
    title: "成员自发任务",
  });
  const otherGroupRow = makeRow({ id: "other-1", group_id: "group-2" });
  const tasks = [chatRow, mineRow, agentRow, otherGroupRow];

  it("默认「全部」只展示当前群两行（含运行中聊天任务）", () => {
    const rows = filterPanelTasks(tasks, "group-1", "all");
    expect(rows.map((r) => r.id)).toEqual(["chat-1", "wi-1", "chat-2"]);
  });

  it("切到「由我发起」后只剩 initiator_kind === human 的行", () => {
    const rows = filterPanelTasks(tasks, "group-1", "mine");
    expect(rows.map((r) => r.id)).toEqual(["chat-1", "wi-1"]);
  });

  it("groupId 为空返回空列表", () => {
    expect(filterPanelTasks(tasks, "", "all")).toEqual([]);
    expect(filterPanelTasks(tasks, "", "mine")).toEqual([]);
  });

  it("空输入返回空列表", () => {
    expect(filterPanelTasks([], "group-1", "all")).toEqual([]);
  });
});

describe("collectPanelArtifactPaths", () => {
  it("合并当前会话概览产物与本群正式事项产物并按序去重", () => {
    const overview = makeOverview({
      recent_artifacts: [
        {
          artifact_id: "a1",
          path: "/tmp/report.md",
          title: "报告",
          mime: "text/markdown",
          source_kind: "work_item",
          source_run: "",
          source_member: "",
          source_session: "session-1",
          created_at_ts: 3,
        },
        {
          artifact_id: "a2",
          path: "/tmp/other-session.md",
          title: "别的会话",
          mime: "text/markdown",
          source_kind: "work_item",
          source_run: "",
          source_member: "",
          source_session: "session-2",
          created_at_ts: 4,
        },
      ],
      tasks: [
        makeRow({
          id: "wi-1",
          source: "work_item",
          group_id: "group-1",
          artifact_paths: ["/tmp/report.md", "/tmp/notes.txt"],
        }),
        makeRow({
          id: "chat-1",
          source: "chat_session",
          group_id: "group-1",
          artifact_paths: ["/tmp/should-not-appear.txt"],
        }),
        makeRow({
          id: "wi-2",
          source: "work_item",
          group_id: "group-2",
          artifact_paths: ["/tmp/other-group.txt"],
        }),
      ],
    });
    expect(
      collectPanelArtifactPaths({ overview, groupId: "group-1", sessionId: "session-1" }),
    ).toEqual(["/tmp/report.md", "/tmp/notes.txt"]);
  });

  it("overview 为 null 或无匹配时返回空列表（不报错）", () => {
    expect(collectPanelArtifactPaths({ overview: null, groupId: "group-1", sessionId: "s" })).toEqual([]);
    expect(
      collectPanelArtifactPaths({ overview: makeOverview(), groupId: "group-1", sessionId: "s" }),
    ).toEqual([]);
  });
});

describe("summary-sections recentTasks", () => {
  it("contentDrivenOpenSections 把 recentTasks 写进返回对象", () => {
    const open = contentDrivenOpenSections({
      todo: false,
      workitems: false,
      recentTasks: true,
      artifacts: false,
      changes: false,
      scratch: false,
      spawns: false,
      refs: false,
      members: false,
    });
    expect(open.recentTasks).toBe(true);
  });

  it("折叠基线包含 recentTasks 且默认收起", () => {
    expect(COLLAPSED_SUMMARY_SECTIONS.recentTasks).toBe(false);
  });
});
