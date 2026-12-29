/**
 * TaskDetailRef 映射与引用正文纯函数测试（FR-1 / FR-2）。
 *
 * Author: Damon Li
 */

import { describe, expect, it } from "vitest";
import {
  buildTaskQuoteBody,
  extractTaskTranscript,
  formatTaskElapsed,
  formatTaskStatusLabel,
  resolveTaskSenderLabel,
  stripThinkBlocks,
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

  it("五种来源映射齐全，未知来源不加映射行", () => {
    expect(buildTaskQuoteBody(makeRef({ source: "flow_run" }))).toContain("来源：Flow 运行");
    expect(buildTaskQuoteBody(makeRef({ source: "graph_run" }))).toContain("来源：图运行");
    expect(buildTaskQuoteBody(makeRef({ source: "chat_session" }))).toContain("来源：聊天任务");
    expect(buildTaskQuoteBody(makeRef({ source: "expert_session" }))).toContain("来源：专家会话");
    expect(
      taskRefFromRow({ source: "expert_session", id: "ex-1" }).source,
    ).toBe("expert_session");
    const unknown = buildTaskQuoteBody(
      makeRef({ source: "mystery" as TaskDetailRef["source"] }),
    );
    expect(unknown).not.toContain("来源：");
    expect(unknown.startsWith("任务：完成接口文档\n状态：")).toBe(true);
  });
});

describe("formatTaskStatusLabel / formatTaskElapsed", () => {
  it("状态映射为干净中文", () => {
    expect(formatTaskStatusLabel("in_progress")).toBe("进行中");
    expect(formatTaskStatusLabel("review")).toBe("待确认");
    expect(formatTaskStatusLabel("done")).toBe("已完成");
    expect(formatTaskStatusLabel("stopped")).toBe("已中断");
  });

  it("耗时格式：<1s 空、<1m 秒数、>=1m 为 Xm Ys", () => {
    expect(formatTaskElapsed(0)).toBe("");
    expect(formatTaskElapsed(999)).toBe("");
    expect(formatTaskElapsed(1000)).toBe("1s");
    expect(formatTaskElapsed(45_000)).toBe("45s");
    expect(formatTaskElapsed(60_000)).toBe("1m 0s");
    expect(formatTaskElapsed(65_000)).toBe("1m 5s");
    expect(formatTaskElapsed(600_000)).toBe("10m 0s");
  });
});

describe("stripThinkBlocks", () => {
  it("剥离闭合与多行思考块", () => {
    expect(stripThinkBlocks("<think>推理中\n第二行</think>正文")).toBe("正文");
    expect(stripThinkBlocks("前文<think type=x>思考</think>后文")).toBe("前文后文");
  });

  it("未闭合前导思考块整体去掉", () => {
    expect(stripThinkBlocks("<think>还没想完")).toBe("");
    expect(stripThinkBlocks("  纯文本  ")).toBe("纯文本");
  });
});

