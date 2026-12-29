/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import type { Team, TeamMember } from "./api";
import { ProjectGroupsCard, type ProjectGroupsCardProps } from "./ProjectGroupsCard";

const { studioFetchMock } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
}));

vi.mock("../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

const teamT1: Team = {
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
};

const teamT2: Team = {
  ...teamT1,
  id: "t2",
  name: "第二个项目",
  group_id: "g-other",
};

function agentMember(overrides: Partial<TeamMember> = {}): TeamMember {
  return {
    team_id: "t1",
    member_id: "m-dev",
    member_kind: "agent",
    avatar_id: "av-dev",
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

const memberDev = agentMember();
const memberDesigner = agentMember({
  member_id: "m-designer",
  avatar_id: "av-designer",
  role_key: "designer",
  role_name: "产品设计师",
});
const memberHuman = agentMember({
  member_id: "m-human",
  member_kind: "human",
  avatar_id: "",
  user_id: "u-1",
  role_key: "mentor",
  role_name: "真人导师",
});

const mainGroup = {
  id: "g-main",
  name: "项目主群",
  avatar_ids: ["av-dev", "av-designer"],
  routing: "smart",
  team_id: "t1",
  group_kind: "main",
};

const subGroup = {
  id: "g-sub",
  name: "登录联调讨论",
  avatar_ids: ["av-dev"],
  routing: "smart",
  team_id: "t1",
  group_kind: "sub",
};

const otherGroup = {
  id: "g-other",
  name: "第二项目群聊",
  avatar_ids: ["av-dev"],
  routing: "smart",
  team_id: "t2",
  group_kind: "main",
};

const createdGroup = {
  id: "g-created",
  name: "登录页联调",
  avatar_ids: ["av-dev"],
  routing: "smart",
  team_id: "t1",
  group_kind: "sub",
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function baseProps(overrides: Partial<ProjectGroupsCardProps> = {}): ProjectGroupsCardProps {
  return {
    team: teamT1,
    members: [memberDev, memberDesigner, memberHuman],
    canEdit: true,
    onOpenGroup: vi.fn(),
    onNotice: vi.fn(),
    onGroupsChanged: vi.fn(),
    ...overrides,
  };
}

describe("ProjectGroupsCard", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    routes.clear();
    studioFetchMock.mockReset();
    useAppStore.setState({ apiBase: "http://studio.test", apiToken: "tok", avatars: [] });
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const handler = routes.get(`${method} ${path}`);
      if (handler) return handler(init);
      return errJson(500, `unexpected ${method} ${path}`);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("listsMainAndSubGroupsAndOpensGroupOnClick", async () => {
    route("GET", "/api/teams/t1/groups", () => okJson({ groups: [mainGroup, subGroup] }));
    const props = baseProps();
    render(<ProjectGroupsCard {...props} />);

    expect(await screen.findByText("项目主群")).toBeTruthy();
    expect(screen.getByText("主群")).toBeTruthy();
    expect(screen.getByText("登录联调讨论")).toBeTruthy();
    expect(screen.getByText("讨论组")).toBeTruthy();
    expect(screen.getByText("2 位专家")).toBeTruthy();
    expect(screen.getByText("1 位专家")).toBeTruthy();
    expect(screen.getByText("项目群聊与讨论组")).toBeTruthy();

    fireEvent.click(screen.getByText("登录联调讨论"));

    expect(props.onOpenGroup).toHaveBeenCalledWith({
      id: "g-sub",
      name: "登录联调讨论",
      avatarIds: ["av-dev"],
    });
  });

  it("createsDiscussionWithSelectedMembersAndAutoOpensCreatedGroup", async () => {
    route("GET", "/api/teams/t1/groups", () => okJson({ groups: [mainGroup] }));
    route("POST", "/api/teams/t1/groups", () => okJson({ group: createdGroup }));
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const props = baseProps();
    render(<ProjectGroupsCard {...props} />);

    expect(await screen.findByText("项目主群")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "发起讨论" }));

    const dialog = screen.getByRole("dialog", { name: "发起项目讨论" });
    expect(within(dialog).getByText("讨论主题")).toBeTruthy();
    // 真人成员不出现在专家多选列表中。
    expect(within(dialog).queryByText("真人导师")).toBeNull();

    fireEvent.change(
      within(dialog).getByPlaceholderText("例如：登录页联调、方案评审（留空自动命名）"),
      { target: { value: "登录页联调" } },
    );
    fireEvent.click(within(dialog).getByLabelText("开发工程师"));
    fireEvent.click(within(dialog).getByRole("button", { name: "创建并进入" }));

    await waitFor(() => {
      expect(props.onOpenGroup).toHaveBeenCalledWith({
        id: "g-created",
        name: "登录页联调",
        avatarIds: ["av-dev"],
      });
    });

    const postCalls = callsTo("POST", "/api/teams/t1/groups");
    expect(postCalls).toHaveLength(1);
    expect(JSON.parse(String(postCalls[0][1]?.body))).toEqual({
      name: "登录页联调",
      avatar_ids: ["av-dev"],
      actor: "local-owner",
    });
    expect(props.onNotice).toHaveBeenCalledWith({
      kind: "ok",
      text: "已创建项目讨论「登录页联调」",
    });
    expect(props.onGroupsChanged).toHaveBeenCalledTimes(1);
    expect(
      dispatchSpy.mock.calls.some(
        (call) => call[0] instanceof CustomEvent && call[0].type === "agenticx:spaces:changed",
      ),
    ).toBe(true);
    // 新群已加入列表且弹窗关闭。
    expect(await screen.findByText("登录页联调")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "发起项目讨论" })).toBeNull();
  });

  it("hidesNewDiscussionButtonWhenReadOnly", async () => {
    route("GET", "/api/teams/t1/groups", () => okJson({ groups: [mainGroup] }));
    render(<ProjectGroupsCard {...baseProps({ canEdit: false })} />);

    expect(await screen.findByText("项目主群")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "发起讨论" })).toBeNull();
  });

  it("ignoresStaleResponseWhenTeamSwitches", async () => {
    const stale = deferred<ReturnType<typeof okJson>>();
    route("GET", "/api/teams/t1/groups", () => stale.promise);
    route("GET", "/api/teams/t2/groups", () => okJson({ groups: [otherGroup] }));
    const props = baseProps();
    const { rerender } = render(<ProjectGroupsCard {...props} />);

    rerender(<ProjectGroupsCard {...props} team={teamT2} members={[memberDev]} />);

    expect(await screen.findByText("第二项目群聊")).toBeTruthy();

    await act(async () => {
      stale.resolve(okJson({ groups: [mainGroup, subGroup] }));
    });

    expect(screen.getByText("第二项目群聊")).toBeTruthy();
    expect(screen.queryByText("项目主群")).toBeNull();
    expect(screen.queryByText("登录联调讨论")).toBeNull();
  });
});
