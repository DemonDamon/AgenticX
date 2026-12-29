/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import { SharedTeamWorkspace } from "./SharedTeamWorkspace";

const a = { id: "a", title: "设计组", room_kind: "team", project_id: null };
const b = { ...a, id: "b", title: "研发组" };
const member = (member_id: string, display_name: string, room_role = "member") => ({
  id: `membership-${member_id}`, member_id, display_name, member_type: "human", room_role,
});
function detail(room = a, role = "owner") {
  return { ok: true, data: { room, viewer_user_id: "me", members: [
    member("me", "Alice", role), member("bob", "Bob"),
    { ...member("meta", "Meta"), member_type: "meta" },
    { ...member("former", "Former"), left_at: "2026-12-19" },
  ] } };
}

function bridge() {
  return {
    loadEnterpriseAccount: vi.fn().mockResolvedValue({ ok: true, loggedIn: true }),
    onEnterpriseAccountChanged: vi.fn((_callback: (event: { loggedIn: boolean }) => void) => vi.fn()),
    collabRoomList: vi.fn().mockResolvedValue({ ok: true, data: { rooms: [
      a, b, { ...a, id: "x", room_kind: "room" }, { ...a, id: "y", project_id: "project" },
      { ...a, id: "z", archived_at: "2026-12-19" }, { ...a, id: "w", project_id: undefined },
    ] } }),
    collabRoomGet: vi.fn().mockImplementation(async (id: string) => id === "a" ? detail() : detail(b, "member")),
    collabRoomMessages: vi.fn().mockResolvedValue({ ok: true, data: { messages: [] } }),
    collabRoomWatch: vi.fn().mockResolvedValue({ ok: true }),
    collabRoomUnwatch: vi.fn().mockResolvedValue({ ok: true }),
    onCollabRoomEvent: vi.fn(() => vi.fn()),
    collabRoomSend: vi.fn().mockResolvedValue({ ok: true, data: { pending: true } }),
    collabDirectorySearch: vi.fn().mockResolvedValue({ ok: true, data: { users: [
      { id: "bob", display_name: "Bob" }, { id: "carol", display_name: "Carol" },
    ] } }),
    collabProjectList: vi.fn(),
    listTeamFlowShares: vi.fn(),
    teamWorkspaceCommand: vi.fn().mockResolvedValue({ ok: true, data: { team_id: "a" } }),
  };
}

let api: ReturnType<typeof bridge>;
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const menu = () => click("切换团队");
const start = async () => {
  render(<SharedTeamWorkspace />);
  await screen.findByText("实时");
};

