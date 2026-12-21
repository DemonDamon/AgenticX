/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import { TeamSpaceView } from "./TeamSpaceView";
import type { Team, TeamMember } from "./api";

const { studioFetchMock, openGroupPaneMock, flowFlags } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
  openGroupPaneMock: vi.fn(),
  flowFlags: { FLOW_CANVAS_ENTRY_ENABLED: true },
}));

vi.mock("../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

vi.mock("./flows/flow-flags", () => flowFlags);

vi.mock("../../hooks/usePaneNavigation", () => ({
  usePaneNavigation: () => ({
    openGroupPane: (...args: unknown[]) => openGroupPaneMock(...args),
    openMetaOrAvatarPane: vi.fn(),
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

    // Create personal project sends auto_create_group: true and enters the project workspace.
    fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
    const dialog = screen.getByRole("dialog", { name: "新建项目" });
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "新个人项目" } });
    fireEvent.change(within(dialog).getByLabelText("项目目标"), { target: { value: "验证自动建群" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "创建" }));

    await waitFor(() => expect(callsTo("POST", "/api/teams")).toHaveLength(1));
    expect(JSON.parse(String(callsTo("POST", "/api/teams")[0][1]?.body))).toEqual({
      name: "新个人项目",
      description: "验证自动建群",
      norms: "",
      auto_create_group: true,
      actor: "local-owner",
    });
    expect(await screen.findByRole("button", { name: "进入项目群聊" })).toBeTruthy();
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

    render(<TeamSpaceView />);
    fireEvent.click(await screen.findByText("研发交付项目"));

    // 1. Dialogue tab
    const enterChat = await screen.findByRole("button", { name: "进入项目群聊" });
    fireEvent.click(enterChat);
    expect(openGroupPaneMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "g1", name: "研发交付项目" }),
    );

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

    // 5. Project Settings tab
    fireEvent.click(screen.getByRole("button", { name: "项目配置" }));
    expect(await screen.findByText("开发工程师")).toBeTruthy();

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
});
