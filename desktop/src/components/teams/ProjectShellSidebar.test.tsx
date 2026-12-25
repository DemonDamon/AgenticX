/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import { ProjectShellSidebar } from "./ProjectShellSidebar";
import type { ProjectGroup, Team, TeamMember, TeamOverview } from "./api";

vi.mock("../messages/ImBubble", () => ({
  ChatImAvatar: ({ label, avatarId }: { label: string; avatarId?: string }) => (
    <span data-testid="chat-im-avatar" data-avatar-id={avatarId ?? ""}>
      {label.slice(0, 1)}
    </span>
  ),
}));

const team: Team = {
  id: "t1",
  scope: "local",
  name: "研发交付项目",
  description: "核心版本研发与发布",
  norms: "先写测试再写代码",
  repo_bindings: [],
  cloud_env: {},
  created_by: "local-owner",
  created_at: "2026-12-20T08:00:00+00:00",
  updated_at: "2026-12-20T08:00:00+00:00",
  group_id: "g-main",
  assistant: { name: "团长", session_id: "sess-pm" },
};

const otherTeam: Team = { ...team, id: "t2", name: "市场增长项目" };

function member(overrides: Partial<TeamMember>): TeamMember {
  return {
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
    ...overrides,
  };
}

const members: TeamMember[] = [
  member({ member_id: "m1", avatar_id: "av-1", role_key: "dev", role_name: "开发工程师" }),
  member({ member_id: "m2", avatar_id: "av-2", role_key: "design", role_name: "体验设计师" }),
  member({ member_id: "m3", avatar_id: "", user_id: "u1", member_kind: "human", role_key: "pm", role_name: "产品经理" }),
];

const groups: ProjectGroup[] = [
  { id: "g-main", name: "研发交付项目", avatar_ids: ["av-1", "av-2"], routing: "intelligent", group_kind: "main" },
  { id: "g-disc", name: "方案讨论组", avatar_ids: ["av-1"], routing: "intelligent", group_kind: "sub" },
];

function todayTs(hour: number, minute: number): number {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return Math.floor(d.getTime() / 1000);
}

const overview: TeamOverview = {
  ok: true,
  team: { id: "t1", name: team.name, description: team.description, norms: team.norms, group_id: "g-main", scope: "local" },
  groups: [
    {
      group_id: "g-main",
      name: "研发交付项目",
      group_kind: "main",
      avatar_ids: ["av-1", "av-2"],
      running_agents: [],
      running_session_ids: [],
      last_sender: "研发一号",
      last_preview: "接口文档已更新",
      last_activity_ts: todayTs(10, 42),
    },
    {
      group_id: "g-disc",
      name: "方案讨论组",
      group_kind: "sub",
      avatar_ids: ["av-1"],
      running_agents: [{ agent_id: "av-1", avatar_name: "研发一号" }],
      running_session_ids: ["sess-disc"],
      last_sender: "",
      last_preview: "正在评审方案",
      last_activity_ts: todayTs(9, 15),
    },
  ],
  tasks: [],
  running_tasks: [],
  recent_artifacts: [],
  stats: { member_count: 3, group_count: 2, task_count: 0, in_progress_count: 0, review_count: 0, done_count: 0, artifact_count: 0 },
  degraded: [],
  assistant_preview: { preview: "已完成日报汇总", last_activity_ts: todayTs(11, 5), running: true },
  member_previews: {
    "av-1": { preview: "接口马上就好", last_activity_ts: todayTs(10, 42), running: false },
    "av-2": { preview: "设计稿已同步", last_activity_ts: todayTs(8, 30), running: false },
  },
};

