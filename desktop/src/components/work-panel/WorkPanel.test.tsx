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
import {
  buildSessionTaskRows,
  collectPanelArtifactPaths,
  filterPanelTasks,
} from "./panel-task-feed";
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

describe("buildSessionTaskRows", () => {
  const graphDetail = (overrides: Record<string, unknown> = {}) => ({
    run: {
      run_id: "gr-1",
      session_id: "session-1",
      status: "running",
      meta: {},
      nodes: {
        n1: { id: "n1", kind: "task", label: "【任务名称】写周报【其它】", status: "running" },
      },
      ...overrides,
    },
  });

  it("图运行详情：标题解析【任务名称】前缀，运行中节点映射 in_progress", () => {
    const rows = buildSessionTaskRows({ graphRuns: [graphDetail()], subAgents: [], todo: null });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: "graph:gr-1",
      kind: "graph",
      title: "写周报",
      status: "in_progress",
      sessionId: "session-1",
      graphRunId: "gr-1",
      artifactPaths: [],
    });
  });

  it("图运行接受直接 run dict（无 run 包裹）且终态映射 done/stopped", () => {
    const done = buildSessionTaskRows({
      graphRuns: [
        {
          run_id: "gr-2",
          session_id: "session-1",
          status: "succeeded",
          nodes: [{ id: "n1", kind: "task", label: "已完成任务", status: "done" }],
        },
      ],
      subAgents: [],
      todo: null,
    });
    expect(done[0]).toMatchObject({ title: "已完成任务", status: "done" });

    const stopped = buildSessionTaskRows({
      graphRuns: [graphDetail({ run_id: "gr-3", status: "failed" })],
      subAgents: [],
      todo: null,
    });
    expect(stopped[0]?.status).toBe("stopped");

    const review = buildSessionTaskRows({
      graphRuns: [
        graphDetail({
          run_id: "gr-4",
          status: "open",
          nodes: { n1: { id: "n1", kind: "task", label: "待验收任务", status: "ready" } },
        }),
      ],
      subAgents: [],
      todo: null,
    });
    expect(review[0]?.status).toBe("review");
  });

  it("投影图被过滤：ephemeral / presence 来源 / 无 task 节点均不成行", () => {
    const rows = buildSessionTaskRows({
      graphRuns: [
        graphDetail({ run_id: "gr-eph", meta: { ephemeral: true } }),
        graphDetail({ run_id: "gr-pres", meta: { source: "presence" } }),
        graphDetail({
          run_id: "gr-notask",
          nodes: { a1: { id: "a1", kind: "agent", label: "成员", status: "running" } },
        }),
      ],
      subAgents: [],
      todo: null,
    });
    expect(rows).toEqual([]);
  });

  it("无图无委派时 todo 不单独成行（纯文本问答无行）", () => {
    const rows = buildSessionTaskRows({
      graphRuns: [],
      subAgents: [],
      todo: {
        items: [{ content: "回复用户问题", status: "in_progress" }],
        total: 1,
        completed: 0,
      },
    });
    expect(rows).toEqual([]);
  });

  it("子智能体行：标题取 task、状态映射、产物取 outputFiles", () => {
    const rows = buildSessionTaskRows({
      graphRuns: [],
      subAgents: [
        {
          id: "sa-1",
          name: "成员A",
          task: "整理会议材料",
          status: "awaiting_confirm",
          sessionId: "session-1",
          avatarSessionId: "session-avatar",
          outputFiles: ["/tmp/material.md"],
        },
        {
          id: "sa-2",
          name: "成员B",
          task: "跑数据",
          status: "completed",
          sessionId: "session-1",
        },
        { id: "sa-3", name: "成员C", status: "mystery" },
      ],
      todo: null,
    });
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      key: "subagent:sa-1",
      kind: "subagent",
      title: "整理会议材料",
      status: "review",
      ownerName: "成员A",
      sessionId: "session-avatar",
      artifactPaths: ["/tmp/material.md"],
    });
    expect(rows[1]).toMatchObject({ title: "跑数据", status: "done" });
    expect(rows[2]).toMatchObject({ title: "成员C", status: "in_progress" });
  });

  it("无 task 无 name 的委派回落「子任务」标题", () => {
    const rows = buildSessionTaskRows({
      graphRuns: [],
      subAgents: [{ id: "sa-x", status: "running" }],
      todo: null,
    });
    expect(rows[0]?.title).toBe("子任务");
  });

  it("有委派时 todo 汇总行出现：标题取首个 in_progress 项，全部完成映射 done", () => {
    const subAgents = [{ id: "sa-1", name: "成员A", task: "整理材料", status: "running" }];
    const running = buildSessionTaskRows({
      graphRuns: [],
      subAgents,
      todo: {
        items: [
          { content: "已完成项", status: "completed" },
          { content: "进行中项", status: "in_progress" },
        ],
        total: 2,
        completed: 1,
      },
    });
    const todoRow = running.find((row) => row.kind === "todo");
    expect(todoRow).toMatchObject({
      key: "todo:summary",
      title: "进行中项",
      status: "in_progress",
    });

    const done = buildSessionTaskRows({
      graphRuns: [],
      subAgents,
      todo: {
        items: [{ content: "唯一项", status: "completed" }],
        total: 1,
        completed: 1,
      },
    });
    expect(done.find((row) => row.kind === "todo")).toMatchObject({
      title: "唯一项",
      status: "done",
    });
  });
});
