/** @vitest-environment jsdom */
/**
 * 任务执行详情真实转录渲染测试（FR-3）：mock 会话消息与 task-bundle 接口，
 * 断言来源标、指令卡、真实观测步骤展开、中断提示、文件抽屉过滤与底部追问发送。
 *
 * Author: Damon Li
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import type { TaskDetailRef } from "../../utils/task-detail";
import { TaskExecutionDetail } from "./TaskExecutionDetail";

const taskRef: TaskDetailRef = {
  source: "expert_session",
  id: "ex-1",
  title: "黑悟空音效方案调研",
  status: "done",
  rawStatus: "idle",
  ownerKind: "avatar",
  ownerId: "av-9",
  ownerName: "阮和鸣",
  initiatorName: "我",
  groupId: "",
  groupName: "",
  groupKind: "",
  sessionId: "sess-9",
  artifactPaths: ["/tmp/out/report.md"],
  createdAtTs: 0,
  updatedAtTs: 0,
};

const stoppedRef: TaskDetailRef = {
  ...taskRef,
  id: "ex-stop",
  title: "竞品价格调研",
  status: "stopped",
  rawStatus: "interrupted",
  ownerId: "av-cf",
  ownerName: "游承峰",
  sessionId: "sess-stop",
  artifactPaths: [],
};

function okJson(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

type FetchCall = { url: string; init?: RequestInit };

const doneMessages = {
  messages: [
    {
      role: "user",
      content: "请完成黑悟空音效方案调研并输出文档",
      timestamp: 1700000000,
    },
    { role: "tool", tool_name: "web_search", content: "搜到 3 条结果" },
    {
      role: "assistant",
      agent_id: "av-9",
      avatar_name: "阮和鸣",
      content: "<think>内部推理不应出现</think>\n## 音效方案\n\n- 主题管弦乐",
      timestamp: 1700000065,
    },
  ],
};

const doneBundle = {
  ok: true,
  session_id: "sess-9",
  execution_state: "idle",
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
      result_summary: "待办已更新",
      success: true,
      elapsed_ms: 120,
      timestamp: "2026-12-22T04:19:20+00:00",
    },
  ],
  files: [
    {
      name: "report.md",
      path: "/tmp/out/report.md",
      relative_path: "report.md",
      size: 2048,
      modified_at: 1700000200,
      is_dir: false,
    },
    {
      name: "notes.txt",
      path: "/tmp/out/notes.txt",
      relative_path: "notes.txt",
      size: 512,
      modified_at: 1700000100,
      is_dir: false,
    },
  ],
};

function stubFetch(handler: (url: string, init?: RequestInit) => unknown) {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return handler(String(url), init);
    }),
  );
  return calls;
}

describe("TaskExecutionDetail", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("加载会话消息后渲染指令卡、耗时条与 Markdown 产出，底部动作触发回调", async () => {
    stubFetch((url) => {
      if (url.includes("/api/session/messages")) return okJson(doneMessages);
      if (url.includes("/task-bundle")) return okJson(doneBundle);
      return okJson({});
    });
    const onQuoteTask = vi.fn();
    const onContinueTaskSession = vi.fn();
    const onOpenArtifact = vi.fn();
    render(
      <TaskExecutionDetail
        taskRef={taskRef}
        fallbackEvidence={[]}
        artifactPaths={taskRef.artifactPaths}
        apiBase="http://studio.test"
        apiToken="tok"
        onQuoteTask={onQuoteTask}
        onContinueTaskSession={onContinueTaskSession}
        onOpenArtifact={onOpenArtifact}
      />,
    );

    // 头部：专家名 + 干净状态标签，不出现技术徽标与原始状态。
    expect(await screen.findByText("已完成")).toBeTruthy();
    expect(screen.getAllByText("阮和鸣").length).toBeGreaterThan(0);
    expect(screen.queryByText("图任务")).toBeNull();
    expect(document.body.textContent).not.toContain("idle");

    // 指令卡：发起人 → 专家。
    expect(await screen.findByText(/请完成黑悟空音效方案调研并输出文档/)).toBeTruthy();
    expect(screen.getByText(/我 → 阮和鸣/)).toBeTruthy();

    // 执行过程条默认折叠，展开后可见真实观测步骤；耗时 65s 展示为 1m 5s。
    const stepsBar = await screen.findByRole("button", { name: /任务耗时 1m 5s/ });
    expect(stepsBar.textContent).toContain("2 次工具调用");
    fireEvent.click(stepsBar);
    expect(await screen.findByText(/web_search/)).toBeTruthy();
    expect(screen.getByText(/todo_write/)).toBeTruthy();

    // Markdown 正文真实渲染且思考块被剥离。
    expect(await screen.findByRole("heading", { name: "音效方案" })).toBeTruthy();
    expect(screen.getByText("主题管弦乐")).toBeTruthy();
    expect(document.body.textContent).not.toContain("内部推理不应出现");

    // 文件抽屉关闭时，产物芯片可点击打开。
    fireEvent.click(screen.getByRole("button", { name: /report\.md/ }));
    expect(onOpenArtifact).toHaveBeenCalledWith("/tmp/out/report.md");

    // 顶部动作回调（引用 / 在所属会话打开）。
    fireEvent.click(screen.getByRole("button", { name: "引用到对话" }));
    expect(onQuoteTask).toHaveBeenCalledWith(taskRef);
    fireEvent.click(screen.getByRole("button", { name: "在所属会话打开" }));
    expect(onContinueTaskSession).toHaveBeenCalledWith(taskRef);
  });

  it("中断且无正文时显示明确中断提示而非已完成，并展示已执行步数", async () => {
    stubFetch((url) => {
      if (url.includes("/api/session/messages")) {
        return okJson({
          messages: [
            { role: "user", content: "请完成竞品价格调研", timestamp: 1700000000 },
          ],
        });
      }
      if (url.includes("/task-bundle")) {
        return okJson({
          ok: true,
          session_id: "sess-stop",
          execution_state: "interrupted",
          observations: [
            { tool_name: "web_search", result_summary: "搜到线索", success: true, elapsed_ms: 1500, timestamp: "2026-12-22T04:19:15+00:00" },
            { tool_name: "bash", result_summary: "命令失败", success: false, elapsed_ms: 300, timestamp: "2026-12-22T04:19:20+00:00" },
          ],
          files: [],
        });
      }
      return okJson({});
    });
    render(
      <TaskExecutionDetail
        taskRef={stoppedRef}
        fallbackEvidence={[]}
        artifactPaths={[]}
        apiBase="http://studio.test"
        apiToken="tok"
      />,
    );

    expect(await screen.findByText(/我 → 游承峰/)).toBeTruthy();
    expect(await screen.findByText(/任务在完成前已中断（已执行 2 步工具调用），可在下方直接继续/)).toBeTruthy();
    expect(screen.queryByText("已完成")).toBeNull();
    expect(screen.getAllByText("已中断").length).toBeGreaterThan(0);

    // 观测步骤条展示真实步骤且失败步骤可见。
    const stepsBar = await screen.findByRole("button", { name: /次工具调用/ });
    fireEvent.click(stepsBar);
    expect(await screen.findByText(/web_search/)).toBeTruthy();
    expect(screen.getByText(/bash/)).toBeTruthy();
  });

  it("文件抽屉可开关、按关键字过滤，点击文件触发 onOpenArtifact", async () => {
    stubFetch((url) => {
      if (url.includes("/api/session/messages")) return okJson(doneMessages);
      if (url.includes("/task-bundle")) return okJson(doneBundle);
      return okJson({});
    });
    const onOpenArtifact = vi.fn();
    const ref: TaskDetailRef = { ...taskRef, ownerName: "游承峰", ownerId: "av-cf" };
    render(
      <TaskExecutionDetail
        taskRef={ref}
        fallbackEvidence={[]}
        artifactPaths={taskRef.artifactPaths}
        apiBase="http://studio.test"
        apiToken="tok"
        onOpenArtifact={onOpenArtifact}
      />,
    );

    await screen.findByRole("heading", { name: "音效方案" });
    const toggle = screen.getByRole("button", { name: "文件" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    // 抽屉未打开时看不到搜索框。
    expect(screen.queryByPlaceholderText(/搜索文件/)).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByText("notes.txt")).toBeTruthy();

    // 按关键字过滤。
    const search = screen.getByPlaceholderText(/搜索文件/);
    fireEvent.change(search, { target: { value: "notes" } });
    await waitFor(() => expect(screen.queryByText("report.md")).toBeNull());
    expect(screen.getByText("notes.txt")).toBeTruthy();

    // 点击文件经 onOpenArtifact 打开预览；抽屉里不渲染产物芯片避免同名歧义。
    fireEvent.click(screen.getByRole("button", { name: /notes\.txt/ }));
    expect(onOpenArtifact).toHaveBeenCalledWith("/tmp/out/notes.txt");
  });

  it("文件为空时抽屉展示友好空状态", async () => {
    stubFetch((url) => {
      if (url.includes("/api/session/messages")) return okJson(doneMessages);
      if (url.includes("/task-bundle")) {
        return okJson({ ok: true, execution_state: "idle", observations: [], files: [] });
      }
      return okJson({});
    });
    render(
      <TaskExecutionDetail
        taskRef={{ ...taskRef, artifactPaths: [] }}
        fallbackEvidence={[]}
        artifactPaths={[]}
        apiBase="http://studio.test"
        apiToken="tok"
      />,
    );
    await screen.findByRole("heading", { name: "音效方案" });
    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    expect(await screen.findByText("该任务暂未生成文件")).toBeTruthy();
  });

  it("底部追问框提交发出 POST /api/chat（带会话、群组与异步分发）并清空", async () => {
    const calls = stubFetch((url) => {
      if (url.includes("/api/session/messages")) return okJson(doneMessages);
      if (url.includes("/task-bundle")) return okJson(doneBundle);
      return okJson({ ok: true });
    });
    const ref: TaskDetailRef = {
      ...taskRef,
      ownerName: "游承峰",
      ownerId: "av-cf",
      groupId: "group-1",
    };
    render(
      <TaskExecutionDetail
        taskRef={ref}
        fallbackEvidence={[]}
        artifactPaths={[]}
        apiBase="http://studio.test"
        apiToken="tok"
      />,
    );

    const input = await screen.findByPlaceholderText("继续给 游承峰 补充指令…");
    fireEvent.change(input, { target: { value: "继续查一下价格" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() => {
      const post = calls.find((c) => c.url.includes("/api/chat"));
      expect(post).toBeTruthy();
      expect(post?.init?.method).toBe("POST");
      const headers = (post?.init?.headers ?? {}) as Record<string, string>;
      expect(headers["Content-Type"]).toBe("application/json");
      expect(headers["x-agx-desktop-token"]).toBe("tok");
      const body = JSON.parse(String(post?.init?.body)) as Record<string, unknown>;
      expect(body.session_id).toBe("sess-9");
      expect(body.user_input).toBe("继续查一下价格");
      expect(body.group_id).toBe("group-1");
      expect(body.async_dispatch).toBe(true);
    });
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(""));
  });

  it("追问发送失败时保留草稿并行内提示", async () => {
    stubFetch((url) => {
      if (url.includes("/api/session/messages")) return okJson(doneMessages);
      if (url.includes("/task-bundle")) return okJson(doneBundle);
      return {
        ok: false,
        status: 500,
        statusText: "ERR",
        json: async () => ({ detail: "boom" }),
        text: async () => "boom",
      };
    });
    render(
      <TaskExecutionDetail
        taskRef={{ ...taskRef, ownerName: "游承峰", ownerId: "av-cf" }}
        fallbackEvidence={[]}
        artifactPaths={[]}
        apiBase="http://studio.test"
        apiToken="tok"
      />,
    );
    const input = await screen.findByPlaceholderText("继续给 游承峰 补充指令…");
    fireEvent.change(input, { target: { value: "保留这句" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByText(/发送失败/)).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe("保留这句");
  });

  it("请求失败时降级展示快照信息且不崩溃", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    render(
      <TaskExecutionDetail
        taskRef={{ ...taskRef, status: "in_progress", rawStatus: "running" }}
        fallbackEvidence={["汇总附件 · done"]}
        artifactPaths={[]}
        apiBase="http://studio.test"
        apiToken="tok"
      />,
    );
    expect(await screen.findByText("进行中")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/专家正在执行中/)).toBeTruthy());
  });
});
