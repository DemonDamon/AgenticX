/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import { TeamSpaceView } from "./TeamSpaceView";
import type { Team, TeamMember } from "./api";

const { studioFetchMock, openGroupPaneMock, openTeamAssistantPaneMock, openMetaOrAvatarPaneMock, flowFlags } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
  openGroupPaneMock: vi.fn(),
  openTeamAssistantPaneMock: vi.fn(),
  openMetaOrAvatarPaneMock: vi.fn(),
  flowFlags: { FLOW_CANVAS_ENTRY_ENABLED: true },
}));

vi.mock("../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

vi.mock("./flows/flow-flags", () => flowFlags);

vi.mock("../../hooks/usePaneNavigation", () => ({
  usePaneNavigation: () => ({
    openGroupPane: (...args: unknown[]) => openGroupPaneMock(...args),
    openTeamAssistantPane: (...args: unknown[]) => openTeamAssistantPaneMock(...args),
    openMetaOrAvatarPane: (...args: unknown[]) => openMetaOrAvatarPaneMock(...args),
    newMetaTask: vi.fn(),
  }),
}));

vi.mock("../graph/RunGraphCanvas", () => ({
  RunGraphCanvas: () => null,
}));

const teamBound: Team = {
  id: "t1",
  scope: "local",
  name: "研发交付项目",
  description: "核心版本研发与发布",
  norms: "先写测试再写代码",
  repo_bindings: [{ path: "/workspace/app", kind: "git" }],
  cloud_env: {},
  created_by: "local-owner",
  created_at: "2026-12-20T08:00:00+00:00",
  updated_at: "2026-12-20T08:00:00+00:00",
  group_id: "g1",
};

const teamLegacy: Team = {
  ...teamBound,
  id: "t2",
  name: "旧本机项目",
  description: "尚未绑定群聊",
  group_id: undefined,
};

const memberDev: TeamMember = {
  team_id: "t1",
  member_id: "m1",
  member_kind: "agent",
  avatar_id: "av-1",
  user_id: "",
  role_key: "dev",
  role_name: "开发工程师",
  mentor_user_id: "local-owner",
  co_mentors: [],
  card_version: 1,
  card: { prompt: "负责实现", tools: [], skills: [], brains: [] },
  card_history: [],
};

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

function okText(body: string) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => ({}),
    text: async () => body,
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

function unifiedTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "task",
    source: "work_item",
    id: "wi-1",
    title: "完成接口文档",
    status: "review",
    raw_status: "submitted",
    initiator_kind: "human",
    initiator_id: "local-owner",
    initiator_name: "我",
    owner_kind: "avatar",
    owner_id: "av-1",
    owner_name: "研发一号",
    group_id: "g1",
    group_name: "研发交付项目",
    group_kind: "main",
    session_id: "",
    created_at_ts: 1766189400,
    updated_at_ts: 1766189700,
    artifact_paths: [],
    source_preview: "",
    version: 1,
    ...overrides,
  };
}

function overviewBody(
  tasks: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ok: true,
    team: {
      id: "t1",
      name: "研发交付项目",
      description: teamBound.description,
      norms: teamBound.norms,
      group_id: "g1",
      scope: "local",
    },
    groups: [
      {
        group_id: "g1",
        name: "研发交付项目",
        group_kind: "main",
        avatar_ids: ["av-1"],
        running_agents: [],
        running_session_ids: [],
      },
      {
        group_id: "g-disc",
        name: "方案讨论组",
        group_kind: "sub",
        avatar_ids: ["av-1"],
        running_agents: [{ agent_id: "av-1", avatar_name: "研发一号" }],
        running_session_ids: ["sess-disc"],
      },
    ],
    tasks,
    running_tasks: tasks.filter((task) => task.status === "in_progress"),
    recent_artifacts: [
      {
        artifact_id: "art-1",
        path: "docs/spec.md",
        title: "技术方案",
        mime: "text/markdown",
        source_kind: "flow_run",
        source_run: "r1",
        source_member: "m1",
        source_session: "sess-1",
        created_at_ts: 1766189700,
      },
    ],
    stats: {
      member_count: 2,
      group_count: 2,
      task_count: tasks.length,
      in_progress_count: tasks.filter((task) => task.status === "in_progress").length,
      review_count: tasks.filter((task) => task.status === "review").length,
      done_count: tasks.filter((task) => task.status === "done").length,
      artifact_count: 1,
    },
    degraded: [],
    ...extra,
  };
}