describe("SharedTeamWorkspace", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    api = bridge();
    vi.stubGlobal("agenticxDesktop", api);
    useAppStore.setState({ mainView: "teams", activeProjectId: null });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("restores a selected team for the same enterprise account only", async () => {
    const prefs = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => prefs.get(key) ?? null,
      setItem: (key: string, value: string) => prefs.set(key, value),
    });
    const account = { ok: true, loggedIn: true, portalUrl: "https://portal.test", email: "a@example.test" };
    api.loadEnterpriseAccount.mockResolvedValue(account);
    await start();
    menu();
    fireEvent.click(screen.getByRole("option", { name: "研发组" }));
    await screen.findByText("实时");
    cleanup();
    await start();
    expect(api.collabRoomWatch).toHaveBeenLastCalledWith("b");
    cleanup();
    api.loadEnterpriseAccount.mockResolvedValue({ ...account, email: "b@example.test" });
    await start();
    expect(api.collabRoomWatch).toHaveBeenLastCalledWith("a");
  });

  it("switches only between active standalone teams, resets the draft and sends @Meta in the new room", async () => {
    await start();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "草稿" } });
    menu();
    expect(screen.getAllByRole("option")).toHaveLength(2);
    fireEvent.click(screen.getByRole("option", { name: "研发组" }));
    await screen.findByText("实时");
    expect(api.collabRoomUnwatch).toHaveBeenCalledWith("a");
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "@Meta 继续" } });
    click("发送");
    await waitFor(() => expect(api.collabRoomSend).toHaveBeenCalledWith("b", "@Meta 继续", expect.any(String)));
    menu();
    expect(screen.queryByText("邀请成员")).toBeNull();
    click("团队配置");
    expect(screen.queryByText("解散团队")).toBeNull();
    expect(screen.queryByText("转让所有权")).toBeNull();
  });

  it("creates the first team and opens the room returned by the server", async () => {
    api.collabRoomList.mockResolvedValueOnce({ ok: true, data: { rooms: [] } });
    api.teamWorkspaceCommand.mockResolvedValueOnce({ ok: true, data: { team_id: "b" } });
    render(<SharedTeamWorkspace />);
    fireEvent.click(await screen.findByRole("button", { name: "创建团队" }));
    fireEvent.change(screen.getByLabelText("团队名称"), { target: { value: "  研发组 " } });
    click("创建");
    await screen.findByText("实时");
    expect(api.teamWorkspaceCommand).toHaveBeenCalledWith({ action: "create", title: "研发组" });
    expect(api.collabRoomWatch).toHaveBeenCalledWith("b");
    expect(api.collabProjectList).not.toHaveBeenCalled();
  });

  it("picks up invitations and ownership changes on focus without discarding the draft", async () => {
    api.collabRoomList.mockResolvedValueOnce({ ok: true, data: { rooms: [] } });
    api.collabRoomGet.mockResolvedValue(detail(a, "member"));
    render(<SharedTeamWorkspace />);
    await screen.findByRole("button", { name: "创建团队" });
    fireEvent.focus(window);
    await screen.findByText("实时");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "待发送" } });
    api.collabRoomGet.mockResolvedValue(detail(a, "owner"));
    fireEvent.focus(window);
    menu();
    await screen.findByText("邀请成员");
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("待发送");
    expect(api.collabRoomWatch).toHaveBeenCalledTimes(1);
  });

  it("lets admins invite directory users and dissolve only after confirmation, but not transfer", async () => {
    api.collabRoomGet.mockResolvedValue(detail(a, "admin"));
    await start();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "@Meta 继续讨论" } });
    menu();
    click("邀请成员");
    fireEvent.change(screen.getByLabelText("搜索企业用户"), { target: { value: "Car" } });
    await screen.findByText("Carol");
    expect(api.collabDirectorySearch).toHaveBeenCalledWith("Car");
    expect(screen.queryByText("Bob")).toBeNull();
    let refreshMembers!: (value: unknown) => void;
    api.collabRoomGet.mockClear().mockReturnValueOnce(new Promise((resolve) => { refreshMembers = resolve; }));
    click("邀请");
    await waitFor(() => expect(api.teamWorkspaceCommand).toHaveBeenCalledWith({ action: "invite", team_id: "a", user_id: "carol" }));
    await waitFor(() => expect(screen.queryByLabelText("搜索企业用户")).toBeNull());
    await waitFor(() => expect(api.collabRoomGet).toHaveBeenCalledWith("a"));
    expect(api.collabRoomUnwatch).not.toHaveBeenCalled();
    await act(async () => refreshMembers(detail(a, "admin")));
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("@Meta 继续讨论");
    expect(api.collabRoomWatch).toHaveBeenCalledTimes(1);
    menu();
    click("团队配置");
    expect(screen.getByText("管理员")).toBeTruthy();
    expect(screen.queryByText("转让所有权")).toBeNull();
    click("解散团队");
    expect(api.teamWorkspaceCommand).toHaveBeenCalledTimes(1);
    api.collabRoomList.mockResolvedValue({ ok: true, data: { rooms: [] } });
    click("确认解散");
    await screen.findByRole("button", { name: "创建团队" });
    expect(api.teamWorkspaceCommand).toHaveBeenLastCalledWith({ action: "dissolve", team_id: "a" });
  });

  it("transfers only to a current human peer and surfaces server errors without losing confirmation", async () => {
    await start();
    menu();
    click("团队配置");
    expect(screen.queryByText("Former")).toBeNull();
    click("转让所有权");
    api.teamWorkspaceCommand.mockResolvedValueOnce({ ok: false, error: "成员已退出" });
    click("确认转让");
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "成员已退出");
    expect(api.teamWorkspaceCommand).toHaveBeenCalledWith({ action: "transfer", team_id: "a", user_id: "bob" });
    api.collabRoomGet.mockResolvedValue(detail(a, "member"));
    click("确认转让");
    await waitFor(() => expect(screen.queryByText("确认转让")).toBeNull());
    menu();
    expect(screen.queryByText("邀请成员")).toBeNull();
  });

  it("opens only this team's shared flows without a local team and keeps the chat draft", async () => {
    const share = { id: "s1", team_id: "a", team_name: a.title, author_name: "Bob", mine: false,
      name: "新闻采集", description: "整理新闻", steps: [{ name: "资料收集", role: "编辑" }], trigger_type: "manual" };
    api.listTeamFlowShares.mockResolvedValue({ ok: true, data: { shares: [
      share, { ...share, id: "s2", team_id: "b", name: "其他团队的流程" },
    ] } });
    await start();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "草稿" } });
    click("Agent Flow");
    fireEvent.click(await screen.findByText("新闻采集"));
    expect(screen.queryByText("其他团队的流程")).toBeNull();
    expect(screen.getByText("整理新闻")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "运行" })).toBeNull();
    click("团队会话");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("草稿");
    expect(api.collabRoomWatch).toHaveBeenCalledTimes(1);
  });

  it("links projects individually, skips foreign ownership and other teams, opens and unlinks", async () => {
    const project = (id: string, team_id?: string, owner_user_id = "me") => ({
      id, name: `项目${id}`, owner_user_id, settings: { team_id },
    });
    const projects = [project("1"), project("2"), project("3", "b"), project("4", undefined, "bob"), project("5", "a", "bob")];
    api.collabProjectList.mockImplementation(async () => ({ ok: true, data: { projects: [...projects] } }));
    await start();
    click("关联项目");
    await screen.findByText("项目1");
    expect(screen.queryByText("项目3")).toBeNull();
    expect(screen.queryByText("项目4")).toBeNull();
    expect(api.teamWorkspaceCommand).not.toHaveBeenCalled();
    expect(screen.getAllByText("关联")).toHaveLength(2);
    for (const id of ["1", "2"]) {
      projects[Number(id) - 1] = project(id, "a");
      fireEvent.click(screen.getAllByText("关联")[0]);
      await screen.findByRole("button", { name: `项目${id}` });
      expect(api.teamWorkspaceCommand).toHaveBeenLastCalledWith({ action: "link", team_id: "a", project_id: id });
    }
    click("项目5");
    expect(useAppStore.getState().activeProjectId).toBe("5");
    expect(screen.getAllByText("解除关联")).toHaveLength(2);
    projects[0] = project("1");
    fireEvent.click(screen.getAllByText("解除关联")[0]);
    await screen.findByText("关联");
    expect(api.teamWorkspaceCommand).toHaveBeenLastCalledWith({ action: "unlink", team_id: "a", project_id: "1" });
  });

  it("discards a late owner response after changing teams", async () => {
    let finish!: (value: ReturnType<typeof detail>) => void;
    api.collabRoomGet.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<SharedTeamWorkspace />);
    await waitFor(() => expect(api.collabRoomGet).toHaveBeenCalledWith("a"));
    menu();
    fireEvent.click(screen.getByRole("option", { name: "研发组" }));
    await screen.findByText("实时");
    await act(async () => finish(detail()));
    menu();
    expect(screen.queryByText("邀请成员")).toBeNull();
    expect(api.collabRoomWatch).not.toHaveBeenCalledWith("a");
  });

  it("clears the room on account change and rejects stale lists after sign-out", async () => {
    await start();
    const change = api.onEnterpriseAccountChanged.mock.calls[0][0];
    let finish!: (value: unknown) => void;
    api.collabRoomList.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    act(() => change({ loggedIn: true }));
    expect(screen.queryByText("设计组")).toBeNull();
    act(() => change({ loggedIn: false }));
    await act(async () => finish({ ok: true, data: { rooms: [a] } }));
    expect(button("登录企业账号")).toBeTruthy();
    expect(screen.queryByText("设计组")).toBeNull();
    expect(api.collabRoomWatch).toHaveBeenCalledTimes(1);
  });

  it("does not start a conversation on denied access", async () => {
    api.collabRoomGet.mockResolvedValue({ ok: false, error: "你已被移出该房间" });
    render(<SharedTeamWorkspace />);
    await screen.findByRole("alert");
    expect(api.collabRoomWatch).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    menu();
    expect(screen.queryByText("邀请成员")).toBeNull();
  });

  it("does not display cached projects, and keeps linked projects read-only for ordinary team members", async () => {
    api.collabRoomGet.mockResolvedValue(detail(a, "member"));
    const projects = [
      { id: "1", name: "项目1", owner_user_id: "me", settings: { team_id: "a" } },
      { id: "2", name: "项目2", owner_user_id: "me" },
    ];
    api.collabProjectList.mockResolvedValueOnce({ ok: true, data: { projects, from_cache: true } })
      .mockResolvedValue({ ok: true, data: { projects } });
    await start();
    click("关联项目");
    await screen.findByRole("alert");
    expect(screen.queryByText("项目1")).toBeNull();
    click("重试");
    await screen.findByRole("button", { name: "项目1" });
    expect(screen.queryByText("项目2")).toBeNull();
    expect(screen.queryByText("解除关联")).toBeNull();
    expect(api.teamWorkspaceCommand).not.toHaveBeenCalled();
  });

  it("ignores an old initial login response and renders the English sign-in action", async () => {
    await i18n.changeLanguage("en");
    let finish!: (value: unknown) => void;
    api.loadEnterpriseAccount.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<SharedTeamWorkspace />);
    act(() => api.onEnterpriseAccountChanged.mock.calls[0][0]({ loggedIn: false }));
    await act(async () => finish({ ok: true, loggedIn: true }));
    expect(button("Sign in to your enterprise account")).toBeTruthy();
    expect(api.collabRoomList).not.toHaveBeenCalled();
  });
});