describe("ProjectShellSidebar", () => {
  const callbacks = {
    onBack: vi.fn(),
    onSelectTeam: vi.fn(),
    onOpenWorkbench: vi.fn(),
    onOpenAssistant: vi.fn(),
    onOpenGroup: vi.fn(),
    onOpenDm: vi.fn(),
    onOpenRoster: vi.fn(),
    onOpenSettings: vi.fn(),
    onCreateGroup: vi.fn(),
  };

  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    Object.values(callbacks).forEach((fn) => fn.mockReset());
    useAppStore.setState({
      avatars: [
        { id: "av-1", name: "研发一号", role: "开发", avatarUrl: "", pinned: false, createdBy: "manual" },
        { id: "av-2", name: "设计师小林", role: "设计", avatarUrl: "", pinned: false, createdBy: "manual" },
      ],
    } as never);
  });

  afterEach(() => cleanup());

  function switcherTrigger(container: HTMLElement): HTMLElement {
    const el = container.querySelector('[aria-haspopup="menu"]');
    if (!el) throw new Error("switcher trigger not found");
    return el as HTMLElement;
  }

  function renderSidebar() {
    return render(
      <ProjectShellSidebar
        team={team}
        teams={[team, otherTeam]}
        members={members}
        groups={groups}
        overview={overview}
        canEdit
        activeSelection={{ kind: "workbench" }}
        {...callbacks}
      />,
    );
  }

  it("renders all six blocks: header, workbench, pinned assistant, groups, DMs and roster footer", () => {
    const { container } = renderSidebar();
    const root = screen.getByTestId("project-shell-sidebar");
    expect(root.className).toContain("w-[252px]");

    // 1. Header: back + switcher trigger
    expect(screen.getByRole("button", { name: "返回项目空间" })).toBeTruthy();
    expect(switcherTrigger(container).textContent).toContain("研发交付项目");

    // 2. Workbench card
    expect(screen.getByText("工作台")).toBeTruthy();
    expect(screen.getByText("概览 · 任务总览 · 产物空间 · Flow")).toBeTruthy();

    // 3. Pinned project assistant with preview
    expect(screen.getByText("置顶")).toBeTruthy();
    expect(screen.getByText("团长")).toBeTruthy();
    expect(screen.getByText("助理")).toBeTruthy();
    expect(screen.getByText("已完成日报汇总")).toBeTruthy();
    expect(container.querySelector('[data-testid="assistant-running-dot"]')).toBeTruthy();
    expect(root.querySelector(".agx-landing-panel")).toBeTruthy();

    // 4. Groups with stacked avatars, sender preview and main badge
    expect(screen.getByText("群聊 2")).toBeTruthy();
    expect(screen.getByText("研发一号：接口文档已更新")).toBeTruthy();
    expect(screen.getByText("正在评审方案")).toBeTruthy();
    expect(screen.getByText("主群")).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建讨论组" })).toBeTruthy();

    // 5. DMs with expert names, previews and compact time
    expect(screen.getByText("私聊")).toBeTruthy();
    expect(screen.getByText("研发一号")).toBeTruthy();
    expect(screen.getByText("接口马上就好")).toBeTruthy();
    expect(screen.getByText("设计师小林")).toBeTruthy();
    expect(screen.getByText("设计稿已同步")).toBeTruthy();
    expect(screen.getAllByText("10:42").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "管理或添加专家" })).toBeTruthy();

    // 6. Roster footer
    expect(screen.getByText("专家团队 · 花名册")).toBeTruthy();
    expect(within(root).getByText("3")).toBeTruthy();
  });

  it("fires callbacks for workbench, assistant, group, DM, roster, create-group and back", () => {
    renderSidebar();

    fireEvent.click(screen.getByRole("button", { name: "返回项目空间" }));
    expect(callbacks.onBack).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /工作台/ }));
    expect(callbacks.onOpenWorkbench).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /团长/ }));
    expect(callbacks.onOpenAssistant).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /方案讨论组/ }));
    expect(callbacks.onOpenGroup).toHaveBeenCalledWith(groups[1]);

    fireEvent.click(screen.getByRole("button", { name: /设计师小林/ }));
    expect(callbacks.onOpenDm).toHaveBeenCalledWith("av-2", "设计师小林");

    fireEvent.click(screen.getByRole("button", { name: "新建讨论组" }));
    expect(callbacks.onCreateGroup).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "管理或添加专家" }));
    expect(callbacks.onOpenRoster).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /专家团队 · 花名册/ }));
    expect(callbacks.onOpenRoster).toHaveBeenCalledTimes(2);
  });

  it("switches project and opens settings from the switcher menu", () => {
    const { container } = renderSidebar();
    fireEvent.click(switcherTrigger(container));
    fireEvent.click(screen.getByText("市场增长项目"));
    expect(callbacks.onSelectTeam).toHaveBeenCalledWith("t2");

    fireEvent.click(switcherTrigger(container));
    fireEvent.click(screen.getByRole("button", { name: "项目配置" }));
    expect(callbacks.onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("falls back to member count preview and role name when previews are missing", () => {
    render(
      <ProjectShellSidebar
        team={team}
        teams={[team]}
        members={members}
        groups={groups}
        overview={null}
        canEdit={false}
        activeSelection={{ kind: "assistant" }}
        {...callbacks}
      />,
    );
    expect(screen.getByText("跟进你的所有任务与团队协作…")).toBeTruthy();
    expect(screen.getByText("2 位成员")).toBeTruthy();
    expect(screen.getByText("开发工程师")).toBeTruthy();
  });
});
