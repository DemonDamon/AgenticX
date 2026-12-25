/** @vitest-environment jsdom */
import type { ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../i18n/i18n";
import { useAppStore } from "../../../store";
import type { TeamMember } from "../api";
import * as api from "./api";
import { FlowDetail } from "./FlowDetail";
import { FlowPreview } from "./FlowPreview";
import type { Flow, FlowRun } from "./flow-types";
import { FLOW_RUN_POLL_INTERVAL_MS } from "./run-poller";

vi.mock("./api", async (importOriginal) => ({
  ...await importOriginal<typeof api>(),
  listFlowRuns: vi.fn(),
  getFlowRun: vi.fn(),
  startFlowRun: vi.fn(),
  cancelFlowRun: vi.fn(),
  decideFlowRun: vi.fn(),
  deleteFlow: vi.fn(),
}));
vi.mock("../../graph/RunGraphCanvas", () => ({ RunGraphCanvas: () => null }));

const member: TeamMember = {
  team_id: "team1", member_id: "member1", member_kind: "agent", avatar_id: "av1", user_id: "",
  role_key: "editor", role_name: "编辑", mentor_user_id: "owner", co_mentors: [], card_version: 1,
  card: { prompt: "", tools: [], skills: [], brains: [] }, card_history: [],
};
const created = "2026-12-20T10:00:00Z";
const flow: Flow = {
  flow_id: "flow1", team_id: "team1", name: "每日简报", description: "@小林 整理热点并交给我审核",
  created_by: "owner", created_at: created, updated_at: created,
  definition: {
    version: "1.1.0",
    nodes: [
      { id: "check_id", type: "human_confirm", config: { summary: "可以发布吗？" } },
      { id: "draft_id", type: "role_step", name: "整理热点", config: { agent_id: "member1" } },
    ],
    edges: [
      { source: "draft_id", target: "check_id" },
      { source: "check_id", target: "draft_id", branch: "return" },
    ],
  },
};
const run: FlowRun = {
  team_id: "team1", flow_id: "flow1", run_id: "run1", definition: flow.definition, flow_version: "1.1.0",
  created_at: created, updated_at: created, created_by: "owner", status: "succeeded", current_node_id: null,
  node_runs: {
    draft_id: {
      status: "succeeded", attempts: 1, output_summary: "科技要闻摘要", decision: null,
      started_at: created, ended_at: created,
    },
  },
  artifact_refs: [{ artifact_id: "a1", title: "周末刊", path: "weekly/news.md", node_id: "draft_id" }],
  returns: [], error: null,
};
const waiting: FlowRun = { ...run, status: "waiting_human", current_node_id: "check_id", artifact_refs: [] };

function detail(props: Partial<ComponentProps<typeof FlowDetail>> = {}) {
  return render(
    <FlowDetail flow={flow} members={[member]} canEdit triggerLabel="每日 09:00"
      onBack={vi.fn()} onDeleted={vi.fn()} onNotice={vi.fn()} {...props} />,
  );
}
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("zh");
  useAppStore.setState({
    apiToken: "token",
    avatars: [{ id: "av1", name: "小林", avatarUrl: "/lin.png", role: "编辑", pinned: false, createdBy: "owner" }],
  });
  vi.mocked(api.listFlowRuns).mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("FlowPreview", () => {
  it("uses real links, readable steps and agent portraits, and closes the zoomable preview", () => {
    render(<FlowPreview definition={flow.definition} members={[member]} />);
    const preview = screen.getByRole("group", { name: "流程预览" });
    expect(within(preview).getByText("整理热点")).toBeTruthy();
    expect(within(preview).getByText("人工确认")).toBeTruthy();
    expect(within(preview).getByText("@小林")).toBeTruthy();
    expect(within(preview).getByRole("img", { name: "小林" }).getAttribute("src")).toBe("/lin.png");
    expect(preview.textContent).not.toMatch(/draft_id|check_id|member1|role_step/);
    expect(preview.querySelectorAll("path[marker-end]")).toHaveLength(2);
    fireEvent.click(button("展开流程预览"));
    const dialog = screen.getByRole("dialog", { name: "流程预览" });
    fireEvent.click(within(dialog).getByRole("button", { name: "放大" }));
    expect(within(dialog).getByText("120%")).toBeTruthy();
    fireEvent.click(button("缩小"));
    expect(within(dialog).getByText("100%")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(button("展开流程预览"));
    fireEvent.click(button("关闭"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("FlowDetail", () => {
  it("opens history, filters by status and output, and does not invent the trigger of a legacy run", async () => {
    vi.mocked(api.listFlowRuns).mockResolvedValue([{
      ...run, run_id: "run2", status: "failed", trigger_type: "github", event_context: "Issue #102",
      error: { code: "failed", message: "来源不可用", node_id: "draft_id" }, node_runs: {}, artifact_refs: [],
    }, run]);
    detail();
    expect(await screen.findByText("Issue #102")).toBeTruthy();
    expect(api.listFlowRuns).toHaveBeenCalledWith("token", "team1", "flow1");
    expect(screen.queryByLabelText("节点 ID")).toBeNull();
    expect(screen.queryByText("手动触发")).toBeNull();
    expect(screen.getByText("未记录")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/run1|run2|flow1/);
    fireEvent.click(screen.getByText("Issue #102"));
    expect(screen.getByText(/来源不可用/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("筛选运行状态"), { target: { value: "succeeded" } });
    expect(screen.queryByText("Issue #102")).toBeNull();
    fireEvent.change(screen.getByLabelText("筛选运行状态"), { target: { value: "" } });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "科技" } });
    expect(screen.queryByText("Issue #102")).toBeNull();
    fireEvent.click(screen.getByText("未记录"));
    expect(screen.getByText("科技要闻摘要")).toBeTruthy();
    expect(screen.getByText("周末刊")).toBeTruthy();
    expect(screen.getByText("weekly/news.md")).toBeTruthy();
    expect(api.getFlowRun).not.toHaveBeenCalled();
  });

  it("shows configuration and only mounts the existing editor on request", async () => {
    const onBack = vi.fn();
    detail({ onBack, flow: { ...flow, github: { repository: "org/repo", event: "issues" }, github_error: "订阅失败" } });
    await screen.findByText("暂无运行记录");
    fireEvent.click(screen.getByText("配置详情"));
    expect(screen.getByText(flow.description)).toBeTruthy();
    expect(screen.getByText(/org\/repo/)).toBeTruthy();
    expect(screen.getByText(/订阅失败/)).toBeTruthy();
    expect(screen.getByText("@小林")).toBeTruthy();
    expect(screen.queryByLabelText("节点 ID")).toBeNull();
    fireEvent.click(button("高级编辑器"));
    // 高级编辑器默认只显示步骤列表，不暴露节点 ID。
    expect(await screen.findByText("全部步骤")).toBeTruthy();
    expect(screen.queryByLabelText("节点 ID")).toBeNull();
    fireEvent.click(button("返回流程列表"));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it.each([["rules", "按规则生成"], ["model", "由模型生成"]] as const)(
    "shows the %s creation result without executing or loading hidden history", async (mode, label) => {
      detail({ build: { summary: "先汇总，再确认。", mode, warning: "定时任务注册失败" } });
      expect(screen.getByText(flow.description)).toBeTruthy();
      expect(screen.getByText("先汇总，再确认。")).toBeTruthy();
      expect(screen.getByText("流程已创建")).toBeTruthy();
      expect(screen.getByText(label)).toBeTruthy();
      expect(screen.getByRole("alert").textContent).toContain("定时任务注册失败");
      expect(screen.getByText("@小林")).toBeTruthy();
      expect(screen.queryByLabelText("节点 ID")).toBeNull();
      expect(api.listFlowRuns).not.toHaveBeenCalled();
      expect(api.startFlowRun).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText("运行记录"));
      expect(await screen.findByText("暂无运行记录")).toBeTruthy();
    },
  );

  it("starts, polls only an active run, approves and stops polling on completion", async () => {
    vi.useFakeTimers();
    vi.mocked(api.startFlowRun).mockResolvedValue({ ...waiting, status: "running" });
    vi.mocked(api.getFlowRun).mockResolvedValue(waiting);
    vi.mocked(api.decideFlowRun).mockResolvedValue(run);
    detail({ build: { mode: "model", summary: "完成" } });
    await act(async () => { fireEvent.click(button("运行")); });
    expect(api.startFlowRun).toHaveBeenCalledWith("token", "team1", "flow1");
    await act(async () => { await vi.advanceTimersByTimeAsync(FLOW_RUN_POLL_INTERVAL_MS); });
    expect(api.getFlowRun).toHaveBeenCalledWith("token", "run1");
    expect(screen.getByText("可以发布吗？")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("备注"), { target: { value: "  可以  " } });
    await act(async () => { fireEvent.click(button("批准")); });
    expect(api.decideFlowRun).toHaveBeenCalledWith("token", "run1", { approved: true, comment: "可以" });
    expect(screen.getByText("周末刊")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(FLOW_RUN_POLL_INTERVAL_MS * 2); });
    expect(api.getFlowRun).toHaveBeenCalledOnce();
  });

  it("resumes a waiting run from history and supports rejection then cancellation", async () => {
    vi.mocked(api.listFlowRuns).mockResolvedValue([waiting]);
    vi.mocked(api.decideFlowRun).mockResolvedValue({ ...waiting, status: "running" });
    vi.mocked(api.cancelFlowRun).mockResolvedValue({ ...waiting, status: "cancelled" });
    detail();
    fireEvent.click(await screen.findByRole("button", { name: "拒绝" }));
    await waitFor(() => expect(screen.queryByText("可以发布吗？")).toBeNull());
    expect(api.decideFlowRun).toHaveBeenCalledWith("token", "run1", { approved: false, comment: "" });
    fireEvent.click(button("取消运行"));
    expect(await screen.findByRole("button", { name: /已取消/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "取消运行" })).toBeNull();
    expect(api.cancelFlowRun).toHaveBeenCalledWith("token", "run1");
  });

  it("stops polling a hidden run and removes stale approval controls when the run disappears", async () => {
    vi.useFakeTimers();
    vi.mocked(api.listFlowRuns).mockResolvedValue([waiting]);
    vi.mocked(api.getFlowRun).mockRejectedValue(new api.FlowApiError(404, "flow_run_not_found", null, []));
    await act(async () => { detail(); });
    expect(button("批准")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "不匹配" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(FLOW_RUN_POLL_INTERVAL_MS); });
    expect(api.getFlowRun).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    fireEvent.click(screen.getByText("未记录"));
    await act(async () => { await vi.advanceTimersByTimeAsync(FLOW_RUN_POLL_INTERVAL_MS); });
    expect(screen.getByText("这次运行已不存在。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "批准" })).toBeNull();
    expect(screen.queryByText("未记录")).toBeNull();
  });

  it("does not carry a just-started run over to another flow", async () => {
    vi.mocked(api.startFlowRun).mockResolvedValue(waiting);
    const view = detail({ build: { mode: "rules", summary: "完成" } });
    fireEvent.click(button("运行"));
    await screen.findByText("可以发布吗？");
    view.rerender(
      <FlowDetail flow={{ ...flow, flow_id: "flow2" }} members={[]} canEdit triggerLabel="手动触发"
        onBack={vi.fn()} onDeleted={vi.fn()} onNotice={vi.fn()} />,
    );
    expect(screen.queryByText("可以发布吗？")).toBeNull();
    expect(await screen.findByText("暂无运行记录")).toBeTruthy();
  });

  it("keeps read-only history and preview accessible without mutations", async () => {
    vi.mocked(api.listFlowRuns).mockResolvedValue([waiting]);
    const onBack = vi.fn();
    detail({ canEdit: false, onBack });
    await screen.findByText("科技要闻摘要");
    for (const name of ["运行", "删除流程", "批准", "拒绝", "取消运行"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    fireEvent.click(screen.getByText("配置详情"));
    expect(button("展开流程预览")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "高级编辑器" })).toBeNull();
    fireEvent.click(button("返回流程列表"));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("requires confirmation and calls the parent only after successful deletion", async () => {
    vi.mocked(api.deleteFlow).mockRejectedValueOnce(new Error("删除失败")).mockResolvedValue(undefined);
    const onDeleted = vi.fn();
    detail({ onDeleted });
    await screen.findByText("暂无运行记录");
    fireEvent.click(button("删除流程"));
    expect(api.deleteFlow).not.toHaveBeenCalled();
    fireEvent.click(button("删除"));
    await screen.findByText("删除失败");
    expect(onDeleted).not.toHaveBeenCalled();
    fireEvent.click(button("删除"));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce());
    expect(api.deleteFlow).toHaveBeenCalledWith("token", "team1", "flow1");
  });
});
