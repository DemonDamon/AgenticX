import { describe, expect, it } from "vitest";
import type { Message } from "../../store";
import {
  formatTimelineToolTitle,
  resolveProcessPrimaryKind,
  summarizeProcessActions,
  summarizeProcessDurationSec,
} from "./react-process-summary";

function toolMsg(
  toolName: string,
  toolArgs: Record<string, unknown> = {},
  extra: Partial<Message> = {},
): Message {
  return {
    id: `m-${toolName}-${Math.random()}`,
    role: "tool",
    content: "",
    toolName,
    toolArgs,
    toolStatus: "done",
    ...extra,
  };
}

describe("summarizeProcessActions", () => {
  it("groups commands, searches, and web fetches into natural Chinese prose", () => {
    const tools = [
      toolMsg("bash_exec", { command: "ls" }),
      toolMsg("bash_exec", { command: "pwd" }),
      toolMsg("web_search", { query: "agenticx" }),
      toolMsg("web_fetch", { url: "https://example.com" }),
      toolMsg("web_fetch", { url: "https://example.org" }),
    ];
    expect(summarizeProcessActions(tools, "zh")).toBe("执行了 2 条命令，搜索了 1 次，查了 2 次网页");
  });

  it("summarizes file reads and edits in English", () => {
    const tools = [
      toolMsg("file_read", { path: "src/App.tsx" }),
      toolMsg("file_edit", { path: "src/index.css" }),
      toolMsg("file_write", { path: "src/a.ts" }),
    ];
    expect(summarizeProcessActions(tools, "en")).toBe("Read 1 file, edited 2 files");
  });

  it("falls back cleanly for custom or scheduled tools", () => {
    const tools = [
      toolMsg("schedule_task", { name: "日报" }),
      toolMsg("schedule_task", { name: "周报" }),
    ];
    expect(summarizeProcessActions(tools, "zh")).toBe("调用了 2 次工具");
  });
});

describe("formatTimelineToolTitle", () => {
  it("formats common developer and web tools as concise human actions", () => {
    expect(
      formatTimelineToolTitle(
        toolMsg("file_read", { path: "/Users/damon/work/ChatPane.tsx", start_line: 10, end_line: 40 }),
        "Read /Users/damon/work/ChatPane.tsx L10-40",
        "zh",
      ),
    ).toBe("读取 ChatPane.tsx (L10-40)");

    expect(
      formatTimelineToolTitle(
        toolMsg("bash_exec", { command: "npm run test -- --watch=false" }),
        "npm run test",
        "zh",
      ),
    ).toBe("执行 npm run test -- --watch=false");

    expect(
      formatTimelineToolTitle(
        toolMsg("web_search", { query: "AgentScope 2.0" }),
        "web_search",
        "zh",
      ),
    ).toBe("搜索 AgentScope 2.0");

    expect(
      formatTimelineToolTitle(
        toolMsg("schedule_task", { name: "AI前沿日报" }),
        "schedule_task",
        "zh",
      ),
    ).toBe("创建定时任务 AI前沿日报");
  });
});

describe("summarizeProcessDurationSec", () => {
  it("sums known tool and reasoning seconds while ignoring missing values", () => {
    const tools = [
      toolMsg("bash_exec", {}, { toolElapsedSec: 4 }),
      toolMsg("web_search", {}, { toolElapsedSec: 7 }),
      toolMsg("file_read", {}),
    ];
    expect(summarizeProcessDurationSec(tools, 3)).toBe(14);
    expect(summarizeProcessDurationSec([toolMsg("file_read")], 0)).toBe(0);
  });
});

describe("resolveProcessPrimaryKind", () => {
  it("picks the dominant tool action category for monochrome header icons", () => {
    expect(resolveProcessPrimaryKind([toolMsg("bash_exec"), toolMsg("file_read")])).toBe("command");
    expect(resolveProcessPrimaryKind([toolMsg("web_fetch"), toolMsg("web_fetch"), toolMsg("web_search")])).toBe("web");
    expect(resolveProcessPrimaryKind([toolMsg("web_search"), toolMsg("knowledge_search")])).toBe("search");
    expect(resolveProcessPrimaryKind([toolMsg("file_read"), toolMsg("file_read")])).toBe("read");
  });
});
