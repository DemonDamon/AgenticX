/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import type { Team } from "./api";
import { GlobalTasksBoard } from "./GlobalTasksBoard";

const { studioFetchMock, flowFlags } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
  flowFlags: { FLOW_CANVAS_ENTRY_ENABLED: true },
}));

vi.mock("../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

vi.mock("./flows/flow-flags", () => flowFlags);

function makeTeam(id: string, name: string, groupId: string): Team {
  return {
    id,
    scope: "local",
    name,
    description: "",
    norms: "",
    repo_bindings: [],
    cloud_env: {},
    created_by: "local-owner",
    created_at: "2026-12-20T08:00:00+00:00",
    updated_at: "2026-12-20T08:00:00+00:00",
    group_id: groupId,
  };
}

const team1 = makeTeam("t1", "研发交付项目", "g1");
const team2 = makeTeam("t2", "市场运营项目", "g2");

function workItem(id: string, groupId: string, title: string, status: string, ownerKind = "avatar", ownerId = "av-1", version = 1) {
  return {
    id,
    group_id: groupId,
    title,
    status,
    owner_kind: ownerKind,
    owner_id: ownerId,
    definition_of_done: "",
    artifact_paths: [],
    blocked_by: [],
    version,
  };
}

function flowRun(runId: string, teamId: string, status: string, nodeName: string) {
  return {
    run_id: runId,
    team_id: teamId,
    flow_id: `f-${runId}`,
    flow_version: "1.1.0",
    status,
    current_node_id: "step_1",
    definition: {
      version: "1.1.0",
      nodes: [{ id: "step_1", type: "prompt", name: nodeName, config: {} }],
      edges: [],
    },
    node_runs: {},
    artifact_refs: [],
    returns: [],
    error: null,
    created_by: "local-owner",
    created_at: "2026-12-20T10:00:00Z",
    updated_at: "2026-12-20T10:00:00Z",
    trigger_type: "manual",
  };
}

type Call = [string, (RequestInit & { headers?: Record<string, string> })?];
type Handler = (init?: RequestInit) => unknown;
const routes = new Map<string, Handler>();

function route(method: string, path: string, handler: Handler) {
  routes.set(`${method} ${path}`, handler);
}

function okJson(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function errJson(status: number, detail: string) {
  return {
    ok: false,
    status,
    statusText: detail,
    json: async () => ({ detail }),
    text: async () => JSON.stringify({ detail }),
  };
}

function callsTo(method: string, path: string): Call[] {
  return (studioFetchMock.mock.calls as Call[]).filter(
    (call) => call[0] === path && (call[1]?.method ?? "GET") === method,
  );
}

function setupRoutes(options: { failTeam2?: boolean } = {}) {
  const accepted = { value: false };
  route("GET", "/api/groups/g1/work-items", () =>
    okJson({
      items: [
        workItem("wi-1", "g1", "完成接口文档", accepted.value ? "accepted" : "submitted"),
        workItem("wi-2", "g1", "编写发布说明", "in_progress", "meta", ""),
      ],
    }),
  );
  route("GET", "/api/groups/g2/work-items", () =>
    options.failTeam2
      ? errJson(500, "boom")
      : okJson({
          items: [
            workItem("wi-3", "g2", "回访重点客户", "paused", "human", ""),
            workItem("wi-4", "g2", "季度复盘归档", "accepted"),
          ],
        }),
  );
  route("POST", "/api/groups/g1/work-items/wi-1/accept", () => {
    accepted.value = true;
    return okJson({ item: workItem("wi-1", "g1", "完成接口文档", "accepted", "avatar", "av-1", 2) });
  });
  route("GET", "/api/flows/runs?team_id=t1", () =>
    options.failTeam2
      ? okJson({
          runs: [
            flowRun("r1", "t1", "running", "汇总日报"),
            flowRun("r2", "t1", "waiting_human", "审核宣传文案"),
          ],
        })
      : okJson({
          runs: [
            flowRun("r1", "t1", "running", "汇总日报"),
            flowRun("r2", "t1", "waiting_human", "审核宣传文案"),
          ],
        }),
  );
  route("GET", "/api/flows/runs?team_id=t2", () =>
    options.failTeam2
      ? errJson(500, "boom")
      : okJson({
          runs: [
            flowRun("r3", "t2", "failed", "抓取竞品动态"),
            flowRun("r4", "t2", "succeeded", "生成周度简报"),
          ],
        }),
  );
}

function column(key: string): HTMLElement {
  const el = document.querySelector(`[data-column-key="${key}"]`);
  if (!el) throw new Error(`column ${key} not found`);
  return el as HTMLElement;
}

describe("GlobalTasksBoard", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    flowFlags.FLOW_CANVAS_ENTRY_ENABLED = true;
    routes.clear();
    studioFetchMock.mockReset();
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const handler = routes.get(`${init?.method ?? "GET"} ${path}`);
      return handler ? handler(init) : errJson(500, `unexpected ${init?.method ?? "GET"} ${path}`);
    });
    useAppStore.setState({
      apiToken: "tok",
      avatars: [{ id: "av-1", name: "研发一号", role: "开发", avatarUrl: "", pinned: false, createdBy: "manual" }],
    });
    vi.stubGlobal("agenticxDesktop", {
      getApiAuthToken: vi.fn().mockResolvedValue("tok"),
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("aggregates work items and flow runs across two projects into the four board columns with project badges", async () => {
    setupRoutes();
    render(<GlobalTasksBoard teams={[team1, team2]} onOpenProject={vi.fn()} />);

    expect(await screen.findByText("完成接口文档")).toBeTruthy();
    expect(screen.getByText("编写发布说明")).toBeTruthy();
    expect(screen.getByText("汇总日报")).toBeTruthy();
    expect(screen.getByText("审核宣传文案")).toBeTruthy();
    expect(screen.getByText("回访重点客户")).toBeTruthy();
    expect(screen.getByText("季度复盘归档")).toBeTruthy();
    expect(screen.getByText("抓取竞品动态")).toBeTruthy();
    expect(screen.getByText("生成周度简报")).toBeTruthy();

    // in_progress: work item + running flow
    expect(within(column("in_progress")).getByText("编写发布说明")).toBeTruthy();
    expect(within(column("in_progress")).getByText("汇总日报")).toBeTruthy();
    // review: submitted work item + waiting flow
    expect(within(column("review")).getByText("完成接口文档")).toBeTruthy();
    expect(within(column("review")).getByText("审核宣传文案")).toBeTruthy();
    // done: accepted work item + succeeded flow
    expect(within(column("done")).getByText("季度复盘归档")).toBeTruthy();
    expect(within(column("done")).getByText("生成周度简报")).toBeTruthy();
    // stopped: paused work item + failed flow
    expect(within(column("stopped")).getByText("回访重点客户")).toBeTruthy();
    expect(within(column("stopped")).getByText("抓取竞品动态")).toBeTruthy();

    // Project badge on cards
    expect(within(column("review")).getAllByText("研发交付项目").length).toBeGreaterThan(0);
    expect(within(column("done")).getAllByText("市场运营项目").length).toBeGreaterThan(0);

    await waitFor(() => expect(callsTo("GET", "/api/groups/g1/work-items")).toHaveLength(1));
    await waitFor(() => expect(callsTo("GET", "/api/groups/g2/work-items")).toHaveLength(1));
    await waitFor(() => expect(callsTo("GET", "/api/flows/runs?team_id=t1")).toHaveLength(1));
    await waitFor(() => expect(callsTo("GET", "/api/flows/runs?team_id=t2")).toHaveLength(1));
  });

  it("filters by project dropdown and by keyword search", async () => {
    setupRoutes();
    render(<GlobalTasksBoard teams={[team1, team2]} onOpenProject={vi.fn()} />);
    expect(await screen.findByText("完成接口文档")).toBeTruthy();

    const select = screen.getByLabelText("按项目筛选");
    fireEvent.change(select, { target: { value: "t2" } });
    expect(screen.queryByText("完成接口文档")).toBeNull();
    expect(screen.queryByText("汇总日报")).toBeNull();
    expect(screen.getByText("回访重点客户")).toBeTruthy();
    expect(screen.getByText("生成周度简报")).toBeTruthy();

    fireEvent.change(select, { target: { value: "all" } });
    expect(screen.getByText("完成接口文档")).toBeTruthy();

    const search = screen.getByPlaceholderText("搜索事项或流程运行");
    fireEvent.change(search, { target: { value: "接口" } });
    expect(screen.getByText("完成接口文档")).toBeTruthy();
    expect(screen.queryByText("汇总日报")).toBeNull();
    expect(screen.queryByText("回访重点客户")).toBeNull();

    fireEvent.change(search, { target: { value: "市场运营" } });
    expect(screen.getByText("回访重点客户")).toBeTruthy();
    expect(screen.queryByText("完成接口文档")).toBeNull();
  });

  it("accepts a submitted work item inline and moves its card to the done column", async () => {
    setupRoutes();
    render(<GlobalTasksBoard teams={[team1, team2]} onOpenProject={vi.fn()} />);
    expect(await screen.findByText("完成接口文档")).toBeTruthy();
    expect(within(column("review")).getByText("完成接口文档")).toBeTruthy();

    fireEvent.click(within(column("review")).getByRole("button", { name: "验收通过" }));

    await waitFor(() => expect(callsTo("POST", "/api/groups/g1/work-items/wi-1/accept")).toHaveLength(1));
    expect(JSON.parse(String(callsTo("POST", "/api/groups/g1/work-items/wi-1/accept")[0][1]?.body))).toEqual({
      expected_version: 1,
    });
    await waitFor(() => expect(within(column("done")).getByText("完成接口文档")).toBeTruthy());
    expect(within(column("review")).queryByText("完成接口文档")).toBeNull();
  });

  it("renders the table view with a project column and opens projects by source", async () => {
    setupRoutes();
    const onOpenProject = vi.fn();
    render(<GlobalTasksBoard teams={[team1, team2]} onOpenProject={onOpenProject} />);
    expect(await screen.findByText("完成接口文档")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "表格" }));
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "所属项目" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "任务名称" })).toBeTruthy();

    const wiRow = screen.getByText("完成接口文档").closest("tr");
    if (!wiRow) throw new Error("work item row not found");
    expect(within(wiRow).getByText("研发交付项目")).toBeTruthy();
    fireEvent.click(within(wiRow).getByRole("button", { name: "进入项目" }));
    expect(onOpenProject).toHaveBeenCalledWith("t1", "tasks");

    const flowRow = screen.getByText("汇总日报").closest("tr");
    if (!flowRow) throw new Error("flow row not found");
    fireEvent.click(within(flowRow).getByRole("button", { name: "进入项目" }));
    expect(onOpenProject).toHaveBeenCalledWith("t1", "flows");
  });

  it("keeps other projects visible when one project fails, and skips flow runs when the flag is off", async () => {
    setupRoutes({ failTeam2: true });
    render(<GlobalTasksBoard teams={[team1, team2]} onOpenProject={vi.fn()} />);
    expect(await screen.findByText("完成接口文档")).toBeTruthy();
    expect(screen.getByText("汇总日报")).toBeTruthy();
    await waitFor(() => expect(callsTo("GET", "/api/groups/g2/work-items").length).toBeGreaterThan(0));

    cleanup();
    flowFlags.FLOW_CANVAS_ENTRY_ENABLED = false;
    routes.clear();
    setupRoutes();
    studioFetchMock.mockClear();
    render(<GlobalTasksBoard teams={[team1, team2]} onOpenProject={vi.fn()} />);
    expect(await screen.findByText("完成接口文档")).toBeTruthy();
    expect(screen.queryByText("汇总日报")).toBeNull();
    const flowCalls = (studioFetchMock.mock.calls as Call[]).filter((call) =>
      String(call[0]).includes("/api/flows/runs"),
    );
    expect(flowCalls).toHaveLength(0);
  });
});
