/** @vitest-environment jsdom */
/**
 * 任务执行详情真实转录渲染测试（FR-3）：mock 会话消息接口，断言指令卡、
 * 折叠耗时条、Markdown 正文与底部动作回调，且不出现技术徽标/原始状态。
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

function okJson(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe("TaskExecutionDetail", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/api/session/messages")) {
          return okJson({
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
          });
        }
        return okJson({});
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("加载会话消息后渲染指令卡、耗时条与 Markdown 产出，底部动作触发回调", async () => {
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
        onBack={vi.fn()}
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

    // 执行过程条默认折叠，展开后可见工具步骤；耗时 65s 展示为 1m 5s。
    const stepsBar = await screen.findByRole("button", { name: /任务耗时 1m 5s/ });
    fireEvent.click(stepsBar);
    expect(await screen.findByText(/web_search/)).toBeTruthy();

    // Markdown 正文真实渲染且思考块被剥离。
    expect(await screen.findByRole("heading", { name: "音效方案" })).toBeTruthy();
    expect(screen.getByText("主题管弦乐")).toBeTruthy();
    expect(document.body.textContent).not.toContain("内部推理不应出现");

    // 产物可点击打开。
    fireEvent.click(screen.getByRole("button", { name: /report\.md/ }));
    expect(onOpenArtifact).toHaveBeenCalledWith("/tmp/out/report.md");

    // 底部动作回调。
    fireEvent.click(screen.getByRole("button", { name: "添加到当前对话" }));
    expect(onQuoteTask).toHaveBeenCalledWith(taskRef);
    fireEvent.click(screen.getByRole("button", { name: "在所属会话继续" }));
    expect(onContinueTaskSession).toHaveBeenCalledWith(taskRef);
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
        onBack={vi.fn()}
      />,
    );
    expect(await screen.findByText("进行中")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/专家正在执行中/)).toBeTruthy());
  });
});
