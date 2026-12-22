/**
 * TaskDetailRef 映射与引用正文纯函数测试（FR-1 / FR-2）。
 *
 * Author: Damon Li
 */

import { describe, expect, it } from "vitest";
import {
  buildTaskQuoteBody,
  taskRefFromRow,
  type TaskDetailRef,
  type TaskDetailRowLike,
} from "./task-detail";

function makeRef(overrides: Partial<TaskDetailRef> = {}): TaskDetailRef {
  return {
    source: "work_item",
    id: "wi-1",
    title: "完成接口文档",
    status: "review",
    rawStatus: "submitted",
    ownerKind: "avatar",
    ownerId: "avatar-a",
    ownerName: "成员A",
    initiatorName: "我",
    groupId: "group-1",
    groupName: "方案讨论组",
    groupKind: "sub",
    sessionId: "session-1",
    artifactPaths: ["/tmp/report.md"],
    createdAtTs: 1,
    updatedAtTs: 2,
    ...overrides,
  };
}

describe("taskRefFromRow", () => {
  it("蛇形字段逐一映射为驼峰引用（含产物路径）", () => {
    const row: TaskDetailRowLike = {
      source: "graph_run",
      id: "gr-1",
      title: "图任务标题",
      status: "in_progress",
      raw_status: "running",
      owner_kind: "avatar",
      owner_id: "avatar-b",
      owner_name: "成员B",
      initiator_name: "Machi",
      group_id: "group-9",
      group_name: "交付组",
      group_kind: "main",
      session_id: "sess-9",
      artifact_paths: ["/tmp/a.txt", "/tmp/b.txt"],
      created_at_ts: 10,
      updated_at_ts: 20,
    };
    expect(taskRefFromRow(row)).toEqual({
      source: "graph_run",
      id: "gr-1",
      title: "图任务标题",
      status: "in_progress",
      rawStatus: "running",
      ownerKind: "avatar",
      ownerId: "avatar-b",
      ownerName: "成员B",
      initiatorName: "Machi",
      groupId: "group-9",
      groupName: "交付组",
      groupKind: "main",
      sessionId: "sess-9",
      artifactPaths: ["/tmp/a.txt", "/tmp/b.txt"],
      createdAtTs: 10,
      updatedAtTs: 20,
    });
  });

  it("缺省字段补齐：字符串为空串、数组为空数组、时间戳为 0", () => {
    const ref = taskRefFromRow({});
    expect(ref.id).toBe("");
    expect(ref.title).toBe("");
    expect(ref.rawStatus).toBe("");
    expect(ref.ownerId).toBe("");
    expect(ref.sessionId).toBe("");
    expect(ref.artifactPaths).toEqual([]);
    expect(ref.createdAtTs).toBe(0);
    expect(ref.updatedAtTs).toBe(0);
    expect(taskRefFromRow({ artifact_paths: null }).artifactPaths).toEqual([]);
  });
});

describe("buildTaskQuoteBody", () => {
  it("含标题 / 来源 / 状态 / 负责人 / 会话 / 产物六行，顺序固定", () => {
    const body = buildTaskQuoteBody(
      makeRef({ artifactPaths: ["/tmp/report.md", "/tmp/notes.txt"] }),
    );
    expect(body.split("\n")).toEqual([
      "任务：完成接口文档",
      "来源：正式事项",
      "状态：review",
      "负责人：成员A",
      "会话：session-1",
      "产物：/tmp/report.md、/tmp/notes.txt",
    ]);
  });

  it("无会话时不出现会话行；负责人缺名回落 ownerId，再缺回落 -", () => {
    const noSession = buildTaskQuoteBody(makeRef({ sessionId: "", ownerName: "" }));
    expect(noSession).not.toContain("会话：");
    expect(noSession).toContain("负责人：avatar-a");
    const noOwner = buildTaskQuoteBody(makeRef({ ownerName: "", ownerId: "" }));
    expect(noOwner).toContain("负责人：-");
  });

  it("四种来源映射齐全，未知来源不加映射行", () => {
    expect(buildTaskQuoteBody(makeRef({ source: "flow_run" }))).toContain("来源：Flow 运行");
    expect(buildTaskQuoteBody(makeRef({ source: "graph_run" }))).toContain("来源：图任务");
    expect(buildTaskQuoteBody(makeRef({ source: "chat_session" }))).toContain("来源：聊天任务");
    const unknown = buildTaskQuoteBody(
      makeRef({ source: "mystery" as TaskDetailRef["source"] }),
    );
    expect(unknown).not.toContain("来源：");
    expect(unknown.startsWith("任务：完成接口文档\n状态：")).toBe(true);
  });
});