function callsTo(method: string, path: string): Call[] {
  return (studioFetchMock.mock.calls as Call[]).filter(
    (call) => call[0] === path && (call[1]?.method ?? "GET") === method,
  );
}

describe("Project Space overview and 5-tab personal workspace", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    flowFlags.FLOW_CANVAS_ENTRY_ENABLED = true;
    openGroupPaneMock.mockReset();
    openTeamAssistantPaneMock.mockReset();
    openMetaOrAvatarPaneMock.mockReset();
    // Mirror the real hook contract: stayInProjectShell flips the store flag.
    const applyStayFlag = (...args: unknown[]) => {
      const opts = args[args.length - 1] as { stayInProjectShell?: boolean } | undefined;
      if (opts?.stayInProjectShell) {
        useAppStore.getState().setProjectShellChatActive(true);
      }
    };
    openGroupPaneMock.mockImplementation(applyStayFlag);
    openTeamAssistantPaneMock.mockImplementation(applyStayFlag);
    openMetaOrAvatarPaneMock.mockImplementation(applyStayFlag);
    routes.clear();
    studioFetchMock.mockReset();
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const handler = routes.get(`${init?.method ?? "GET"} ${path}`);
      return handler ? handler(init) : errJson(500, `unexpected ${init?.method ?? "GET"} ${path}`);
    });
    useAppStore.setState({
      apiBase: "http://studio.test",
      apiToken: "tok",
      mainView: "teams",
      pendingTeamOpen: null,
      projectShellChatActive: false,
      activeProjectId: null,
      avatars: [{ id: "av-1", name: "研发一号", role: "开发", avatarUrl: "", pinned: false, createdBy: "manual" }],
      groups: [
        { id: "g1", name: "研发交付项目", avatarIds: ["av-1"], routing: "intelligent" },
        { id: "g-legacy", name: "历史讨论群", avatarIds: ["av-1"], routing: "intelligent" },
      ],
    });
    vi.stubGlobal("agenticxDesktop", {
      loadEnterpriseAccount: vi.fn().mockResolvedValue({ ok: true, loggedIn: true, email: "u@test", portalUrl: "https://p.test" }),
      onEnterpriseAccountChanged: vi.fn(() => vi.fn()),
      collabProjectList: vi.fn().mockResolvedValue({
        ok: true,
        data: {
          projects: [
            {
              id: "ep-1",
              name: "企业交付项目",
              instructions: "跨团队客户交付",
              main_room_id: "r-main",
              member_count: 5,
              created_at: "2026-12-20T08:00:00Z",
              updated_at: "2026-12-20T08:00:00Z",
            },
          ],
        },
      }),
      collabRoomList: vi.fn().mockResolvedValue({ ok: true, data: { rooms: [] } }),
      loadAutomationTasks: vi.fn().mockResolvedValue({ ok: true, tasks: [] }),
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function openProjectSettings() {
    const trigger = document.querySelector('[aria-haspopup="menu"]');
    if (!trigger) throw new Error("project switcher trigger not found");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "项目配置" }));
  }

  it("lands on Project Space overview instead of jumping straight into Agent Flow, filters personal and collab projects, and creates a personal project with 1:1 group binding", async () => {
    const createdTeam: Team = {
      ...teamBound,
      id: "t-new",
      name: "新个人项目",
      description: "验证自动建群",
      group_id: "g-new",
    };
    let created = false;
    route("GET", "/api/teams", () => okJson({ teams: created ? [teamBound, createdTeam] : [teamBound] }));
    route("POST", "/api/teams", () => {
      created = true;
      return okJson({ team: createdTeam });
    });
    route("GET", "/api/teams/t-new", () => okJson({ team: createdTeam, members: [] }));

    render(<TeamSpaceView />);
    expect(await screen.findByRole("heading", { name: "项目空间" })).toBeTruthy();
    expect(screen.getByText("研发交付项目")).toBeTruthy();
    expect(screen.getByText("企业交付项目")).toBeTruthy();
    // Legacy unassigned group chats are tucked inside a collapsed drawer, NOT flat project cards.
    expect(screen.queryByText("历史讨论群")).toBeNull();
    const legacyToggle = screen.getByRole("button", { name: "未归属的历史群聊（1）" });
    expect(legacyToggle.getAttribute("aria-expanded")).toBe("false");
    // Should NOT jump into Agent Flow list automatically on landing.
    expect(screen.queryByRole("heading", { name: "Agent Flow" })).toBeNull();

    // Filter to collaborative projects only.
    fireEvent.click(screen.getByRole("button", { name: "协作项目" }));
    expect(screen.getByText("企业交付项目")).toBeTruthy();
    expect(screen.queryByText("研发交付项目")).toBeNull();
    expect(screen.queryByRole("button", { name: "未归属的历史群聊（1）" })).toBeNull();

    // Filter to personal projects only and expand legacy drawer.
    fireEvent.click(screen.getByRole("button", { name: "个人项目" }));
    expect(screen.getByText("研发交付项目")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "未归属的历史群聊（1）" }));
    expect(screen.getByText("历史讨论群")).toBeTruthy();
    expect(screen.queryByText("企业交付项目")).toBeNull();

    // Create personal project 输出极简弹窗：仅头像 + 名称（含 0/20），无目标/规范字段。
    fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
    const dialog = screen.getByRole("dialog", { name: "新建项目" });
    expect(within(dialog).getByText("0/20")).toBeTruthy();
    expect(within(dialog).queryByLabelText("项目目标")).toBeNull();
    expect(within(dialog).queryByLabelText(/工作规范/)).toBeNull();
    expect(within(dialog).queryByPlaceholderText(/一句话说明项目要交付什么成果/)).toBeNull();
    // 切换预设头像（暖阳山脊）后提交，avatar_url 透传 preset key。
    fireEvent.click(within(dialog).getByRole("button", { name: "暖阳山脊" }));
    fireEvent.change(within(dialog).getByPlaceholderText("请输入项目名称"), {
      target: { value: "新个人项目" },
    });
    expect(within(dialog).getByText("5/20")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "创建" }));

    await waitFor(() => expect(callsTo("POST", "/api/teams")).toHaveLength(1));
    expect(JSON.parse(String(callsTo("POST", "/api/teams")[0][1]?.body))).toEqual({
      name: "新个人项目",
      avatar_url: "preset:dunes",
      auto_create_group: true,
      actor: "local-owner",
    });
    // Creating a project lands inside the three-column shell with the team assistant auto-opened.
    expect(await screen.findByTestId("project-shell-chat-slot")).toBeTruthy();
    expect(screen.getByTestId("project-shell-sidebar")).toBeTruthy();
    await waitFor(() =>
      expect(openTeamAssistantPaneMock).toHaveBeenCalledWith(
        expect.objectContaining({ id: "t-new" }),
        { stayInProjectShell: true },
      ),
    );
    expect(useAppStore.getState().projectShellChatActive).toBe(true);
  });

  it("navigates all 5 tabs in a personal project: dialogue, tasks board/table with accept, flows, artifacts preview, and settings", async () => {
    let itemStatus = "submitted";
    route("GET", "/api/teams", () => okJson({ teams: [teamBound] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamBound, members: [memberDev] }));
    route("GET", "/api/groups/g1/work-items", () =>
      okJson({
        items: [
          {
            id: "wi-1",
            group_id: "g1",
            title: "完成接口文档",
            status: itemStatus,
            owner_kind: "avatar",
            owner_id: "av-1",
            definition_of_done: "通过评审",
            artifact_paths: [],
            blocked_by: [],
            version: 1,
          },
        ],
      }),
    );
    route("POST", "/api/groups/g1/work-items/wi-1/accept", () => {
      itemStatus = "accepted";
      return okJson({
        item: {
          id: "wi-1",
          group_id: "g1",
          title: "完成接口文档",
          status: "accepted",
          owner_kind: "avatar",
          owner_id: "av-1",
          definition_of_done: "通过评审",
          artifact_paths: [],
          blocked_by: [],
          version: 2,
        },
      });
    });
    route("GET", "/api/flows/runs?team_id=t1", () =>
      okJson({
        runs: [
          {
            run_id: "r1",
            team_id: "t1",
            flow_id: "f1",
            flow_version: "1.1.0",
            status: "running",
            current_node_id: "step_1",
            definition: { version: "1.1.0", nodes: [{ id: "step_1", type: "prompt", name: "汇总日报", config: {} }], edges: [] },
            node_runs: {},
            artifact_refs: [],
            returns: [],
            error: null,
            created_by: "local-owner",
            created_at: "2026-12-20T10:00:00Z",
            updated_at: "2026-12-20T10:00:00Z",
            trigger_type: "manual",
          },
        ],
      }),
    );
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [] }));
    route("GET", "/api/teams/t1/artifacts", () =>
      okJson({
        artifacts: [
          {
            team_id: "t1",
            artifact_id: "art-1",
            path: "docs/spec.md",
            title: "技术方案",
            mime: "text/markdown",
            digest: "abc",
            version: 1,
            source_kind: "flow_run",
            source_run: "r1",
            source_member: "m1",
            created_at: "2026-12-20T10:05:00Z",
          },
        ],
      }),
    );
    route("GET", "/api/teams/t1/artifacts/art-1/content", () => okText("# 技术方案正文"));
    route("GET", "/api/teams/t1/overview?limit=100", () =>
      okJson(
        overviewBody([
          unifiedTask({
            status: itemStatus === "accepted" ? "done" : "review",
            raw_status: itemStatus,
            version: itemStatus === "accepted" ? 2 : 1,
          }),
          unifiedTask({
            source: "flow_run",
            id: "r1",
            title: "汇总日报",
            status: "in_progress",
            raw_status: "running",
            owner_kind: "meta",
            owner_id: "",
            owner_name: "Machi",
            group_id: "",
            group_name: "",
            group_kind: "",
            version: undefined,
          }),
        ]),
      ),
    );

    render(<TeamSpaceView />);
    fireEvent.click(await screen.findByText("研发交付项目"));

    // 1. Overview banner enters the main group chat without leaving the project shell.
    const enterChat = await screen.findByRole("button", { name: "进入项目群聊" });
    fireEvent.click(enterChat);
    expect(openGroupPaneMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "g1", name: "研发交付项目" }),
      { stayInProjectShell: true },
    );
    expect(screen.getByTestId("project-shell-chat-slot")).toBeTruthy();
    // Back to the workbench to continue the tab tour.
    fireEvent.click(within(screen.getByTestId("project-shell-sidebar")).getByRole("button", { name: /工作台/ }));
    expect(useAppStore.getState().projectShellChatActive).toBe(false);

    // 2. Tasks tab (Kanban + accept + Table toggle)
    fireEvent.click(screen.getByRole("button", { name: "任务总览" }));
    expect(await screen.findByText("完成接口文档")).toBeTruthy();
    expect(screen.getByText("汇总日报")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "验收通过" }));
    await waitFor(() => expect(callsTo("POST", "/api/groups/g1/work-items/wi-1/accept")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "表格" }));
    expect(screen.getByRole("table")).toBeTruthy();

    // 3. Agent Flow tab
    fireEvent.click(screen.getByRole("button", { name: "Agent Flow" }));
    expect(await screen.findByRole("heading", { name: "Agent Flow" })).toBeTruthy();

    // 4. Artifacts tab + content preview
    fireEvent.click(screen.getByRole("button", { name: "产物空间" }));
    expect(await screen.findByText("技术方案")).toBeTruthy();
    fireEvent.click(screen.getByText("技术方案"));
    expect(await screen.findByText("# 技术方案正文")).toBeTruthy();

    // 5. Project Settings via the switcher menu in the shell sidebar
    openProjectSettings();
    expect((await screen.findAllByText("开发工程师")).length).toBeGreaterThan(0);

    // Back to Project Space overview
    fireEvent.click(screen.getByRole("button", { name: "返回项目空间" }));
    expect(await screen.findByRole("heading", { name: "项目空间" })).toBeTruthy();
  });

  it("lets a legacy personal project without group_id bind a dedicated group via ensure-group", async () => {
    const bound = { ...teamLegacy, group_id: "g-bound" };
    route("GET", "/api/teams", () => okJson({ teams: [teamLegacy] }));
    route("GET", "/api/teams/t2", () => okJson({ team: teamLegacy, members: [] }));
    route("POST", "/api/teams/t2/ensure-group", () =>
      okJson({ team: bound, group: { id: "g-bound", name: teamLegacy.name, avatar_ids: [] } }),
    );

    render(<TeamSpaceView />);
    fireEvent.click(await screen.findByText("旧本机项目"));
    fireEvent.click(await screen.findByRole("button", { name: "开通项目群聊" }));
    await waitFor(() => expect(callsTo("POST", "/api/teams/t2/ensure-group")).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "进入项目群聊" })).toBeTruthy();
  });

  it("opens the project overview via pendingTeamOpen and renders all five zones", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamBound] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamBound, members: [memberDev] }));
    const runningChat = unifiedTask({
      source: "chat_session",
      id: "chat-1",
      title: "运行中的聊天任务",
      status: "in_progress",
      raw_status: "running",
      group_id: "g-disc",
      group_name: "方案讨论组",
      group_kind: "sub",
      session_id: "sess-disc",
      version: undefined,
    });
    route("GET", "/api/teams/t1/overview?limit=30", () =>
      okJson(overviewBody([runningChat, unifiedTask({})])),
    );
    useAppStore.setState({
      pendingTeamOpen: { team_id: "t1", tab: "overview", nonce: 41 },
    });

    render(<TeamSpaceView />);

    expect((await screen.findAllByText("运行中的聊天任务")).length).toBeGreaterThan(0);
    expect(screen.getByText("群组情况")).toBeTruthy();
    expect(screen.getByText("正在运行")).toBeTruthy();
    expect(screen.getByText("最近任务")).toBeTruthy();
    expect(screen.getByText("最近产物")).toBeTruthy();
    expect(screen.getAllByText("方案讨论组").length).toBeGreaterThan(0);
    expect(screen.getByText("技术方案")).toBeTruthy();
    expect(screen.getByText("完成接口文档")).toBeTruthy();
    // FR-2：任务行无技术来源徽标，专家名与状态点前置可见。
    expect(screen.queryByText("图任务")).toBeNull();
    expect(screen.getAllByText("研发一号").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("task-status-dot").length).toBeGreaterThan(0);
    // Stats header: members / groups / in-progress / artifacts.
    expect(screen.getByText("产物数")).toBeTruthy();
  });

  it("shows a visible degraded hint when the overview reports degraded partitions", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamBound] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamBound, members: [memberDev] }));
    route("GET", "/api/teams/t1/overview?limit=30", () =>
      okJson(overviewBody([], { degraded: ["work_items"], recent_artifacts: [] })),
    );
    useAppStore.setState({
      pendingTeamOpen: { team_id: "t1", tab: "overview", nonce: 42 },
    });

    render(<TeamSpaceView />);

    expect(await screen.findByText(/部分数据源暂不可用/)).toBeTruthy();
    expect(screen.getByText(/部分数据源暂不可用：正式事项/)).toBeTruthy();
    expect(screen.getByText("任务生成的文档、代码等会自动保存在这里")).toBeTruthy();
  });

  it("shows discussion-group formal items and running chat tasks in the task board, with actions only on formal rows", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamBound] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamBound, members: [memberDev] }));
    route("GET", "/api/groups/g1/work-items", () => okJson({ items: [] }));
    route("GET", "/api/flows/runs?team_id=t1", () => okJson({ runs: [] }));
    route("GET", "/api/teams/t1/artifacts", () => okJson({ artifacts: [] }));
    route("GET", "/api/teams/t1/assistant", () => okJson({ assistant: {} }));
    const formalDisc = unifiedTask({
      id: "wi-disc",
      title: "讨论组正式事项",
      status: "review",
      raw_status: "submitted",
      group_id: "g-disc",
      group_name: "方案讨论组",
      group_kind: "sub",
      version: 3,
    });
    const runningChat = unifiedTask({
      source: "chat_session",
      id: "chat-1",
      title: "运行中的聊天任务",
      status: "in_progress",
      raw_status: "running",
      group_id: "g-disc",
      group_name: "方案讨论组",
      group_kind: "sub",
      session_id: "sess-disc",
      version: undefined,
    });
    route("GET", "/api/teams/t1/overview?limit=100", () =>
      okJson(overviewBody([formalDisc, runningChat])),
    );
    route("POST", "/api/groups/g-disc/work-items/wi-disc/accept", () =>
      okJson({
        item: {
          id: "wi-disc",
          group_id: "g-disc",
          title: "讨论组正式事项",
          status: "accepted",
          owner_kind: "avatar",
          owner_id: "av-1",
          definition_of_done: "",
          artifact_paths: [],
          blocked_by: [],
          version: 4,
        },
      }),
    );

    render(<TeamSpaceView />);
    fireEvent.click(await screen.findByText("研发交付项目"));
    fireEvent.click(await screen.findByRole("button", { name: "任务总览" }));

    expect(await screen.findByText("讨论组正式事项")).toBeTruthy();
    expect(screen.getByText("运行中的聊天任务")).toBeTruthy();
    // FR-2：看板卡片无技术来源徽标，专家名与状态点可见。
    expect(screen.queryByText("图任务")).toBeNull();
    expect(screen.getAllByText("研发一号").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("task-status-dot").length).toBeGreaterThan(0);
    const acceptButtons = screen.getAllByRole("button", { name: "验收通过" });
    expect(acceptButtons).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "打开流程" })).toBeNull();

    fireEvent.click(acceptButtons[0]);
    await waitFor(() =>
      expect(callsTo("POST", "/api/groups/g-disc/work-items/wi-disc/accept")).toHaveLength(1),
    );
    expect(JSON.parse(String(callsTo("POST", "/api/groups/g-disc/work-items/wi-disc/accept")[0][1]?.body))).toEqual({
      expected_version: 3,
    });
  });

  it("shows four settings nav sections and switches between norms, repos and env", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamBound] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamBound, members: [memberDev] }));

    render(<TeamSpaceView />);
    fireEvent.click(await screen.findByText("研发交付项目"));
    await screen.findByTestId("project-shell-sidebar");
    openProjectSettings();

    expect(await screen.findByRole("button", { name: "项目概览" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "项目工作规范" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "代码仓库 / 目录" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "云端开发环境" })).toBeTruthy();
    // Overview is default and shows members.
    expect(screen.getAllByText("开发工程师").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "项目工作规范" }));
    expect(screen.getByLabelText("项目目标")).toBeTruthy();
    expect((screen.getByLabelText("项目目标") as HTMLInputElement).value).toBe(teamBound.description);
    expect((screen.getByLabelText("团队规范") as HTMLTextAreaElement).value).toBe(teamBound.norms);
    expect(screen.queryByText("代码仓库与工作目录")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "代码仓库 / 目录" }));
    expect(screen.getByText("代码仓库与工作目录")).toBeTruthy();
    expect(screen.getByRole("button", { name: "选择本地目录" })).toBeTruthy();
    expect(screen.queryByLabelText("团队规范")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "云端开发环境" }));
    expect(screen.getByText("云端运行环境配置")).toBeTruthy();
    expect(screen.queryByText("代码仓库与工作目录")).toBeNull();
  });

  it("project overview edits assistant name, preset avatar and inline project name, and topbar opens team assistant", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamBound] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamBound, members: [memberDev] }));
    route("PATCH", "/api/teams/t1", (init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const { actor: _actor, ...patch } = body;
      return okJson({ team: { ...teamBound, ...patch } });
    });
    route("PUT", "/api/teams/t1/assistant", (init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return okJson({ assistant: { name: body.name } });
    });

    render(<TeamSpaceView />);
    fireEvent.click(await screen.findByText("研发交付项目"));
    await screen.findByTestId("project-shell-sidebar");
    fireEvent.click(screen.getByRole("button", { name: /团队助理/ }));
    expect(openTeamAssistantPaneMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t1" }),
      { stayInProjectShell: true },
    );
    expect(screen.getByTestId("project-shell-chat-slot")).toBeTruthy();

    openProjectSettings();
    expect((await screen.findAllByText("开发工程师")).length).toBeGreaterThan(0);

    // Inline rename via pencil.
    fireEvent.click(screen.getByRole("button", { name: "编辑项目名称" }));
    fireEvent.change(screen.getByLabelText("项目名称"), { target: { value: "研发交付项目二期" } });
    fireEvent.click(screen.getByRole("button", { name: "保存项目名称" }));
    await waitFor(() => expect(callsTo("PATCH", "/api/teams/t1")).toHaveLength(1));
    expect(JSON.parse(String(callsTo("PATCH", "/api/teams/t1")[0][1]?.body))).toEqual({
      name: "研发交付项目二期",
      actor: "local-owner",
    });

    // Preset avatar picker.
    fireEvent.click(screen.getByRole("button", { name: "更换项目头像" }));
    fireEvent.click(await screen.findByRole("button", { name: "暖阳山脊" }));
    await waitFor(() => expect(callsTo("PATCH", "/api/teams/t1")).toHaveLength(2));
    expect(JSON.parse(String(callsTo("PATCH", "/api/teams/t1")[1][1]?.body))).toEqual({
      avatar_url: "preset:dunes",
      actor: "local-owner",
    });

    // Team assistant display name.
    const assistantInput = screen.getByLabelText("团队助理称呼") as HTMLInputElement;
    expect(assistantInput.value).toBe("团队助理");
    fireEvent.change(assistantInput, { target: { value: "团长" } });
    fireEvent.click(screen.getByRole("button", { name: "保存团队助理称呼" }));
    await waitFor(() => expect(callsTo("PUT", "/api/teams/t1/assistant")).toHaveLength(1));
    expect(JSON.parse(String(callsTo("PUT", "/api/teams/t1/assistant")[0][1]?.body))).toEqual({
      name: "团长",
      actor: "local-owner",
    });
  });

  it("shell navigation: group/assistant/DM open chat in-shell, workbench/roster/settings reset chat flag", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamBound] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamBound, members: [memberDev] }));
    route("GET", "/api/teams/t1/groups", () =>
      okJson({
        groups: [
          { id: "g1", name: "研发交付项目", avatar_ids: ["av-1"], routing: "intelligent", group_kind: "main" },
          { id: "g-disc", name: "方案讨论组", avatar_ids: ["av-1"], routing: "intelligent", group_kind: "sub" },
        ],
      }),
    );
    const nowSec = Math.floor(Date.now() / 1000);
    route("GET", "/api/teams/t1/overview?limit=30", () =>
      okJson(
        overviewBody([], {
          assistant_preview: { preview: "助理预览一句话", last_activity_ts: nowSec, running: false },
          member_previews: {
            "av-1": { preview: "私聊预览一句话", last_activity_ts: nowSec, running: false },
          },
        }),
      ),
    );

    render(<TeamSpaceView />);
    fireEvent.click(await screen.findByText("研发交付项目"));
    const sidebar = await screen.findByTestId("project-shell-sidebar");
    expect(sidebar.className).toContain("w-[252px]");
    expect(await within(sidebar).findByText("助理预览一句话")).toBeTruthy();
    expect(within(sidebar).getByText("私聊预览一句话")).toBeTruthy();

    // Group → chat in shell
    fireEvent.click(within(sidebar).getByRole("button", { name: /方案讨论组/ }));
    expect(openGroupPaneMock).toHaveBeenCalledWith(
      { id: "g-disc", name: "方案讨论组", avatarIds: ["av-1"] },
      { stayInProjectShell: true },
    );
    expect(screen.getByTestId("project-shell-chat-slot")).toBeTruthy();
    expect(useAppStore.getState().projectShellChatActive).toBe(true);
    expect(mainViewStillTeams()).toBe(true);

    // Workbench → back to overview, chat flag reset
    fireEvent.click(within(sidebar).getByRole("button", { name: /工作台/ }));
    await waitFor(() => expect(screen.queryByTestId("project-shell-chat-slot")).toBeNull());
    expect(useAppStore.getState().projectShellChatActive).toBe(false);
    expect(screen.getAllByRole("button", { name: "任务总览" }).length).toBeGreaterThan(0);

    // Assistant → chat in shell
    fireEvent.click(within(sidebar).getByRole("button", { name: /团队助理/ }));
    expect(openTeamAssistantPaneMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t1" }),
      { stayInProjectShell: true },
    );
    expect(screen.getByTestId("project-shell-chat-slot")).toBeTruthy();
    expect(useAppStore.getState().projectShellChatActive).toBe(true);

    // DM → chat in shell (unique by its preview text)
    fireEvent.click(within(sidebar).getByRole("button", { name: /私聊预览一句话/ }));
    expect(openMetaOrAvatarPaneMock).toHaveBeenCalledWith("av-1", "研发一号", {
      stayInProjectShell: true,
    });
    expect(screen.getByTestId("project-shell-chat-slot")).toBeTruthy();

    // Roster → members panel, chat flag reset
    fireEvent.click(within(sidebar).getByRole("button", { name: /专家团队 · 花名册/ }));
    await waitFor(() => expect(screen.queryByTestId("project-shell-chat-slot")).toBeNull());
    expect(useAppStore.getState().projectShellChatActive).toBe(false);
    expect((await screen.findAllByText("开发工程师")).length).toBeGreaterThan(0);

    // Settings via switcher → four-column settings nav
    openProjectSettings();
    expect(await screen.findByRole("button", { name: "项目工作规范" })).toBeTruthy();
    expect(useAppStore.getState().projectShellChatActive).toBe(false);
  });
});

function mainViewStillTeams(): boolean {
  return useAppStore.getState().mainView === "teams";
}