describe("extractTaskTranscript", () => {
  const ref = makeRef({
    source: "expert_session",
    title: "黑悟空音效方案调研",
    ownerId: "av-9",
    ownerName: "阮和鸣",
    sessionId: "sess-9",
  });

  it("图 task_text 优先作指令，步骤取图节点，产出按负责人匹配并剥离思考块", () => {
    const transcript = extractTaskTranscript({
      ref,
      graphRun: {
        run: {
          nodes: [
            { id: "n1", kind: "task", label: "调研音效", status: "done", task_text: "图内任务指令全文" },
            { id: "n2", kind: "agent", label: "撰写方案", status: "done" },
          ],
        },
      },
      messages: [
        { role: "user", content: "请做黑悟空音效方案调研", timestamp: 1700000000 },
        { role: "assistant", agent_id: "someone-else", content: "无关回复", timestamp: 1700000005 },
        {
          role: "assistant",
          agent_id: "av-9",
          content: "<think>内部推理</think>\n## 方案\n已完成调研。",
          timestamp: 1700000065,
        },
      ],
    });
    expect(transcript.instruction).toBe("图内任务指令全文");
    expect(transcript.deliverable).toContain("## 方案");
    expect(transcript.deliverable).not.toContain("内部推理");
    expect(transcript.steps).toEqual(["调研音效 · done", "撰写方案 · done"]);
    // 秒级时间戳归一为毫秒后差值为 65s。
    expect(transcript.elapsedMs).toBe(65_000);
    expect(formatTaskElapsed(transcript.elapsedMs)).toBe("1m 5s");
  });

  it("无图时按标题匹配最后一条相关用户消息，毫秒时间戳直接采用", () => {
    const transcript = extractTaskTranscript({
      ref,
      messages: [
        { role: "user", content: "闲聊一句", timestamp: 1700000000000 },
        { role: "user", content: "任务：黑悟空音效方案调研请输出文档", timestamp: 1700000001000 },
        { role: "tool", tool_name: "web_search", content: "搜到 3 条结果" },
        { role: "assistant", avatar_name: "阮和鸣", content: "产出正文", timestamp: 1700000031000 },
      ],
    });
    expect(transcript.instruction).toContain("任务：黑悟空音效方案调研");
    expect(transcript.deliverable).toBe("产出正文");
    expect(transcript.elapsedMs).toBe(30_000);
    expect(transcript.steps).toEqual(["web_search：搜到 3 条结果"]);
  });

  it("无匹配专家产出时回落指令后的最后一条助手消息；步骤为空回落过滤后的证据", () => {
    const transcript = extractTaskTranscript({
      ref: makeRef({ title: "整理周报", ownerId: "av-x", ownerName: "成员X" }),
      messages: [
        { role: "user", content: "整理周报" },
        { role: "assistant", content: "<think>推理</think>周报正文" },
      ],
      fallbackEvidence: [
        "c61dd645-1234-4abc-8def-0123456789ab",
        "done",
        "汇总附件 · done",
        "汇总附件 · done",
      ],
    });
    // 有助手产出但无工具/图步骤时，证据行经去重与纯状态/UUID 过滤后回落。
    expect(transcript.deliverable).toBe("周报正文");
    expect(transcript.steps).toEqual(["汇总附件 · done"]);
    expect(transcript.elapsedMs).toBe(0);
  });

  it("无标题匹配时取第一条非空用户消息；步骤去重上限 20", () => {
    const manyTools = Array.from({ length: 25 }, (_, i) => ({
      role: "tool",
      tool_name: `tool_${i}`,
      content: `结果 ${i}`,
    }));
    const transcript = extractTaskTranscript({
      ref: makeRef({ title: "未命中的标题" }),
      messages: [
        { role: "user", content: "   " },
        { role: "user", content: "第一条有效指令" },
        ...manyTools,
        { role: "assistant", agent_id: "avatar-a", content: "完成" },
      ],
    });
    expect(transcript.instruction).toBe("第一条有效指令");
    expect(transcript.steps).toHaveLength(20);
  });

  it("解析真实 observations 为结构化步骤（成功/失败与耗时），保留 steps 兼容字段", () => {
    const transcript = extractTaskTranscript({
      ref,
      messages: [
        { role: "user", content: "请做黑悟空音效方案调研", timestamp: 1700000000 },
      ],
      observations: [
        {
          tool_name: "web_search",
          result_summary: "搜到 3 条结果",
          success: true,
          elapsed_ms: 3200,
          timestamp: "2026-12-22T04:19:15+00:00",
        },
        {
          tool_name: "todo_write",
          result_summary: "清单写入失败",
          success: false,
          elapsed_ms: 800,
          timestamp: "2026-12-22T04:19:20+00:00",
        },
      ],
    });
    expect(transcript.observationSteps).toEqual([
      {
        toolName: "web_search",
        summary: "搜到 3 条结果",
        success: true,
        elapsedMs: 3200,
        timestamp: "2026-12-22T04:19:15+00:00",
      },
      {
        toolName: "todo_write",
        summary: "清单写入失败",
        success: false,
        elapsedMs: 800,
        timestamp: "2026-12-22T04:19:20+00:00",
      },
    ]);
    // 无助手产出时 elapsedMs 回落累加观测耗时；steps 仍为兼容旧逻辑的字符串数组。
    expect(transcript.elapsedMs).toBe(4000);
    expect(transcript.steps).toEqual([]);
  });

  it("观测 elapsed_ms 全为 0 时用首尾 timestamp 差值回落真实耗时", () => {
    const transcript = extractTaskTranscript({
      ref,
      messages: [{ role: "user", content: "请做黑悟空音效方案调研" }],
      observations: [
        { tool_name: "web_search", result_summary: "a", success: true, elapsed_ms: 0, timestamp: "2026-12-22T04:19:15+00:00" },
        { tool_name: "bash", result_summary: "b", elapsed_ms: 0, timestamp: "2026-12-22T04:19:22+00:00" },
      ],
    });
    expect(transcript.elapsedMs).toBe(7000);
    // success 缺省视为成功（success !== false）。
    expect(transcript.observationSteps[1]?.success).toBe(true);
  });

  it("无 observations 时 observationSteps 为空数组", () => {
    const transcript = extractTaskTranscript({
      ref,
      messages: [{ role: "user", content: "请做黑悟空音效方案调研" }],
    });
    expect(transcript.observationSteps).toEqual([]);
  });
});

describe("resolveTaskSenderLabel", () => {
  it("专家会话且发起方为 Near 时归属 Near（Meta）", () => {
    expect(
      resolveTaskSenderLabel(
        makeRef({ source: "expert_session", initiatorName: "Near" }),
      ),
    ).toEqual({ label: "Near", isMeta: true });
  });

  it("系统/组长委派标记（rawStatus）时同样归属 Near", () => {
    expect(
      resolveTaskSenderLabel(
        makeRef({ source: "graph_run", initiatorName: "", rawStatus: "meta_delegated" }),
      ),
    ).toEqual({ label: "Near", isMeta: true });
  });

  it("用户直发专家时发起方为我；发起方为空回落「我」", () => {
    expect(
      resolveTaskSenderLabel(
        makeRef({ source: "expert_session", initiatorName: "我" }),
      ),
    ).toEqual({ label: "我", isMeta: false });
    expect(resolveTaskSenderLabel(makeRef({ initiatorName: "" }))).toEqual({
      label: "我",
      isMeta: false,
    });
  });

  it("非 Near 发起方名称原样回显", () => {
    expect(resolveTaskSenderLabel(makeRef({ initiatorName: "张三" }))).toEqual({
      label: "张三",
      isMeta: false,
    });
  });
});
