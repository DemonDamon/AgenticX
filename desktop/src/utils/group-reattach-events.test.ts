import { describe, expect, it } from "vitest";
import { parseGroupReattachEvent } from "./group-reattach-events";

describe("parseGroupReattachEvent", () => {
  it("parses group_typing", () => {
    expect(
      parseGroupReattachEvent({
        type: "group_typing",
        data: { agent_id: "a1", avatar_name: "专家甲", avatar_url: "https://x/a.png" },
      }),
    ).toEqual({
      kind: "typing",
      agentId: "a1",
      avatarName: "专家甲",
      avatarUrl: "https://x/a.png",
    });
    // avatar_name 缺省回落 agentId，avatar_url 空时省略
    expect(
      parseGroupReattachEvent({
        type: "group_typing",
        data: { agent_id: "a2" },
      }),
    ).toEqual({ kind: "typing", agentId: "a2", avatarName: "a2" });
  });

  it("parses group_progress with hint and reset flags", () => {
    expect(
      parseGroupReattachEvent({
        type: "group_progress",
        data: {
          agent_id: "a1",
          avatar_name: "专家甲",
          content: "正在调用工具：file_read",
          tool_name: "file_read",
          tool_phase: "calling",
          tool_call_id: "call-1",
          tool_detail: "/tmp/report.md",
        },
      }),
    ).toEqual({
      kind: "progress",
      agentId: "a1",
      avatarName: "专家甲",
      content: "正在调用工具：file_read",
      toolName: "file_read",
      toolPhase: "calling",
      toolCallId: "call-1",
      toolDetail: "/tmp/report.md",
      showHint: true,
      resetStream: true,
    });
  });

  it("suppresses round-start hints but keeps progress action", () => {
    for (const content of ["开始处理任务", "已接收任务，处理中"]) {
      const action = parseGroupReattachEvent({
        type: "group_progress",
        data: { agent_id: "a1", content, tool_phase: "done" },
      });
      expect(action).toMatchObject({ kind: "progress", content, showHint: false, resetStream: false });
    }
    const empty = parseGroupReattachEvent({
      type: "group_progress",
      data: { agent_id: "a1", content: "  ", tool_phase: "" },
    });
    expect(empty).toMatchObject({ kind: "progress", showHint: false, resetStream: false });
  });

  it("resets stream on calling/stopped, not on done", () => {
    const mk = (tool_phase: string) =>
      parseGroupReattachEvent({
        type: "group_progress",
        data: { agent_id: "a1", content: "处理中", tool_phase },
      });
    expect(mk("calling")).toMatchObject({ kind: "progress", resetStream: true });
    expect(mk("stopped")).toMatchObject({ kind: "progress", resetStream: true });
    expect(mk("done")).toMatchObject({ kind: "progress", resetStream: false });
    expect(mk("")).toMatchObject({ kind: "progress", resetStream: false });
  });

  it("parses group_token, strips hourglass markers, rejects empty tokens", () => {
    expect(
      parseGroupReattachEvent({
        type: "group_token",
        data: { agent_id: "a1", avatar_name: "专家甲", content: "⏳你好" },
      }),
    ).toEqual({ kind: "token", agentId: "a1", avatarName: "专家甲", text: "你好" });
    // text 字段回落（与前台 SSE content ?? text 一致）
    expect(
      parseGroupReattachEvent({
        type: "group_token",
        data: { agent_id: "a1", text: "世界" },
      }),
    ).toEqual({ kind: "token", agentId: "a1", avatarName: "a1", text: "世界" });
    expect(
      parseGroupReattachEvent({
        type: "group_token",
        data: { agent_id: "a1", content: "⏳  " },
      }),
    ).toBeNull();
    expect(
      parseGroupReattachEvent({ type: "group_token", data: { agent_id: "a1", content: "" } }),
    ).toBeNull();
  });

  it("parses group_blocked with confirm context, drops invalid context", () => {
    expect(
      parseGroupReattachEvent({
        type: "group_blocked",
        data: {
          agent_id: "a1",
          avatar_name: "专家甲",
          content: "是否允许执行？",
          confirm_request_id: "req-1",
          confirm_context: { phase: "pending" },
        },
      }),
    ).toEqual({
      kind: "blocked",
      agentId: "a1",
      avatarName: "专家甲",
      content: "是否允许执行？",
      confirmRequestId: "req-1",
      confirmContext: { phase: "pending" },
    });
    const noCtx = parseGroupReattachEvent({
      type: "group_blocked",
      data: { agent_id: "a1", content: "等待确认后继续执行", confirm_context: ["x"] },
    });
    expect(noCtx).toMatchObject({ kind: "blocked", confirmRequestId: "" });
    expect(noCtx?.kind === "blocked" ? noCtx.confirmContext : "wrong-kind").toBeUndefined();
  });

  it("parses group_clarification", () => {
    expect(
      parseGroupReattachEvent({
        type: "group_clarification",
        data: {
          agent_id: "a1",
          avatar_name: "专家甲",
          avatar_url: "https://x/a.png",
          content: "请选择预算范围",
          confirm_request_id: "clar-1",
        },
      }),
    ).toEqual({
      kind: "clarification",
      agentId: "a1",
      avatarName: "专家甲",
      avatarUrl: "https://x/a.png",
      content: "请选择预算范围",
      confirmRequestId: "clar-1",
    });
  });

  it("parses group_reply / group_skipped with errorText", () => {
    expect(
      parseGroupReattachEvent({
        type: "group_reply",
        data: { agent_id: "a1", content: "完成", error: "" },
      }),
    ).toEqual({ kind: "reply", agentId: "a1", errorText: "" });
    expect(
      parseGroupReattachEvent({
        type: "group_reply",
        data: { agent_id: "a1", error: "boom" },
      }),
    ).toEqual({ kind: "reply", agentId: "a1", errorText: "boom" });
    expect(
      parseGroupReattachEvent({ type: "group_skipped", data: { agent_id: "a2" } }),
    ).toEqual({ kind: "skipped", agentId: "a2", errorText: "" });
  });

  it("accepts event_type snapshot shape and top-level agent_id", () => {
    expect(
      parseGroupReattachEvent({
        event_type: "group_progress",
        agent_id: "a9",
        data: { content: "处理中", tool_phase: "calling" },
      }),
    ).toMatchObject({ kind: "progress", agentId: "a9", resetStream: true });
  });

  it("returns null for illegal / non-group / missing-agent payloads", () => {
    const cases: unknown[] = [
      null,
      undefined,
      "group_typing",
      42,
      [],
      {},
      { type: "group_typing" },
      { type: "group_typing", data: {} },
      { type: "group_typing", data: { agent_id: "  " } },
      { type: "group_typing", data: { agent_id: 123 } },
      { type: "token", data: { agent_id: "meta", text: "hi" } },
      { type: "done", data: { agent_id: "a1" } },
      { type: "resync", data: { agent_id: "a1" } },
      { type: "graph.node_updated", data: { agent_id: "a1" } },
      { type: "group_nudge", data: { agent_id: "a1", content: "hi" } },
      { data: { agent_id: "a1" } },
    ];
    for (const payload of cases) {
      expect(parseGroupReattachEvent(payload)).toBeNull();
    }
  });
});
