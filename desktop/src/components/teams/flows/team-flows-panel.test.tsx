/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../i18n/i18n";
import { useAppStore } from "../../../store";
import { TeamSpaceView } from "../TeamSpaceView";
import type { Team, TeamMember } from "../api";
import type { Flow, FlowDefinition } from "./flow-types";

const { studioFetchMock, flowFlags } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
  // Mutable holder so a single test can switch the entry flag off and restore it afterwards.
  flowFlags: { FLOW_CANVAS_ENTRY_ENABLED: true },
}));

vi.mock("../../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

vi.mock("./flow-flags", () => flowFlags);

// The panel test only cares about the list and the dialogs, so the real canvas never loads.
vi.mock("../../graph/RunGraphCanvas", () => ({
  RunGraphCanvas: () => null,
}));

const teamA: Team = {
  id: "t1",
  scope: "local",
  name: "研发组",
  description: "负责交付",
  norms: "先写测试",
  repo_bindings: [],
  cloud_env: {},
  created_by: "local-owner",
  created_at: "2026-12-18T08:00:00+00:00",
  updated_at: "2026-12-18T08:00:00+00:00",
};

const memberA: TeamMember = {
  team_id: "t1",
  member_id: "m1",
  member_kind: "agent",
  avatar_id: "av-1",
  user_id: "",
  role_key: "dev",
  role_name: "开发",
  mentor_user_id: "local-owner",
  co_mentors: [],
  card_version: 2,
  card: { prompt: "v2", tools: ["a"], skills: [], brains: [] },
  card_history: [
    {
      version: 1,
      card: { prompt: "v1", tools: [], skills: [], brains: [] },
      updated_by: "local-owner",
      updated_at: "2026-12-18T08:00:00+00:00",
    },
    {
      version: 2,
      card: { prompt: "v2", tools: ["a"], skills: [], brains: [] },
      updated_by: "local-owner",
      updated_at: "2026-12-18T09:00:00+00:00",
    },
  ],
};

const reviewer: TeamMember = { ...memberA, member_id: "m2", role_key: "test-engineer", role_name: "测试" };

const STARTER: FlowDefinition = {
  version: "1.1.0",
  nodes: [{ id: "start", type: "prompt", config: { instruction: "描述这一步要做什么" } }],
  edges: [],
};

const flowA: Flow = {
  flow_id: "f1",
  team_id: "t1",
  name: "评审流程",
  description: "",
  definition: STARTER,
  created_by: "local-owner",
  created_at: "2026-12-18T08:00:00+00:00",
  updated_at: "2026-12-18T08:00:00+00:00",
};

const DRAFT: FlowDefinition = {
  version: "1.1.0",
  nodes: [
    {
      id: "collect",
      type: "prompt",
      name: "收集输入",
      config: { instruction: "围绕目标收集必要的输入与上下文：写一份登录页面的测试用例" },
    },
    {
      id: "draft",
      type: "role_step",
      name: "起草",
      config: {
        agent_id: "m2",
        instruction: "以测试工程师的身份，按目标起草一份可评审的草稿：写一份登录页面的测试用例",
        output_contract: "一份可直接评审的草稿，区分事实、假设、风险与待确认项",
      },
    },
    {
      id: "confirm",
      type: "human_confirm",
      name: "人工确认",
      config: {
        approver: "local-owner",
        summary: "请确认草稿是否可以整理成产物。",
        allow_return: true,
        on_timeout: "wait",
      },
    },
    {
      id: "artifact",
      type: "artifact_out",
      name: "产物",
      config: {
        title_template: "草稿 {{date}}",
        path_template: "drafts/{{date}}/{{flow_id}}.md",
        source_node: "draft",
      },
    },
  ],
  edges: [
    { source: "collect", target: "draft" },
    { source: "draft", target: "confirm" },
    { source: "confirm", target: "artifact" },
    { source: "confirm", target: "draft", branch: "return" },
  ],
};

type Call = [string, (RequestInit & { headers?: Record<string, string> })?];
type Handler = (init?: RequestInit) => unknown;

const routes = new Map<string, Handler>();

function route(method: string, path: string, handler: Handler) {
  routes.set(`${method} ${path}`, handler);
}

function okJson(body: unknown) {
  return { ok: true, status: 200, statusText: "OK", json: async () => body, text: async () => JSON.stringify(body) };
}

function errJson(status: number, statusText: string, body: unknown) {
  return { ok: false, status, statusText, json: async () => body, text: async () => JSON.stringify(body) };
}

function errValidation(...errors: string[]) {
  return errJson(422, "Unprocessable Entity", { detail: { code: "invalid_flow_definition", errors } });
}

function callsTo(method: string, path: string): Call[] {
  return (studioFetchMock.mock.calls as Call[]).filter(
    (call) => call[0] === path && (call[1]?.method ?? "GET") === method,
  );
}

async function waitForCall(method: string, path: string): Promise<Call> {
  await waitFor(() => expect(callsTo(method, path).length).toBeGreaterThan(0));
  return callsTo(method, path)[0];
}

function bodyOf(call: Call): Record<string, unknown> {
  return JSON.parse(String(call[1]?.body)) as Record<string, unknown>;
}

function modalOf(title: string): HTMLElement {
  const heading = screen.getByRole("heading", { name: title });
  return heading.parentElement?.parentElement as HTMLElement;
}

function routeTeam(team: Team = teamA, members: TeamMember[] = [memberA]) {
  route("GET", "/api/teams", () => okJson({ teams: [team] }));
  route("GET", "/api/teams/t1", () => okJson({ team, members }));
}

async function openTeamDetail() {
  render(<TeamSpaceView />);
  fireEvent.click(await screen.findByText("研发组"));
  if (flowFlags.FLOW_CANVAS_ENTRY_ENABLED) {
    fireEvent.click(await screen.findByRole("button", { name: "Agent Flow" }));
    return screen.findByRole("heading", { name: "Agent Flow" });
  }
  fireEvent.click(await screen.findByRole("button", { name: "项目配置" }));
  return screen.findByRole("heading", { name: "成员" });
}

describe("TeamFlowsPanel", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    useAppStore.setState({ apiBase: "http://studio.test", apiToken: "tok", avatars: [] });
    flowFlags.FLOW_CANVAS_ENTRY_ENABLED = true;
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
    vi.stubGlobal("agenticxDesktop", { loadAutomationTasks: async () => ({ ok: true, tasks: [] }) });
    routes.clear();
    route("GET", "/api/flows/runs?team_id=t1", () => okJson({ runs: [] }));
    route("GET", "/api/flows/f1/runs?team_id=t1", () => okJson({ runs: [] }));
    route("POST", "/api/flows/compose", () => okJson({ name: "登录页测试", summary: "团队将先编写再评审", mode: "model", definition: DRAFT }));
    studioFetchMock.mockReset();
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const handler = routes.get(`${init?.method ?? "GET"} ${path}`);
      return handler ? handler(init) : errJson(500, "Error", { detail: `unexpected ${path}` });
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("listsFlowsUnderTeamDetailAndOpensOne", async () => {
    routeTeam();
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [flowA] }));

    await openTeamDetail();
    expect(screen.queryByRole("heading", { name: "成员" })).toBeNull();
    expect(await screen.findByText("评审流程")).toBeTruthy();
    fireEvent.click(screen.getByText("评审流程"));
    expect(await screen.findByText("暂无运行记录")).toBeTruthy();
    expect(screen.queryByText("节点配置")).toBeNull();
    expect(await screen.findByRole("button", { name: "返回流程列表" })).toBeTruthy();
    expect(callsTo("GET", "/api/flows?team_id=t1")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "删除流程" })).toBeTruthy();
  });

  it("showsUnavailableWhenFlowRouteIsMissing", async () => {
    routeTeam();
    route("GET", "/api/flows?team_id=t1", () => errJson(404, "Not Found", { detail: "Not Found" }));

    await openTeamDetail();
    expect(
      await screen.findByText(
        "流程接口不可用：Studio 没有提供流程接口（团队空间开关 AGX_TEAM_SPACE 已关闭，或当前 Studio 版本不包含流程接口）。团队空间的其它功能不受影响。",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "新建" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "切换项目" })).toBeTruthy();
  });

  it("showsReadOnlyFlowsForNonCreator", async () => {
    routeTeam({ ...teamA, created_by: "alice" });
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [flowA] }));

    await openTeamDetail();
    expect(await screen.findByText("当前操作者不是团队创建者，流程为只读。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "新建" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除流程" })).toBeNull();
    expect(await screen.findByRole("button", { name: "评审流程" })).toBeTruthy();
  });

  it("rejects blank descriptions and opens a saved preview instead of an editor", async () => {
    routeTeam();
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [] }));
    route("POST", "/api/flows/compose", () => okJson({ name: "周报", summary: "准备周报", mode: "rules", definition: STARTER }));
    route("POST", "/api/flows", () => okJson({ flow: { ...flowA, flow_id: "f2", name: "周报" } }));

    await openTeamDetail();
    fireEvent.click(await screen.findByRole("button", { name: "新建" }));
    const build = screen.getByRole("button", { name: "开始构建" }) as HTMLButtonElement;
    expect(build.disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "流程描述" }), { target: { value: "整理周报" } });
    fireEvent.click(build);

    expect(bodyOf(await waitForCall("POST", "/api/flows"))).toEqual({
      team_id: "t1",
      name: "周报",
      description: "整理周报",
      definition: STARTER,
      actor: "local-owner",
    });
    expect(await screen.findByText("流程已创建")).toBeTruthy();
    expect(screen.getByText("按规则生成")).toBeTruthy();
    expect(screen.getByRole("button", { name: "展开流程预览" })).toBeTruthy();
    expect(screen.queryByText("节点配置")).toBeNull();
    expect(screen.getByRole("button", { name: "返回流程列表" })).toBeTruthy();
    expect(callsTo("POST", "/api/flows")).toHaveLength(1);
  });

  it("keepsCreateDialogOpenAndListsValidationErrors", async () => {
    routeTeam();
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [] }));
    route("POST", "/api/flows", () =>
      errValidation("工作流须恰有一个入口节点，实际 2 个", "节点 b 的 agent_id 须为字符串"),
    );

    await openTeamDetail();
    fireEvent.click(await screen.findByRole("button", { name: "新建" }));
    fireEvent.change(screen.getByRole("textbox", { name: "流程描述" }), { target: { value: "坏流程" } });
    fireEvent.click(screen.getByRole("button", { name: "开始构建" }));

    await waitForCall("POST", "/api/flows");
    const dialog = screen.getByRole("dialog", { name: "新建 Agent Flow" });
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("工作流须恰有一个入口节点，实际 2 个");
    expect(alert.textContent).toContain("节点 b 的 agent_id 须为字符串");
    expect((screen.getByRole("textbox", { name: "流程描述" }) as HTMLTextAreaElement).value).toBe("坏流程");
    expect(callsTo("GET", "/api/flows?team_id=t1")).toHaveLength(1);
  });

  it("sends ordered agent mentions and saves the assistant definition", async () => {
    routeTeam(teamA, [memberA, reviewer]);
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [] }));
    route("POST", "/api/flows", () => okJson({ flow: { ...flowA, flow_id: "f3", name: "登录页测试", definition: DRAFT } }));

    await openTeamDetail();
    fireEvent.click(await screen.findByRole("button", { name: "新建" }));
    const description = "@开发 编写页面，然后 @测试 验收";
    fireEvent.change(screen.getByRole("textbox", { name: "流程描述" }), { target: { value: description } });
    fireEvent.click(screen.getByRole("button", { name: "开始构建" }));
    expect(bodyOf(await waitForCall("POST", "/api/flows/compose"))).toEqual({
      team_id: "t1", actor: "local-owner", description, agent_ids: ["m1", "m2"],
    });

    expect(bodyOf(await waitForCall("POST", "/api/flows"))).toEqual({
      team_id: "t1",
      name: "登录页测试",
      description,
      definition: DRAFT,
      actor: "local-owner",
    });
  });

  it("hidesFlowSectionAndSendsNoRequestWhenFlagIsOff", async () => {
    flowFlags.FLOW_CANVAS_ENTRY_ENABLED = false;
    routeTeam();

    await openTeamDetail();
    expect(screen.queryByRole("heading", { name: "Agent Flow" })).toBeNull();
    expect(
      (studioFetchMock.mock.calls as Call[]).filter((call) => call[0].startsWith("/api/flows")),
    ).toHaveLength(0);
  });

  it("separates received snapshots from local flows and rebuilds only after confirmation", async () => {
    routeTeam();
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [flowA] }));
    const share = { id: "s", name: "周报快照", team_name: "设计组", author_name: "小李", mine: false,
      description: "汇总周报", steps: [{ name: "汇总", role: "运营" }], trigger_type: "schedule" };
    vi.stubGlobal("agenticxDesktop", {
      loadEnterpriseAccount: async () => ({ ok: true, loggedIn: true }),
      listTeamFlowShares: async () => ({ ok: true, data: { shares: [share, { ...share, id: "me", mine: true, name: "旧快照" }] } }),
    });
    await openTeamDetail();
    await screen.findByText("周报快照");
    expect(screen.queryByText("旧快照")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "由我创建" }));
    expect(screen.queryByText("周报快照")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "共享给我" }));
    expect(screen.queryByText("评审流程")).toBeNull();
    fireEvent.click(screen.getByText("周报快照"));
    expect(screen.queryByRole("button", { name: "运行" })).toBeNull();
    fireEvent.click(screen.getByText("用此描述新建"));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "流程描述" }).value).toBe("汇总周报");
    expect(callsTo("POST", "/api/flows")).toHaveLength(0);
  });

  it("shows the correct schedule and latest run, and cleans only its own daily task", async () => {
    routeTeam();
    const task = { id: "flow-t1-f1", enabled: true, frequency: { type: "daily", time: "10:30" },
      action: { type: "run_flow", flow_id: "f1", team_id: "t1" } };
    const remove = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("agenticxDesktop", {
      loadAutomationTasks: async () => ({ ok: true, tasks: [task, { ...task, id: "separate" }] }),
      deleteAutomationTask: remove,
    });
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [flowA] }));
    route("GET", "/api/flows/runs?team_id=t1", () => okJson({ runs: [
      { team_id: "t1", flow_id: "f1", status: "succeeded", created_at: "2026-12-20T10:30:00Z" },
    ] }));
    route("DELETE", "/api/flows/f1?team_id=t1&actor=local-owner", () => okJson({ ok: true }));
    await openTeamDetail();
    await screen.findByText(/定时触发/);
    expect(screen.getByText(/已成功/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "删除流程" }));
    fireEvent.click(within(modalOf("删除流程")).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("flow-t1-f1"));
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("deletesFlowFromListAndRefreshes", async () => {
    routeTeam();
    const flowB: Flow = { ...flowA, flow_id: "f2", name: "发布流程" };
    let flows: Flow[] = [flowA, flowB];
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows }));
    const deletePath = "/api/flows/f2?team_id=t1&actor=local-owner";
    route("DELETE", deletePath, () => {
      flows = [flowA];
      return okJson({ ok: true });
    });

    await openTeamDetail();
    const item = (await screen.findByText("发布流程")).closest("tr") as HTMLElement;
    fireEvent.click(within(item).getByRole("button", { name: "更多操作" }));
    fireEvent.click(within(item).getByRole("button", { name: "删除流程" }));
    expect(await screen.findByText("删除流程「发布流程」？此操作无法撤销。")).toBeTruthy();
    fireEvent.click(within(modalOf("删除流程")).getByRole("button", { name: "删除" }));

    await waitForCall("DELETE", deletePath);
    expect(await screen.findByText("流程已删除")).toBeTruthy();
    await waitFor(() => expect(callsTo("GET", "/api/flows?team_id=t1")).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText("发布流程")).toBeNull());
    expect(screen.getByText("评审流程")).toBeTruthy();
    expect(screen.queryByText("删除流程「发布流程」？此操作无法撤销。")).toBeNull();
  });

  it("keepsDeleteDialogOpenAndShowsTextWhenDeleteFails", async () => {
    routeTeam();
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [flowA] }));
    const deletePath = "/api/flows/f1?team_id=t1&actor=local-owner";
    // 网络不通时 fetch 直接抛错，响应里没有接口错误可读。
    route("DELETE", deletePath, () => {
      throw new TypeError("Failed to fetch");
    });

    await openTeamDetail();
    await screen.findByText("评审流程");
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "删除流程" }));
    fireEvent.click(within(modalOf("删除流程")).getByRole("button", { name: "删除" }));
    await waitForCall("DELETE", deletePath);

    expect(await within(modalOf("删除流程")).findByText("流程删除失败")).toBeTruthy();
    expect(screen.queryByText("流程已删除")).toBeNull();
    expect(screen.getByText("评审流程")).toBeTruthy();
    expect(callsTo("GET", "/api/flows?team_id=t1")).toHaveLength(1);
  });

  it("reloadsFlowListAfterDeletingFromDetail", async () => {
    routeTeam();
    let flows: Flow[] = [flowA];
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows }));
    const deletePath = "/api/flows/f1?team_id=t1&actor=local-owner";
    route("DELETE", deletePath, () => {
      flows = [];
      return okJson({ ok: true });
    });

    await openTeamDetail();
    fireEvent.click(await screen.findByText("评审流程"));
    await screen.findByRole("button", { name: "返回流程列表" });
    expect(callsTo("GET", "/api/flows?team_id=t1")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "删除流程" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "删除流程" })).getByRole("button", { name: "删除" }));
    await waitForCall("DELETE", deletePath);

    await waitFor(() => expect(callsTo("GET", "/api/flows?team_id=t1")).toHaveLength(2));
    expect(
      await screen.findByText("把重复工作变成 Agent Flow"),
    ).toBeTruthy();
    expect(screen.queryByText("评审流程")).toBeNull();
  });
});
