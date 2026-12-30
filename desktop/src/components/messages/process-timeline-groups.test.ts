import { describe, expect, it } from "vitest";
import type { Message } from "../../store";
import type { GroupedChatRow } from "./group-tool-messages";
import {
  buildProcessTimelineNodes,
  formatStepStatusTitle,
  formatToolBatchLabel,
  resolveToolBatchStatus,
  resolveTurnDurationSec,
  shouldAutoCollapseOutput,
} from "./process-timeline-groups";

function toolMsg(
  id: string,
  toolName: string,
  toolArgs: Record<string, unknown> = {},
  extra: Partial<Message> = {},
): Message {
  return {
    id,
    role: "tool",
    content: "",
    toolName,
    toolArgs,
    toolStatus: "done",
    ...extra,
  };
}

function assistantMsg(id: string, content: string, extra: Partial<Message> = {}): Message {
  return {
    id,
    role: "assistant",
    content,
    ...extra,
  };
}

describe("buildProcessTimelineNodes", () => {
  it("splits consecutive tool calls by category and preserves interleaved narration and reasoning", () => {
    const rows: GroupedChatRow[] = [
      { kind: "message", message: assistantMsg("r1", "", { reasoning: "Thinking first.", reasoningSeconds: 2 }) },
      { kind: "message", message: assistantMsg("n1", "先确认仓库状态与文件列表。") },
      {
        kind: "tool_group",
        groupId: "g1",
        messages: [
          toolMsg("t1", "bash_exec", { command: "git status" }),
          toolMsg("t2", "bash_exec", { command: "git diff --stat" }),
          toolMsg("t3", "bash_exec", { command: "git log -n 3" }),
        ],
      },
      { kind: "message", message: assistantMsg("n2", "发现 5 个有效文件，下面读取关键配置。") },
      {
        kind: "tool_group",
        groupId: "g2",
        messages: [
          toolMsg("t4", "file_read", { path: "package.json" }),
          toolMsg("t5", "file_read", { path: "tsconfig.json" }),
        ],
      },
    ];

    const nodes = buildProcessTimelineNodes(rows);
    expect(nodes.map((node) => node.kind)).toEqual([
      "reasoning",
      "narration",
      "tool_batch",
      "narration",
      "tool_batch",
    ]);
    expect(nodes[2]).toMatchObject({ kind: "tool_batch", category: "command" });
    if (nodes[2].kind === "tool_batch") {
      expect(nodes[2].messages).toHaveLength(3);
    }
    expect(nodes[4]).toMatchObject({ kind: "tool_batch", category: "read" });
    if (nodes[4].kind === "tool_batch") {
      expect(nodes[4].messages).toHaveLength(2);
    }
  });

  it("splits mixed categories inside a single tool_group into consecutive category runs", () => {
    const rows: GroupedChatRow[] = [
      {
        kind: "tool_group",
        groupId: "g-mixed",
        messages: [
          toolMsg("t1", "bash_exec", { command: "ls" }),
          toolMsg("t2", "bash_exec", { command: "pwd" }),
          toolMsg("t3", "file_read", { path: "README.md" }),
          toolMsg("t4", "bash_exec", { command: "git status" }),
        ],
      },
    ];

    const nodes = buildProcessTimelineNodes(rows);
    expect(nodes).toHaveLength(3);
    expect(nodes.map((n) => (n.kind === "tool_batch" ? `${n.category}:${n.messages.length}` : n.kind))).toEqual([
      "command:2",
      "read:1",
      "command:1",
    ]);
  });

  it("appends tail reasoning cleanly at the end of the timeline", () => {
    const rows: GroupedChatRow[] = [
      {
        kind: "tool_group",
        groupId: "g1",
        messages: [toolMsg("t1", "bash_exec", { command: "ls" })],
      },
    ];
    const nodes = buildProcessTimelineNodes(rows, {
      id: "tail-1",
      text: "Final check before answering.",
      seconds: 1,
    });
    expect(nodes.map((n) => n.kind)).toEqual(["tool_batch", "reasoning"]);
    if (nodes[1].kind === "reasoning") {
      expect(nodes[1].text).toBe("Final check before answering.");
      expect(nodes[1].seconds).toBe(1);
    }
  });
});

