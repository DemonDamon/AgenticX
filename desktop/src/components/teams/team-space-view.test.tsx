/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import { TeamSpaceView } from "./TeamSpaceView";
import type { Team, TeamMember } from "./api";

const { studioFetchMock, flowFlags } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
  flowFlags: { FLOW_CANVAS_ENTRY_ENABLED: true },
}));

vi.mock("./flows/flow-flags", () => flowFlags);

vi.mock("../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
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

const avatarA = {
  id: "av-1",
  name: "研发一号",
  role: "工程师",
  avatarUrl: "",
  pinned: false,
  createdBy: "manual",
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

function errJson(status: number, statusText: string, body: unknown) {
  return {
    ok: false,
    status,
    statusText,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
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

/** A promise the test resolves by hand, to control when a request answers. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
}

function modalOf(title: string): HTMLElement {
  const heading = screen.getByRole("heading", { name: title });
  return heading.parentElement?.parentElement as HTMLElement;
}

async function openTeamSettings() {
  fireEvent.click(await screen.findByText(teamA.name));
  fireEvent.click(await screen.findByRole("button", { name: "项目配置" }));
  await screen.findByRole("heading", { name: "成员" });
}

async function openProjectManage() {
  await openTeamSettings();
  fireEvent.click(screen.getByRole("button", { name: "项目信息" }));
}

describe("TeamSpaceView", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    const preferences = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => preferences.get(key) ?? null,
      setItem: (key: string, value: string) => preferences.set(key, value),
      removeItem: (key: string) => preferences.delete(key),
    });
    useAppStore.setState({ apiBase: "http://studio.test", apiToken: "tok", avatars: [] });
    flowFlags.FLOW_CANVAS_ENTRY_ENABLED = true;
    routes.clear();
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [] }));
    route("GET", "/api/flows/runs?team_id=t1", () => okJson({ runs: [] }));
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

  it("keeps collaborative projects reachable when Studio local teams API is unavailable", async () => {
    route("GET", "/api/teams", () => errJson(404, "Not Found", {}));
    useAppStore.setState({ mainView: "teams", activeProjectId: null });
    render(<TeamSpaceView />);
    await screen.findByText(/团队接口不可用/);
    fireEvent.click(screen.getByRole("button", { name: "协作项目" }));
    expect(await screen.findByRole("button", { name: "登录企业账号" })).toBeTruthy();
  });

  it("opens personal project on dialogue tab and switches sections cleanly", async () => {
    const teamB = { ...teamA, id: "t2", name: "质量保障组" };
    const flowTitle = i18n.t("teams.flows.title", { ns: "workspace" });
    route("GET", "/api/teams", () => okJson({ teams: [teamA, teamB] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [memberA] }));
    route("GET", "/api/teams/t2", () => okJson({ team: teamB, members: [] }));
    route("GET", "/api/flows?team_id=t2", () => okJson({ flows: [] }));
    route("GET", "/api/flows/runs?team_id=t2", () => okJson({ runs: [] }));

    render(<TeamSpaceView />);
    const team = await screen.findByText("研发组");
    expect(callsTo("GET", "/api/teams/t1")).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "项目空间" })).toBeTruthy();
    fireEvent.click(team);

    expect(await screen.findByRole("button", { name: "对话", pressed: true })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: flowTitle })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "项目配置" }));
    expect(await screen.findByText("开发")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: flowTitle }));
    expect(screen.queryByText("开发")).toBeNull();
    expect(await screen.findByRole("heading", { name: flowTitle })).toBeTruthy();
    await waitFor(() => expect(callsTo("GET", "/api/flows?team_id=t1")).toHaveLength(1));

    const switcher = screen.getByRole("combobox", { name: "切换项目" });
    fireEvent.change(switcher, { target: { value: teamB.id } });
    await waitForCall("GET", "/api/teams/t2");
    expect(screen.getByRole("button", { name: "对话", pressed: true })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "返回项目空间" }));
    expect(await screen.findByRole("heading", { name: "项目空间" })).toBeTruthy();
  });

  it("hides Agent Flow tab and sends no flow requests when the entry is disabled", async () => {
    flowFlags.FLOW_CANVAS_ENTRY_ENABLED = false;
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [] }));
    render(<TeamSpaceView />);
    fireEvent.click(await screen.findByText(teamA.name));
    fireEvent.click(await screen.findByRole("button", { name: "项目配置" }));
    await screen.findByRole("button", { name: "添加成员" });
    expect(screen.queryByRole("button", { name: i18n.t("teams.flows.title", { ns: "workspace" }) })).toBeNull();
    expect(studioFetchMock.mock.calls.some(([path]) => path.startsWith("/api/flows"))).toBe(false);
  });

  it("always lands on Project Space overview on mount rather than auto-opening an old flow", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [] }));
    const first = render(<TeamSpaceView />);
    await openTeamSettings();
    first.unmount();

    const second = render(<TeamSpaceView />);
    expect(await screen.findByRole("heading", { name: "项目空间" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Agent Flow" })).toBeNull();
    expect(callsTo("GET", "/api/teams/t1")).toHaveLength(1);
    second.unmount();
  });

  it("listsTeamsAndOpensTeamDetail", async () => {
    const foreignTeam = { ...teamA, created_by: "alice" };
    route("GET", "/api/teams", () => okJson({ teams: [foreignTeam] }));
    route("GET", "/api/teams/t1", () => okJson({ team: foreignTeam, members: [memberA] }));

    render(<TeamSpaceView />);
    await openTeamSettings();
    expect(screen.getByText("开发")).toBeTruthy();
    expect(screen.getByText("当前操作者不是团队创建者，团队设置与成员为只读。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "添加成员" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "规范与环境" }));
    expect(screen.getByText("先写测试")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "项目信息" }));
    expect(screen.getByText("负责交付")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑项目" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除项目" })).toBeNull();
  });

  it("createsTeamWithPostAndSelectsIt", async () => {
    const teamB = { ...teamA, id: "t2", name: "质量保障组" };
    let listRequests = 0;
    route("GET", "/api/teams", () => {
      listRequests += 1;
      return okJson({ teams: listRequests === 1 ? [] : [teamB] });
    });
    route("POST", "/api/teams", () => okJson({ team: teamB }));
    route("GET", "/api/teams/t2", () => okJson({ team: teamB, members: [] }));

    render(<TeamSpaceView />);
    await screen.findByText(/还没有项目/);
    fireEvent.click(screen.getAllByRole("button", { name: "新建项目" })[0]);
    const dialog = screen.getByRole("dialog", { name: "新建项目" });
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "质量保障组" } });
    fireEvent.change(within(dialog).getByLabelText("项目目标"), { target: { value: "保障质量" } });
    fireEvent.change(within(dialog).getByLabelText("工作规范（可选）"), { target: { value: "先评审" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "创建" }));

    const createCall = await waitForCall("POST", "/api/teams");
    expect(bodyOf(createCall)).toEqual({
      name: "质量保障组",
      description: "保障质量",
      norms: "先评审",
      auto_create_group: true,
      actor: "local-owner",
    });
    await waitForCall("GET", "/api/teams/t2");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "新建项目" })).toBeNull());
    expect(callsTo("GET", "/api/teams")).toHaveLength(2);
    expect((await screen.findAllByText("质量保障组")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "对话", pressed: true })).toBeTruthy();
    expect(callsTo("GET", "/api/flows?team_id=t2")).toHaveLength(0);
  });

  it("keepsCreateDialogOpenOnNameConflict", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [] }));
    route("POST", "/api/teams", () => errJson(409, "Conflict", { detail: "team_name_conflict" }));

    render(<TeamSpaceView />);
    fireEvent.click((await screen.findAllByRole("button", { name: "新建项目" }))[0]);
    const dialog = screen.getByRole("dialog", { name: "新建项目" });
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "研发组" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "创建" }));

    expect(await screen.findByText("团队名称已存在，请换一个名称。")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "新建项目" })).toBeTruthy();
    expect((within(dialog).getByLabelText("名称") as HTMLInputElement).value).toBe("研发组");
    expect(callsTo("GET", "/api/teams")).toHaveLength(1);
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "质量保障组" } });
    expect(screen.queryByText("团队名称已存在，请换一个名称。")).toBeNull();
  });

  it("editsTeamWithPatchAndDeletesWithConfirm", async () => {
    let deleted = false;
    route("GET", "/api/teams", () => okJson({ teams: deleted ? [] : [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [] }));
    route("PATCH", "/api/teams/t1", () => okJson({ team: { ...teamA, description: "新描述" } }));
    route("DELETE", "/api/teams/t1?actor=local-owner", () => {
      deleted = true;
      return okJson({ ok: true });
    });

    render(<TeamSpaceView />);
    await openProjectManage();
    fireEvent.click(await screen.findByRole("button", { name: "编辑项目" }));
    fireEvent.change(screen.getByLabelText("描述"), { target: { value: "新描述" } });
    fireEvent.click(saveButton());

    const patchCall = await waitForCall("PATCH", "/api/teams/t1");
    expect(bodyOf(patchCall)).toEqual({
      name: "研发组",
      description: "新描述",
      norms: "先写测试",
      actor: "local-owner",
    });
    await waitFor(() => expect(screen.queryByRole("heading", { name: "编辑项目" })).toBeNull());
    await waitFor(() => expect(screen.getAllByText("新描述").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "删除项目" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除" }));
    await waitForCall("DELETE", "/api/teams/t1?actor=local-owner");
    expect(await screen.findByText(/还没有项目/)).toBeTruthy();
  });

  it("disablesSaveWhenTeamNameIsBlank", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [] }));

    render(<TeamSpaceView />);
    fireEvent.click((await screen.findAllByRole("button", { name: "新建项目" }))[0]);
    const dialog = screen.getByRole("dialog", { name: "新建项目" });
    const submitBtn = within(dialog).getByRole("button", { name: "创建" }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "   " } });
    expect(submitBtn.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "研发组" } });
    expect(submitBtn.disabled).toBe(false);
  });

  it("addsAgentMemberWithMentorAndCoMentors", async () => {
    useAppStore.setState({ avatars: [avatarA] });
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [] }));
    route("POST", "/api/teams/t1/members", () =>
      okJson({ member: { ...memberA, member_id: "m2", card_version: 1 } }),
    );

    render(<TeamSpaceView />);
    await openTeamSettings();
    fireEvent.click(await screen.findByRole("button", { name: "添加成员" }));
    fireEvent.click(screen.getByLabelText("数字专家成员"));
    fireEvent.click(screen.getByRole("button", { name: "研发一号 · 工程师" }));
    fireEvent.click(await screen.findByRole("option", { name: "研发一号 · 工程师" }));
    fireEvent.change(screen.getByLabelText("角色标识"), { target: { value: "dev" } });
    fireEvent.change(screen.getByLabelText("角色名称"), { target: { value: "开发" } });
    expect((screen.getByLabelText("导师") as HTMLInputElement).value).toBe("local-owner");
    fireEvent.change(screen.getByLabelText("共同导师"), { target: { value: "alice, bob，alice" } });
    fireEvent.click(saveButton());

    const createCall = await waitForCall("POST", "/api/teams/t1/members");
    const body = bodyOf(createCall);
    expect(body).toEqual({
      member_kind: "agent",
      avatar_id: "av-1",
      role_key: "dev",
      role_name: "开发",
      mentor_user_id: "local-owner",
      co_mentors: ["alice", "bob"],
      actor: "local-owner",
    });
    expect(body).not.toHaveProperty("card");
    expect(body).not.toHaveProperty("user_id");
    expect(await screen.findByText("成员已保存")).toBeTruthy();
  });

  it("addsHumanMemberWithUserId", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [] }));
    route("POST", "/api/teams/t1/members", () => okJson({ member: { ...memberA, member_id: "m2" } }));

    render(<TeamSpaceView />);
    await openTeamSettings();
    fireEvent.click(await screen.findByRole("button", { name: "添加成员" }));
    fireEvent.click(screen.getByLabelText("真人成员"));
    fireEvent.change(screen.getByLabelText("用户标识"), { target: { value: "u-1" } });
    fireEvent.change(screen.getByLabelText("角色名称"), { target: { value: "评审" } });
    fireEvent.click(saveButton());

    const body = bodyOf(await waitForCall("POST", "/api/teams/t1/members"));
    expect(body).toEqual({
      member_kind: "human",
      user_id: "u-1",
      role_key: "",
      role_name: "评审",
      mentor_user_id: "local-owner",
      co_mentors: [],
      actor: "local-owner",
    });
    expect(body).not.toHaveProperty("avatar_id");
  });

  it("editsMentorAndRoleWithMemberPatch", async () => {
    let stored = { ...memberA };
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [stored] }));
    route("PATCH", "/api/teams/t1/members/m1", () => {
      stored = { ...memberA, mentor_user_id: "erin", co_mentors: ["carol"] };
      return okJson({ member: stored });
    });

    render(<TeamSpaceView />);
    await openTeamSettings();
    fireEvent.click(await screen.findByRole("button", { name: "导师与角色" }));
    fireEvent.change(screen.getByLabelText("导师"), { target: { value: "erin" } });
    fireEvent.change(screen.getByLabelText("共同导师"), { target: { value: "carol" } });
    fireEvent.click(saveButton());

    const patchCall = await waitForCall("PATCH", "/api/teams/t1/members/m1");
    expect(bodyOf(patchCall)).toEqual({
      role_key: "dev",
      role_name: "开发",
      mentor_user_id: "erin",
      co_mentors: ["carol"],
      actor: "local-owner",
    });
    await waitFor(() => expect(screen.queryByRole("heading", { name: "导师与角色" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "角色工牌" }));
    expect(await screen.findByText("当前操作者不是该成员的导师，角色工牌为只读。")).toBeTruthy();
  });

  it("showsSyncNoticeAfterPublishingCardVersionInsideView", async () => {
    const publishedCard = { prompt: "v3", tools: ["a"], skills: [], brains: [] };
    const publishedMember: TeamMember = {
      ...memberA,
      card_version: 3,
      card: publishedCard,
      card_history: [
        ...memberA.card_history,
        { version: 3, card: publishedCard, updated_by: "local-owner", updated_at: "2026-12-18T10:00:00+00:00" },
      ],
    };
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [memberA] }));
    route("PATCH", "/api/teams/t1/members/m1", () =>
      okJson({ member: publishedMember, avatar_sync: { status: "applied", avatar_id: "av-1", card_version: 3 } }),
    );

    render(<TeamSpaceView />);
    await openTeamSettings();
    fireEvent.click(await screen.findByRole("button", { name: "角色工牌" }));
    fireEvent.change(await screen.findByLabelText("提示词"), { target: { value: "v3" } });
    fireEvent.click(screen.getByRole("button", { name: "预览改动" }));
    fireEvent.click(screen.getByRole("button", { name: "发布新版本" }));

    expect(bodyOf(await waitForCall("PATCH", "/api/teams/t1/members/m1"))).toEqual({
      card: publishedCard,
      actor: "local-owner",
    });
    expect(await screen.findByText("工牌已保存为新版本，并已同步到对应数字专家。")).toBeTruthy();
    // The published version comes from the response itself, without another detail request.
    const history = screen.getByRole("list", { name: "版本历史" });
    expect(within(history).getByText("当前版本").closest("li")?.textContent).toContain("v3");
    expect(callsTo("GET", "/api/teams/t1")).toHaveLength(1);
  });

  it("removesMemberWithConfirm", async () => {
    let members: TeamMember[] = [memberA];
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members }));
    route("DELETE", "/api/teams/t1/members/m1?actor=local-owner", () => {
      members = [];
      return okJson({ ok: true });
    });

    render(<TeamSpaceView />);
    await openTeamSettings();
    fireEvent.click(await screen.findByRole("button", { name: "移除成员" }));
    expect(screen.getByText("从团队移除「开发」？该成员的角色工牌历史会一并删除，无法恢复。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "移除" }));
    await waitForCall("DELETE", "/api/teams/t1/members/m1?actor=local-owner");
    expect(await screen.findByText("成员已移除")).toBeTruthy();
    expect(await screen.findByText("还没有成员。")).toBeTruthy();
  });

  it("removesMissingMemberLocallyAndReloadsDetailOnMemberNotFound", async () => {
    const refreshedDetail = deferred<ReturnType<typeof okJson>>();
    let detailRequests = 0;
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => {
      detailRequests += 1;
      // The reload triggered by the error stays pending so the local list change can be observed on its own.
      return detailRequests === 1 ? okJson({ team: teamA, members: [memberA] }) : refreshedDetail.promise;
    });
    route("DELETE", "/api/teams/t1/members/m1?actor=local-owner", () =>
      errJson(404, "Not Found", { detail: "team_member_not_found" }),
    );

    render(<TeamSpaceView />);
    await openTeamSettings();
    fireEvent.click(await screen.findByRole("button", { name: "移除成员" }));
    fireEvent.click(screen.getByRole("button", { name: "移除" }));
    await waitForCall("DELETE", "/api/teams/t1/members/m1?actor=local-owner");

    // The member leaves the local list before the reloaded detail arrives, and no success notice is shown.
    expect(await screen.findByText("还没有成员。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "导师与角色" })).toBeNull();
    expect(screen.queryByText("成员已移除")).toBeNull();
    await waitFor(() => expect(callsTo("GET", "/api/teams/t1")).toHaveLength(2));

    await act(async () => {
      refreshedDetail.resolve(okJson({ team: teamA, members: [] }));
    });
    expect(screen.getByText("还没有成员。")).toBeTruthy();
  });

  it("disablesAgentMemberSaveWhenNoAvatarsExist", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [] }));

    render(<TeamSpaceView />);
    await openTeamSettings();
    fireEvent.click(await screen.findByRole("button", { name: "添加成员" }));
    fireEvent.click(screen.getByLabelText("数字专家成员"));
    expect(await screen.findByText("还没有可选的数字专家，请先在「数字专家」中创建。")).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    expect(
      (studioFetchMock.mock.calls as Call[]).filter((call) => call[1]?.method === "POST"),
    ).toHaveLength(0);
  });

  it("showsForbiddenNoticeAndReloadsDetailOn403", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [memberA] }));
    route("PATCH", "/api/teams/t1", () => errJson(403, "Forbidden", { detail: "mentor_permission_denied" }));

    render(<TeamSpaceView />);
    await openProjectManage();
    await waitFor(() => expect(callsTo("GET", "/api/teams/t1")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "编辑项目" }));
    fireEvent.change(screen.getByLabelText("描述"), { target: { value: "新描述" } });
    fireEvent.click(saveButton());

    const dialog = modalOf("编辑项目");
    expect(
      await within(dialog).findByText("当前操作者没有权限执行此操作（需要团队创建者或导师身份）。"),
    ).toBeTruthy();
    expect((screen.getByLabelText("描述") as HTMLInputElement).value).toBe("新描述");
    await waitFor(() => expect(callsTo("GET", "/api/teams/t1")).toHaveLength(2));
  });

  it("keepsDeleteDialogOpenAndReloadsDetailOn403", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [memberA] }));
    route("DELETE", "/api/teams/t1?actor=local-owner", () =>
      errJson(403, "Forbidden", { detail: "mentor_permission_denied" }),
    );

    render(<TeamSpaceView />);
    await openProjectManage();
    fireEvent.click(await screen.findByRole("button", { name: "删除项目" }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    const dialog = modalOf("删除项目");
    expect(
      await within(dialog).findByText("当前操作者没有权限执行此操作（需要团队创建者或导师身份）。"),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "研发组" })).toBeTruthy();
    expect(screen.getAllByText("负责交付").length).toBeGreaterThan(0);
    expect(callsTo("GET", "/api/teams")).toHaveLength(1);
    await waitFor(() => expect(callsTo("GET", "/api/teams/t1")).toHaveLength(2));
  });

  it("showsUnavailableStateWhenTeamRouteIsMissing", async () => {
    route("GET", "/api/teams", () => errJson(404, "Not Found", { detail: "Not Found" }));

    render(<TeamSpaceView />);
    expect(
      await screen.findByText(
        "团队接口不可用：Studio 没有提供团队接口（团队空间开关 AGX_TEAM_SPACE 已关闭，或当前 Studio 版本不包含团队接口）。群聊与数字专家不受影响。",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(callsTo("GET", "/api/teams")).toHaveLength(2));
  });

  it("showsMissingTeamAndReturnsToList", async () => {
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => errJson(404, "Not Found", { detail: "team_not_found" }));

    render(<TeamSpaceView />);
    fireEvent.click(await screen.findByText("研发组"));
    expect(await screen.findByText("该团队已不存在。")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "返回项目空间" })[0]);
    expect(await screen.findByRole("heading", { name: "项目空间" })).toBeTruthy();
    await waitFor(() => expect(callsTo("GET", "/api/teams")).toHaveLength(2));
    expect(screen.queryByText("该团队已不存在。")).toBeNull();
  });
});
