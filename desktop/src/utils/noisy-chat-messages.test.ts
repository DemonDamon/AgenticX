import assert from "node:assert/strict";
import { test } from "vitest";
import {
  isLegacyAsyncRecoveryMessage,
  isEphemeralStopErrorText,
  isSessionBusyElsewhereError,
  isInterruptedAssistantPlaceholder,
  isNoisyToolStatusMessage,
} from "./noisy-chat-messages";

test("legacy recovery rows stay out of chat without hiding user examples", () => {
  const rows = ["call_first", "call_second"].map((id) => ({
    role: "user" as const,
    content: `<async_tool_recovered call_id=${id} tool=web_search>\nweb_search 已在后台完成。参数摘要：{}\n结果：<external_content type="UNTRUSTED">\nNo search results found.\n</external_content>\n</async_tool_recovered>`,
  }));
  const question = { role: "user" as const, content: "帮我搜索一下" };
  const reply = { role: "assistant" as const, content: "结论" };
  assert.deepEqual([question, ...rows, reply].filter(m => !isLegacyAsyncRecoveryMessage(m)), [question, reply]);
  const content = rows[0].content;
  assert.equal(isLegacyAsyncRecoveryMessage({ role: "user", content, metadata: { client_turn_id: "real" } }), false);
  assert.equal(isLegacyAsyncRecoveryMessage({ role: "user", content: `解释一下 ${content}` }), false);
  assert.equal(isLegacyAsyncRecoveryMessage({ role: "user", content: content.split("\n")[0] }), false);
  assert.equal(isLegacyAsyncRecoveryMessage({ role: "assistant", content }), false);
});

test("isNoisyToolStatusMessage hides ephemeral interruption meta rows", () => {
  assert.equal(
    isNoisyToolStatusMessage({ role: "tool", content: "已中断任务", toolName: "" }),
    true,
  );
  assert.equal(
    isNoisyToolStatusMessage({ role: "tool", content: "已中断当前生成", toolName: "" }),
    true,
  );
  assert.equal(
    isNoisyToolStatusMessage({ role: "tool", content: "❌ 已中断当前生成", toolName: "" }),
    true,
    "SSE error rows with ❌ prefix are hidden",
  );
  assert.equal(
    isNoisyToolStatusMessage({ role: "tool", content: "已中断当前生成", toolName: "meta" }),
    true,
    "stop rows hide even when toolName is wrongly set",
  );
  assert.equal(
    isNoisyToolStatusMessage({ role: "tool", content: "file_read", toolName: "file_read" }),
    false,
  );
  assert.equal(
    isNoisyToolStatusMessage({ role: "tool", content: "✅ todo_write 结果: ok", toolName: "" }),
    true,
    "orphan formatted fallback rows are hidden",
  );
  assert.equal(
    isNoisyToolStatusMessage({
      role: "tool",
      content: "🗂 任务清单更新\n[>] a\n[ ] b\n(0/2 completed)",
      toolName: "todo_write",
    }),
    true,
    "todo_write snapshots are hidden (StickyTaskBar owns display)",
  );
  assert.equal(
    isNoisyToolStatusMessage({
      role: "tool",
      content: "🗂 任务清单更新\n[>] a\n[ ] b\n(0/2 completed)",
      toolName: "",
    }),
    true,
    "legacy todo snapshot prefix without toolName is hidden",
  );
  assert.equal(
    isNoisyToolStatusMessage({
      role: "tool",
      content: "正文按图示规范重写中，上一稿已撤回。",
      toolName: "",
    }),
    true,
    "legacy widget-flow rewrite notices stay hidden",
  );
  assert.equal(
    isNoisyToolStatusMessage({
      role: "tool",
      content: "正在改用可视化流程图…",
      noticeKind: "widget_flow_retry",
    }),
    true,
    "widget-flow retry kind is hidden even with new copy",
  );
  assert.equal(
    isNoisyToolStatusMessage({
      role: "tool",
      content: "程基岩：确认通过，继续执行",
      toolName: "",
    }),
    true,
    "auto-approve confirm receipts are ephemeral, not chat history",
  );
  assert.equal(
    isNoisyToolStatusMessage({
      role: "tool",
      content: "架构师·阿析：确认拒绝，执行终止",
      toolName: "",
    }),
    true,
    "manual reject receipts are hidden the same way",
  );
  assert.equal(
    isNoisyToolStatusMessage({
      role: "tool",
      content: "程基岩：⏸ 等待确认后继续执行",
      toolName: "",
    }),
    false,
    "real inline-confirm blocked cards stay visible",
  );
});

test("isEphemeralStopErrorText matches runtime STOP_MESSAGE variants", () => {
  assert.equal(isEphemeralStopErrorText("已中断当前生成"), true);
  assert.equal(isEphemeralStopErrorText("❌ 已中断当前生成"), true);
  assert.equal(isEphemeralStopErrorText("Runtime error: timeout"), false);
});

test("isSessionBusyElsewhereError matches harness busy codes only", () => {
  assert.equal(isSessionBusyElsewhereError("session_busy_elsewhere"), true);
  assert.equal(isSessionBusyElsewhereError("harness_turn_busy"), true);
  assert.equal(isSessionBusyElsewhereError("session_busy"), true);
  assert.equal(isSessionBusyElsewhereError("not_git"), false);
  assert.equal(isSessionBusyElsewhereError(""), false);
  assert.equal(isSessionBusyElsewhereError(undefined), false);
});

test("isInterruptedAssistantPlaceholder hides barge-in assistant rows", () => {
  assert.equal(
    isInterruptedAssistantPlaceholder({ role: "assistant", content: "（已中断）" }),
    true,
  );
  assert.equal(
    isInterruptedAssistantPlaceholder({ role: "assistant", content: "正常回复" }),
    false,
  );
});

test("isNoisyToolStatusMessage keeps Jev decision rows", () => {
  assert.equal(
    isNoisyToolStatusMessage({
      role: "tool",
      content: "Jev（jev-1.13.0）→ 派给成员 财务 · 90% · 自动",
      toolName: "jev",
    }),
    false,
  );
});