describe("resolveTurnDurationSec", () => {
  it("resolves turn duration from tool sums and falls back to message timestamps", () => {
    const toolsWithElapsed = [
      toolMsg("t1", "bash_exec", {}, { toolElapsedSec: 4 }),
      toolMsg("t2", "file_read", {}, { toolElapsedSec: 2 }),
    ];
    expect(resolveTurnDurationSec([], toolsWithElapsed, 3)).toBe(9);

    const workMessages = [
      assistantMsg("a1", "start", { timestamp: 1_000 }),
      toolMsg("t1", "bash_exec", {}, { timestamp: 45_000 }),
      assistantMsg("a2", "end", { timestamp: 239_000 }),
    ];
    expect(resolveTurnDurationSec(workMessages, [toolMsg("t1", "bash_exec")], 0)).toBe(238);

    const shortMessages = [
      assistantMsg("a1", "start", { timestamp: 1_000 }),
      assistantMsg("a2", "end", { timestamp: 1_400 }),
    ];
    expect(resolveTurnDurationSec(shortMessages, [toolMsg("t1", "bash_exec")], 0)).toBe(0);

    // Real-world case: tool_elapsed_sec is absent and only small reasoningSeconds exist.
    const sparseTurnMessages = [
      assistantMsg("s1", "", { timestamp: 1_797_647_937_284 }),
      toolMsg("t-web", "web_search", {}, { timestamp: 1_797_647_952_494 }),
      assistantMsg("s2", "done", { timestamp: 1_797_648_012_237, reasoningSeconds: 1 }),
    ];
    expect(resolveTurnDurationSec(sparseTurnMessages, [toolMsg("t-web", "web_search")], 2)).toBe(74);
  });
});

describe("formatToolBatchLabel & formatStepStatusTitle", () => {
  it("formats grouped batch labels concisely in Chinese and English", () => {
    expect(formatToolBatchLabel("command", 3, "done", "zh")).toBe("已执行 3 条命令");
    expect(formatToolBatchLabel("read", 2, "done", "zh")).toBe("已读取 2 个文件");
    expect(formatToolBatchLabel("edit", 1, "done", "zh")).toBe("已修改 1 个文件");
    expect(formatToolBatchLabel("command", 2, "running", "zh")).toBe("正在执行 2 条命令");
    expect(formatToolBatchLabel("command", 3, "error", "zh")).toBe("已执行 3 条命令");
    expect(formatToolBatchLabel("command", 3, "done", "en")).toBe("Ran 3 commands");
    expect(formatToolBatchLabel("command", 1, "done", "en")).toBe("Ran 1 command");
    expect(formatToolBatchLabel("read", 2, "done", "en")).toBe("Read 2 files");
  });

  it("derives batch status with priority running > error > cancelled > done", () => {
    expect(resolveToolBatchStatus([toolMsg("1", "bash_exec", {}, { toolStatus: "done" })])).toBe("done");
    expect(
      resolveToolBatchStatus([
        toolMsg("1", "bash_exec", {}, { toolStatus: "done" }),
        toolMsg("2", "bash_exec", {}, { toolStatus: "error" }),
      ]),
    ).toBe("error");
    expect(
      resolveToolBatchStatus([
        toolMsg("1", "bash_exec", {}, { toolStatus: "error" }),
        toolMsg("2", "bash_exec", {}, { toolStatus: "running" }),
      ]),
    ).toBe("running");
    expect(resolveToolBatchStatus([toolMsg("1", "bash_exec", {}, { toolStatus: "cancelled" })])).toBe("cancelled");
  });

  it("formats single timeline step titles with status prefixes", () => {
    expect(
      formatStepStatusTitle(
        toolMsg("1", "bash_exec", { command: "git status" }, { toolStatus: "done" }),
        "git status",
        "zh",
      ),
    ).toBe("命令已执行 git status");
    expect(
      formatStepStatusTitle(
        toolMsg("2", "bash_exec", { command: "npm test" }, { toolStatus: "error" }),
        "npm test",
        "zh",
      ),
    ).toBe("命令执行失败 npm test");
    expect(
      formatStepStatusTitle(
        toolMsg("3", "file_read", { path: "/repo/src/app.ts" }, { toolStatus: "done" }),
        "app.ts",
        "zh",
      ),
    ).toBe("已读取 app.ts");
    expect(
      formatStepStatusTitle(
        toolMsg("4", "WebSearch", { query: "具身智能 最新进展" }, { toolStatus: "done" }),
        "WebSearch",
        "zh",
      ),
    ).toBe("已搜索 具身智能 最新进展");
    expect(
      formatStepStatusTitle(
        toolMsg(
          "5",
          "mcp__bocha-search-mcp__bocha_web_search",
          { query: "embodied AI" },
          { toolStatus: "running" },
        ),
        "mcp__bocha-search-mcp__bocha_web_search",
        "zh",
      ),
    ).toBe("正在搜索 embodied AI");
  });
});

describe("shouldAutoCollapseOutput", () => {
  it("flags outputs exceeding line or character thresholds", () => {
    expect(shouldAutoCollapseOutput("line1\nline2\nline3")).toBe(false);
    expect(shouldAutoCollapseOutput("1\n2\n3\n4\n5\n6\n7")).toBe(true);
    expect(shouldAutoCollapseOutput("a".repeat(321))).toBe(true);
    expect(shouldAutoCollapseOutput("a".repeat(100))).toBe(false);
  });
});
