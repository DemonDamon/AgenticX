import { describe, it, expect } from "vitest";
import type { Message } from "../store";
import {
  hasSessionTailUpdate,
  mergeSessionMessagesTail,
  retainUnpersistedLiveUserTurns,
} from "./session-message-merge";
import type { LoadedSessionMessage } from "./session-message-map";
import { CHANNEL_C_GRACE_MS, shouldTriggerIncompleteEndStall } from "./task-stall-policy";

const sid = "sess-1";

function uidMsg(role: Message["role"], content: string, id: string): Message {
  return { id, role, content, agentId: "meta" } as Message;
}

function diskRow(role: Message["role"], content: string): LoadedSessionMessage {
  return { role, content } as LoadedSessionMessage;
}

describe("mergeSessionMessagesTail", () => {
  it("reconciles an optimistic assistant preview with the committed terminal metadata", () => {
    const user = uidMsg("user", "Run the command", "uid-u");
    const preview = {
      ...uidMsg("assistant", "TOOL_BOUNDARY_OK", "uid-a"),
      metadata: { turn_terminal: false },
    };
    const committed = {
      ...diskRow("assistant", "TOOL_BOUNDARY_OK"),
      metadata: { turn_terminal: true, message_id: "msg_turn", event_seq: 41 },
    };
    const before = [user, preview];
    const snapshot = [diskRow("user", user.content), committed];
    expect(shouldTriggerIncompleteEndStall("idle", false, before, CHANNEL_C_GRACE_MS)).toBe(true);
    const out = mergeSessionMessagesTail(before, snapshot, sid);
    expect(out).toHaveLength(2);
    expect(out[1].id).toBe("uid-a");
    expect(out[1].metadata).toMatchObject(committed.metadata);
    expect(hasSessionTailUpdate(before, out)).toBe(true);
    expect(hasSessionTailUpdate(out, mergeSessionMessagesTail(out, snapshot, sid))).toBe(false);
    expect(shouldTriggerIncompleteEndStall("idle", false, out, CHANNEL_C_GRACE_MS)).toBe(false);
  });

  it("returns disk rows when nothing exists in memory", () => {
    const out = mergeSessionMessagesTail([], [diskRow("user", "q"), diskRow("assistant", "a")], sid);
    expect(out.map((m) => m.content)).toEqual(["q", "a"]);
  });

  it("does NOT duplicate a live uid row that disk re-sends under a positional id (拼接 guard)", () => {
    // In-memory rows committed during streaming use uid() ids; disk uses
    // positional ${sid}-i{n}. A naive id-keyed append would re-add both.
    const existing = [uidMsg("user", "q", "uid-u"), uidMsg("assistant", "answer", "uid-a")];
    const out = mergeSessionMessagesTail(
      existing,
      [diskRow("user", "q"), diskRow("assistant", "answer")],
      sid,
    );
    expect(out).toHaveLength(2);
    expect(out.map((m) => m.content)).toEqual(["q", "answer"]);
  });

  it("matches a user row by persisted client turn id before comparing representations", () => {
    const existing: Message[] = [
      {
        id: "uid-turn",
        role: "user",
        content: "乐观展示文本",
        ownerSessionId: sid,
        metadata: { client_turn_id: "turn-123" },
      },
    ];
    const diskRows: LoadedSessionMessage[] = [
      {
        role: "user",
        content: "后端规范文本",
        metadata: { client_turn_id: "turn-123" },
      },
    ];

    const out = mergeSessionMessagesTail(existing, diskRows, sid);

    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("uid-turn");
    expect(out[0].content).toBe("后端规范文本");
  });

  it("prefers client turn identity over a stale positional id match", () => {
    const existing: Message[] = [
      {
        id: `${sid}-i0`,
        role: "user",
        content: "旧位置消息",
        ownerSessionId: sid,
        metadata: { client_turn_id: "turn-old" },
      },
      {
        id: "uid-correct",
        role: "user",
        content: "当前轮消息",
        ownerSessionId: sid,
        metadata: { client_turn_id: "turn-new" },
      },
    ];
    const diskRows: LoadedSessionMessage[] = [
      {
        role: "user",
        content: "当前轮规范消息",
        metadata: { client_turn_id: "turn-new" },
      },
    ];

    const out = mergeSessionMessagesTail(existing, diskRows, sid);

    expect(out[0].id).toBe("uid-correct");
    expect(out[0].content).toBe("当前轮规范消息");
  });

  it("reconciles a short-label optimistic user row with its canonical-path disk row", () => {
    const firstPath = "/Users/demo/recruiting/aibuilder-JD.md";
    const secondPath = "/Users/demo/recruiting/2026各部门JD提报-已填写.md";
    const optimisticText =
      "按照 @aibuilder-JD.md @2026各部门JD提报-已填写.md 要求，使用 @skill://resume-screening-pipeline";
    const persistedText =
      `按照 @${firstPath} @${secondPath} 要求，使用 @skill://resume-screening-pipeline`;
    const statusText = "状态查询处于冷却窗口，我先停止本轮轮询。";
    const existing: Message[] = [
      {
        id: "uid-u",
        role: "user",
        content: optimisticText,
        agentId: "meta",
        ownerSessionId: sid,
        attachments: [
          {
            name: "aibuilder-JD.md",
            mimeType: "text/markdown",
            size: 6224,
            sourcePath: firstPath,
            referenceToken: true,
            composerRefLabel: "aibuilder-JD.md",
          },
          {
            name: "2026各部门JD提报-已填写.md",
            mimeType: "text/markdown",
            size: 61739,
            sourcePath: secondPath,
            referenceToken: true,
            composerRefLabel: "2026各部门JD提报-已填写.md",
          },
        ],
      },
      {
        id: "uid-status",
        role: "assistant",
        content: statusText,
        agentId: "meta",
        ownerSessionId: sid,
      },
    ];
    const diskRows: LoadedSessionMessage[] = [
      {
        role: "user",
        content: persistedText,
        attachments: [
          {
            name: "aibuilder-JD.md",
            mime_type: "text/plain",
            size: 6190,
            source_path: firstPath,
            reference_token: true,
            composer_ref_label: "aibuilder-JD.md",
            kind: "context_file",
          },
          {
            name: "2026各部门JD提报-已填写.md",
            mime_type: "application/octet-stream",
            size: 60321,
            source_path: secondPath,
            reference_token: true,
            composer_ref_label: "2026各部门JD提报-已填写.md",
            kind: "context_file",
          },
        ],
      },
      diskRow("assistant", statusText),
    ];

    const out = mergeSessionMessagesTail(existing, diskRows, sid);
    const userRows = out.filter((message) => message.role === "user");

    expect(out.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(userRows).toHaveLength(1);
    expect(userRows[0].id).toBe("uid-u");
    expect(userRows[0].attachments).toHaveLength(2);
  });

  it("does not overlay a latest in-memory attachment onto an older same-text disk turn", () => {
    const firstPath = "/Users/demo/project-a/context.md";
    const secondPath = "/Users/demo/project-b/context.md";
    const content = "请检查附件";
    const existing: Message[] = [
      {
        id: "uid-latest",
        role: "user",
        content,
        ownerSessionId: sid,
        attachments: [
          {
            name: "context.md",
            mimeType: "text/markdown",
            size: 20,
            sourcePath: secondPath,
            referenceToken: true,
            composerRefLabel: "context.md",
          },
        ],
      },
    ];
    const diskAttachment = (sourcePath: string) => [
      {
        name: "context.md",
        mime_type: "text/markdown",
        size: 20,
        source_path: sourcePath,
        reference_token: true,
        composer_ref_label: "context.md",
        kind: "context_file",
      },
    ];
    const diskRows: LoadedSessionMessage[] = [
      { role: "user", content, attachments: diskAttachment(firstPath) },
      diskRow("assistant", "第一轮完成"),
      { role: "user", content, attachments: diskAttachment(secondPath) },
    ];

    const out = mergeSessionMessagesTail(existing, diskRows, sid);
    const userRows = out.filter((message) => message.role === "user");

    expect(userRows).toHaveLength(2);
    expect(userRows.map((message) => message.attachments?.[0]?.sourcePath)).toEqual([
      firstPath,
      secondPath,
    ]);
    expect(userRows[1].id).toBe("uid-latest");
  });

  it("appends a missing tail reply that only exists on disk (缺失自愈)", () => {
    const existing = [uidMsg("user", "q", "uid-u")];
    const out = mergeSessionMessagesTail(
      existing,
      [diskRow("user", "q"), diskRow("assistant", "answer")],
      sid,
    );
    expect(out).toHaveLength(2);
    expect(out[1].role).toBe("assistant");
    expect(out[1].content).toBe("answer");
  });

  it("preserves genuinely repeated same-content turns from disk", () => {
    const existing = [uidMsg("user", "q", "uid-u")];
    const out = mergeSessionMessagesTail(existing, [diskRow("user", "q"), diskRow("user", "q")], sid);
    // One in-memory + one extra disk occurrence = two user rows total.
    expect(out.filter((m) => m.role === "user")).toHaveLength(2);
  });

  it("merges enrichments onto id-matched disk rows", () => {
    const existing: Message[] = [
      { id: `${sid}-i0`, role: "user", content: "q", agentId: "meta" } as Message,
      {
        id: `${sid}-i1`,
        role: "assistant",
        content: "answer",
        agentId: "meta",
        suggestedQuestions: ["next?"],
      } as Message,
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [diskRow("user", "q"), diskRow("assistant", "answer")],
      sid,
    );
    expect(out).toHaveLength(2);
    expect(out[1].suggestedQuestions).toEqual(["next?"]);
  });

  it("reconciles a live reasoning row against its sanitized disk body (no duplicate, refs preserved)", () => {
    const refs = [
      { id: 1, title: "Doc", url: "https://x", snippet: "s", source: "web" as const },
    ];
    const existing: Message[] = [
      uidMsg("user", "q", "uid-u"),
      {
        id: "uid-a",
        role: "assistant",
        content: "<think>盘算 17 秒</think>这是最终答案<followups>追问?</followups>",
        agentId: "meta",
        references: refs,
      } as Message,
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [diskRow("user", "q"), diskRow("assistant", "这是最终答案")],
      sid,
    );
    expect(out).toHaveLength(2);
    expect(out[1].role).toBe("assistant");
    expect(out[1].references?.length).toBe(1);
  });

  it("preserves persisted reasoning fields when overlaying memory onto disk", () => {
    const existing: Message[] = [
      uidMsg("user", "q", "uid-u"),
      {
        id: "uid-a",
        role: "assistant",
        content: "这是最终答案",
        agentId: "meta",
        reasoning: "盘算 17 秒",
        reasoningSeconds: 17,
      } as Message,
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [diskRow("user", "q"), diskRow("assistant", "这是最终答案")],
      sid,
    );
    expect(out).toHaveLength(2);
    expect(out[1].reasoning).toBe("盘算 17 秒");
    expect(out[1].reasoningSeconds).toBe(17);
  });

  it("drops accumulated duplicate reasoning copies left by earlier failed merges", () => {
    const body = "<think>盘算 17 秒</think>这是最终答案";
    const existing: Message[] = [
      uidMsg("user", "q", "uid-u"),
      { id: "uid-a1", role: "assistant", content: body, agentId: "meta" } as Message,
      { id: "uid-a2", role: "assistant", content: body, agentId: "meta" } as Message,
      { id: "uid-a3", role: "assistant", content: body, agentId: "meta" } as Message,
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [diskRow("user", "q"), diskRow("assistant", "这是最终答案")],
      sid,
    );
    expect(out.filter((m) => m.role === "assistant")).toHaveLength(1);
  });

  it("does not append live reasoning-only rows after the final answer when disk already has them", () => {
    // Live preserveStreamReasoningAtToolBoundary creates empty-body + reasoning
    // rows; disk mid-turn persist writes the same shape. Body-key matching used
    // to miss them, so they were appended after the terminal reply as a stack of
    // "思考了 N 秒" under the answer.
    const existing: Message[] = [
      uidMsg("user", "做动画", "uid-u"),
      {
        id: "uid-r1",
        role: "assistant",
        content: "",
        agentId: "meta",
        reasoning: "Need bash_exec first",
        reasoningSeconds: 1,
      } as Message,
      {
        id: "uid-t1",
        role: "tool",
        content: "{}",
        agentId: "meta",
        toolCallId: "call-1",
        toolName: "bash_exec",
        toolStatus: "done",
      } as Message,
      {
        id: "uid-r2",
        role: "assistant",
        content: "",
        agentId: "meta",
        reasoning: "Write the skeleton now",
        reasoningSeconds: 52,
      } as Message,
      {
        id: "uid-t2",
        role: "tool",
        content: "OK",
        agentId: "meta",
        toolCallId: "call-2",
        toolName: "file_write",
        toolStatus: "done",
      } as Message,
      {
        id: "uid-final",
        role: "assistant",
        content: "完成，团长。",
        agentId: "meta",
        reasoning: "Report the result",
        reasoningSeconds: 2,
      } as Message,
    ];
    const diskRows: LoadedSessionMessage[] = [
      { role: "user", content: "做动画" },
      { role: "assistant", content: "", reasoning: "Need bash_exec first", reasoning_seconds: 1, metadata: { turn_terminal: false } },
      { role: "tool", content: "{}", tool_call_id: "call-1", tool_name: "bash_exec", tool_status: "done" },
      { role: "assistant", content: "", reasoning: "Write the skeleton now", reasoning_seconds: 52, metadata: { turn_terminal: false } },
      { role: "tool", content: "OK", tool_call_id: "call-2", tool_name: "file_write", tool_status: "done" },
      { role: "assistant", content: "完成，团长。", reasoning: "Report the result", reasoning_seconds: 2, metadata: { turn_terminal: true } },
    ];
    const out = mergeSessionMessagesTail(existing, diskRows, sid);
    expect(out.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(out[1].reasoning).toBe("Need bash_exec first");
    expect(out[3].reasoning).toBe("Write the skeleton now");
    expect(out[5].content).toBe("完成，团长。");
    // No duplicate reasoning-only tail after the final answer.
    expect(out.filter((m) => m.role === "assistant" && !String(m.content ?? "").trim())).toHaveLength(2);
  });

  it("keeps disk chronological order when memory only holds the latest tail (no append-old-to-end bug)", () => {
    const existing = [
      uidMsg("user", "latest q", "uid-u2"),
      uidMsg("assistant", "latest a", "uid-a2"),
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [
        diskRow("user", "old q"),
        diskRow("assistant", "old a"),
        diskRow("user", "latest q"),
        diskRow("assistant", "latest a"),
      ],
      sid,
    );
    expect(out.map((m) => m.content)).toEqual(["old q", "old a", "latest q", "latest a"]);
  });

  it("keeps transient group workflow narration in its live causal position", () => {
    const workflow = (id: string, content: string): Message => ({
      id,
      role: "assistant",
      content,
      agentId: "__meta__",
      ownerSessionId: sid,
      metadata: { kind: "group_workflow_event" },
    });
    const existing: Message[] = [
      uidMsg("user", "我们来头脑风暴", "uid-u"),
      workflow("uid-start", "这轮是讨论，我先组织大家发言。"),
      workflow("uid-assign", "我把第一个视角交给产品专家。"),
      uidMsg("assistant", "产品专家的意见", "uid-member"),
      workflow("uid-next", "接下来请工程专家补充。"),
      uidMsg("assistant", "工程专家的意见", "uid-engineer"),
      uidMsg("assistant", "Near 的最终汇总", "uid-final"),
    ];

    const out = mergeSessionMessagesTail(
      existing,
      [
        diskRow("user", "我们来头脑风暴"),
        diskRow("assistant", "产品专家的意见"),
        diskRow("assistant", "工程专家的意见"),
        diskRow("assistant", "Near 的最终汇总"),
      ],
      sid,
    );

    expect(out.map((message) => message.content)).toEqual([
      "我们来头脑风暴",
      "这轮是讨论，我先组织大家发言。",
      "我把第一个视角交给产品专家。",
      "产品专家的意见",
      "接下来请工程专家补充。",
      "工程专家的意见",
      "Near 的最终汇总",
    ]);
  });

  it("keeps workflow narration before a member reply that is not on disk yet", () => {
    const user = uidMsg("user", "请大家继续讨论", "uid-u");
    const workflow: Message = {
      id: "uid-next",
      role: "assistant",
      content: "接下来请工程专家补充。",
      agentId: "__meta__",
      ownerSessionId: sid,
      metadata: { kind: "group_workflow_event" },
    };
    const liveMember = uidMsg("assistant", "工程专家仍在流式回复", "uid-engineer");

    const out = mergeSessionMessagesTail(
      [user, workflow, liveMember],
      [diskRow("user", "请大家继续讨论")],
      sid,
    );

    expect(out.map((message) => message.content)).toEqual([
      "请大家继续讨论",
      "接下来请工程专家补充。",
      "工程专家仍在流式回复",
    ]);
  });

  it("matches live args-only tool rows to disk results by toolCallId (no trailing running card)", () => {
    const callId = "call_web_search_1";
    const existing: Message[] = [
      uidMsg("user", "附近楼盘", "uid-u"),
      {
        id: "uid-tool",
        role: "tool",
        content: JSON.stringify({ query: "南沙横沥楼盘" }),
        agentId: "meta",
        toolCallId: callId,
        toolName: "web_search",
        toolStatus: "running",
      } as Message,
      {
        id: "uid-a",
        role: "assistant",
        content: "补充说明：周边楼盘如下。",
        agentId: "meta",
      } as Message,
    ];
    const diskRows: LoadedSessionMessage[] = [
      diskRow("user", "附近楼盘"),
      {
        role: "tool",
        content: "1. 楼盘结果摘要",
        tool_call_id: callId,
        tool_name: "web_search",
        tool_status: "done",
        tool_args: { query: "南沙横沥楼盘" },
      },
      diskRow("assistant", "补充说明：周边楼盘如下。"),
    ];

    const out = mergeSessionMessagesTail(existing, diskRows, sid);
    const tools = out.filter((m) => m.role === "tool");

    expect(out.map((m) => m.role)).toEqual(["user", "tool", "assistant"]);
    expect(tools).toHaveLength(1);
    expect(tools[0].id).toBe("uid-tool");
    expect(tools[0].toolStatus).toBe("done");
    expect(tools[0].content).toBe("1. 楼盘结果摘要");
    expect(out[out.length - 1].role).toBe("assistant");
  });

  it("prefers disk terminal toolStatus over stale memory running when overlaying", () => {
    const callId = "call_same_id";
    const existing: Message[] = [
      {
        id: `${sid}-i1`,
        role: "tool",
        content: "1. 楼盘结果摘要",
        agentId: "meta",
        toolCallId: callId,
        toolName: "web_search",
        toolStatus: "running",
      } as Message,
    ];
    const diskRows: LoadedSessionMessage[] = [
      {
        role: "tool",
        content: "1. 楼盘结果摘要",
        tool_call_id: callId,
        tool_name: "web_search",
        tool_status: "done",
      },
    ];

    const out = mergeSessionMessagesTail(existing, diskRows, sid);
    expect(out).toHaveLength(1);
    expect(out[0].toolStatus).toBe("done");
  });

  it("keeps optimistic memory cancelled when disk still says running", () => {
    const callId = "call_liteparse_1";
    const existing: Message[] = [
      {
        id: `${sid}-i1`,
        role: "tool",
        content: JSON.stringify({ path: "/tmp/a.xlsx" }),
        agentId: "meta",
        toolCallId: callId,
        toolName: "liteparse",
        toolStatus: "cancelled",
        toolElapsedSec: 13,
      } as Message,
    ];
    const diskRows: LoadedSessionMessage[] = [
      {
        role: "tool",
        content: JSON.stringify({ path: "/tmp/a.xlsx" }),
        tool_call_id: callId,
        tool_name: "liteparse",
        tool_status: "running",
      },
    ];

    const out = mergeSessionMessagesTail(existing, diskRows, sid);
    expect(out).toHaveLength(1);
    expect(out[0].toolStatus).toBe("cancelled");
    expect(out[0].toolElapsedSec).toBe(13);
  });

  it("does not append unmatched auto-approve confirm receipts after the disk tail", () => {
    const existing: Message[] = [
      uidMsg("user", "继续", "uid-u"),
      uidMsg("assistant", "FINAL", "uid-a"),
      {
        id: "uid-receipt-1",
        role: "tool",
        content: "程基岩：确认通过，继续执行",
        agentId: "cheng",
      } as Message,
      {
        id: "uid-receipt-2",
        role: "tool",
        content: "架构师·阿析：确认通过，继续执行",
        agentId: "axi",
      } as Message,
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [diskRow("user", "继续"), diskRow("assistant", "FINAL")],
      sid,
    );

    expect(out.map((m) => m.content)).toEqual(["继续", "FINAL"]);
    expect(out.some((m) => String(m.content).includes("确认通过"))).toBe(false);
  });

  it("keeps memory usage when disk assistant row has none yet", () => {
    const existing: Message[] = [
      uidMsg("user", "q", "uid-u"),
      {
        id: "uid-a",
        role: "assistant",
        content: "answer",
        agentId: "meta",
        provider: "moonshot",
        model: "kimi-k2.6",
        modelSelection: "manual",
        usage: {
          inputTokens: 10,
          outputTokens: 4,
          cachedTokens: 0,
          reasoningTokens: 0,
          totalTokens: 14,
        },
      },
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [diskRow("user", "q"), diskRow("assistant", "answer")],
      sid,
    );
    expect(out[1].usage?.totalTokens).toBe(14);
    expect(out[1].model).toBe("kimi-k2.6");
    expect(out[1].provider).toBe("moonshot");
  });

  it("prefers disk usage after persist", () => {
    const existing: Message[] = [
      uidMsg("user", "q", "uid-u"),
      {
        id: "uid-a",
        role: "assistant",
        content: "answer",
        agentId: "meta",
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          cachedTokens: 0,
          reasoningTokens: 0,
          totalTokens: 2,
        },
      },
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [
        diskRow("user", "q"),
        {
          role: "assistant",
          content: "answer",
          provider: "zhipu",
          model: "glm-5",
          usage: { input_tokens: 9, output_tokens: 3, total_tokens: 12 },
        },
      ],
      sid,
    );
    expect(out[1].usage?.totalTokens).toBe(12);
    expect(out[1].model).toBe("glm-5");
    expect(out[1].provider).toBe("zhipu");
  });

  it("dedupes the backend turn-interruption notice when the live notice row already exists", () => {
    // Budget death: live error-branch row (structured fields) + backend's
    // persisted turn-interruption row arrive via disk merge — keep one card.
    const existing: Message[] = [
      uidMsg("user", "写 HTML", "uid-u"),
      {
        id: "uid-budget",
        role: "tool",
        content:
          "Token budget exceeded (500908/500000, source=session). Stopping to preserve results.",
        agentId: "meta",
        noticeKind: "budget_exceeded",
        budgetSource: "session",
        budgetCurrent: 500908,
        budgetMax: 500000,
      } as Message,
    ];
    const diskRows: LoadedSessionMessage[] = [
      diskRow("user", "写 HTML"),
      diskRow(
        "tool",
        "模型调用失败：Token budget exceeded (500908/500000, source=session). Stopping to preserve results.。可点「恢复执行」重试。",
      ),
    ];
    const out = mergeSessionMessagesTail(existing, diskRows, sid);
    const notices = out.filter((m) => m.role === "tool");
    expect(notices).toHaveLength(1);
    expect(notices[0].id).toBe("uid-budget");
    expect(notices[0].noticeKind).toBe("budget_exceeded");
  });

  it("dedupes the disk rounds-exhausted notice against the live rounds row", () => {
    const existing: Message[] = [
      uidMsg("user", "继续生成", "uid-u"),
      {
        id: "uid-rounds",
        role: "tool",
        content: "已达到最大工具调用轮数 (30/30)。请发新消息继续。",
        agentId: "meta",
        noticeKind: "rounds_exhausted",
        roundsRound: 30,
        roundsMax: 30,
      } as Message,
    ];
    const diskRows: LoadedSessionMessage[] = [
      diskRow("user", "继续生成"),
      diskRow("tool", "模型调用失败：已达到最大工具调用轮数 (30/30)。可点「恢复执行」重试。"),
    ];
    const out = mergeSessionMessagesTail(existing, diskRows, sid);
    const notices = out.filter((m) => m.role === "tool");
    expect(notices).toHaveLength(1);
    expect(notices[0].id).toBe("uid-rounds");
    expect(notices[0].noticeKind).toBe("rounds_exhausted");
  });

  it("keeps the disk-only notice on a fresh reload (no live row in memory)", () => {
    const out = mergeSessionMessagesTail(
      [],
      [
        diskRow("user", "写 HTML"),
        diskRow(
          "tool",
          "模型调用失败：Token budget exceeded (500908/500000, source=session)。可点「恢复执行」重试。",
        ),
      ],
      sid,
    );
    expect(out.filter((m) => m.role === "tool")).toHaveLength(1);
  });

  it("keeps the notice at its chronological position when memory rows are switch-loaded twins", () => {
    // Session switch maps disk rows into memory with positional ids; a later
    // disk reconcile used to treat the twin as a live duplicate, dropping the
    // disk notice and re-appending the twin at the pane tail. That displaced
    // the death card past a later FINAL and broke the incomplete-run scan.
    const diskRows: LoadedSessionMessage[] = [
      diskRow("user", "写 HTML"),
      diskRow(
        "tool",
        "模型调用失败：Token budget exceeded (557329/500000, source=session)。可点「恢复执行」重试。",
      ),
      diskRow("user", "继续完成任务"),
      diskRow("assistant", "四个业务区已全部追加完成。"),
    ];
    const twins = mergeSessionMessagesTail([], diskRows, sid);
    const out = mergeSessionMessagesTail(twins, diskRows, sid);
    expect(out).toHaveLength(4);
    expect(String(out[1].content)).toContain("Token budget exceeded");
    expect(String(out[3].content)).toContain("四个业务区");
  });

  it("pairs the live notice card with the disk interruption row without losing position", () => {
    // Death followed by a successful continuation: the live card must land at
    // the disk notice's position (before the FINAL), keeping noticeKind.
    const existing: Message[] = [
      uidMsg("user", "写 HTML", "uid-u"),
      {
        id: "uid-budget",
        role: "tool",
        content:
          "Token budget exceeded (557329/500000, source=session). Stopping to preserve results.",
        agentId: "meta",
        noticeKind: "budget_exceeded",
        budgetSource: "session",
        budgetCurrent: 557329,
        budgetMax: 500000,
      } as Message,
      uidMsg("user", "继续完成任务", "uid-u2"),
      uidMsg("assistant", "四个业务区已全部追加完成。", "uid-a"),
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [
        diskRow("user", "写 HTML"),
        diskRow(
          "tool",
          "模型调用失败：Token budget exceeded (557329/500000, source=session)。可点「恢复执行」重试。",
        ),
        diskRow("user", "继续完成任务"),
        diskRow("assistant", "四个业务区已全部追加完成。"),
      ],
      sid,
    );
    expect(out).toHaveLength(4);
    expect(out[1].id).toBe("uid-budget");
    expect(out[1].noticeKind).toBe("budget_exceeded");
    expect(String(out[3].content)).toContain("四个业务区");
  });

  it("reinserts live composer user turns that a stale disk snapshot dropped", () => {
    const liveUser: Message = {
      id: "uid-live",
      role: "user",
      content: "刚才解析到哪了",
      ownerSessionId: sid,
      metadata: { client_turn_id: "turn-live" },
    };
    const liveAssistant: Message = {
      id: "uid-a",
      role: "assistant",
      content: "团长，进度汇报",
      ownerSessionId: sid,
    };
    const staleDisk = [
      uidMsg("user", "旧问", `${sid}-i0`),
      uidMsg("assistant", "旧答", `${sid}-i1`),
      liveAssistant,
    ];
    const out = retainUnpersistedLiveUserTurns(
      [uidMsg("user", "旧问", `${sid}-i0`), liveUser, liveAssistant],
      staleDisk,
    );
    expect(out.map((m) => m.id)).toEqual([`${sid}-i0`, "uid-live", `${sid}-i1`, "uid-a"]);
  });

  it("collapses a streamed error fragment and the harness error banner into one bubble", () => {
    const existing = [
      uidMsg("user", "q", "uid-u"),
      uidMsg("assistant", "401 Unauthorized", "uid-stream"),
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [
        diskRow("user", "q"),
        diskRow("assistant", "[harness codebuddy turn error]"),
      ],
      sid,
    );
    const assistants = out.filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0].content).toBe("[harness codebuddy turn error] 401 Unauthorized");
  });

  it("drops a streamed fragment already contained in the harness error banner", () => {
    const existing = [
      uidMsg("user", "q", "uid-u"),
      uidMsg("assistant", "401 Unauthorized", "uid-stream"),
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [
        diskRow("user", "q"),
        diskRow("assistant", "[harness codebuddy turn error] 401 Unauthorized"),
      ],
      sid,
    );
    const assistants = out.filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(String(assistants[0].content).match(/401 Unauthorized/g)).toHaveLength(1);
  });

  it("does not fold a later assistant into a successful harness reply", () => {
    const existing = [
      uidMsg("user", "q", "uid-u"),
      uidMsg("assistant", "draft", "uid-a"),
      uidMsg("assistant", "final answer", "uid-b"),
    ];
    const out = mergeSessionMessagesTail(
      existing,
      [diskRow("user", "q"), diskRow("assistant", "final answer")],
      sid,
    );
    expect(out.filter((m) => m.role === "assistant").map((m) => m.content)).toEqual([
      "final answer",
      "draft",
    ]);
  });
});
