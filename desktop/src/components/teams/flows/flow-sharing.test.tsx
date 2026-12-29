/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamFlowShare } from "../../../../electron/collab-room-client";
import { i18n } from "../../../i18n/i18n";
import type { TeamMember } from "../api";
import { SharedFlowDetail, ShareFlowDialog, useFlowShares } from "./FlowSharing";
import type { Flow } from "./flow-types";

const member: TeamMember = {
  team_id: "local", member_id: "writer", member_kind: "agent", role_name: "编辑", role_key: "editor",
  avatar_id: "avatar", user_id: "", mentor_user_id: "", co_mentors: [], card_version: 1,
  card: { prompt: "内部工牌", tools: [], skills: [], brains: [] }, card_history: [],
};
const flow: Flow = {
  flow_id: "f1", team_id: "local", name: "简报", description: "整理本周进展\n请 @编辑 撰写简报",
  created_by: "local-owner", created_at: "", updated_at: "",
  definition: {
    version: "1.1.0",
    nodes: [
      { id: "first", type: "role_step", name: "撰稿", config: { agent_id: "writer", instruction: "内部指令" } },
      { id: "review", type: "human_confirm", config: { summary: "内部备注" } },
    ],
    edges: [{ source: "first", target: "review" }],
  },
};
const snapshot = {
  team_id: "room", name: flow.name, description: flow.description, trigger_type: "schedule",
  steps: [{ name: "撰稿", role: "编辑" }, { name: "人工确认", role: "" }],
} as const;
const share: TeamFlowShare = {
  ...snapshot, steps: [...snapshot.steps], id: "s1", author_name: "小林", team_name: "新闻组", mine: false, created_at: "",
};
const room = { id: "room", title: "新闻组", room_kind: "team", project_id: null };
const off = vi.fn();
const bridge = {
  loadEnterpriseAccount: vi.fn(),
  onEnterpriseAccountChanged: vi.fn((_listener: (event: { loggedIn: boolean }) => void) => off),
  listTeamFlowShares: vi.fn(),
  collabRoomList: vi.fn(),
  shareTeamFlow: vi.fn(),
};
const props = {
  flow, members: [{ ...member, team_id: "other", role_name: "其他团队" }, member],
  trigger: snapshot.trigger_type, onClose: vi.fn(), onShared: vi.fn(),
};

beforeEach(async () => {
  await i18n.changeLanguage("zh");
  vi.clearAllMocks();
  vi.stubGlobal("agenticxDesktop", bridge);
  bridge.loadEnterpriseAccount.mockResolvedValue({ ok: true, loggedIn: true });
  bridge.listTeamFlowShares.mockResolvedValue({ ok: true, data: { shares: [share] } });
  bridge.collabRoomList.mockResolvedValue({ ok: true, data: { rooms: [room] } });
  bridge.shareTeamFlow.mockResolvedValue({ ok: true, data: { id: "s1" } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useFlowShares", () => {
  it.each(["missing", "local"])("does not request shares or report errors when %s", async (mode) => {
    if (mode === "missing") vi.stubGlobal("agenticxDesktop", undefined);
    bridge.loadEnterpriseAccount.mockResolvedValue({ ok: true, loggedIn: false });
    const { result } = renderHook(useFlowShares);
    await act(async () => result.current.reload());
    expect(result.current).toMatchObject({ shares: [], loggedIn: false, loading: false, error: "", accountVersion: 0 });
    expect(bridge.listTeamFlowShares).not.toHaveBeenCalled();
  });

  it("returns all visible shares, clears on account change and ignores earlier requests", async () => {
    const shares = [share, { ...share, id: "s2", mine: true }];
    bridge.listTeamFlowShares.mockResolvedValueOnce({ ok: true, data: { shares } });
    const { result, unmount } = renderHook(useFlowShares);
    await waitFor(() => expect(result.current.shares).toEqual(shares));
    const change = bridge.onEnterpriseAccountChanged.mock.calls[0][0];
    let finish!: (value: unknown) => void;
    bridge.listTeamFlowShares.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    act(() => result.current.reload());
    expect(result.current.loading).toBe(true);
    act(() => change({ loggedIn: true }));
    expect(result.current).toMatchObject({ shares: [], loggedIn: true, accountVersion: 1, error: "" });
    await waitFor(() => expect(result.current.shares).toEqual([share]));
    await act(async () => finish({ ok: true, data: { shares } }));
    expect(result.current.shares).toEqual([share]);
    act(() => change({ loggedIn: false }));
    expect(result.current).toMatchObject({ shares: [], loggedIn: false, loading: false, accountVersion: 2 });
    unmount();
    expect(off).toHaveBeenCalledOnce();
  });

  it("ignores late initial account data and allows retry after failure", async () => {
    let finish!: (value: unknown) => void;
    bridge.loadEnterpriseAccount.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    bridge.listTeamFlowShares.mockResolvedValueOnce({ ok: false, error: "无权执行该团队操作" });
    const { result } = renderHook(useFlowShares);
    act(() => bridge.onEnterpriseAccountChanged.mock.calls[0][0]({ loggedIn: true }));
    await act(async () => finish({ ok: true, loggedIn: false }));
    expect(result.current).toMatchObject({ error: "无权执行该团队操作", loading: false, loggedIn: true, accountVersion: 1 });
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.shares).toEqual([share]));
    expect(result.current.error).toBe("");
  });
});

describe("ShareFlowDialog", () => {
  it("requires an explicit active team and sends only the preview, retaining the selection on failure", async () => {
    bridge.collabRoomList.mockResolvedValueOnce({ ok: true, data: { rooms: [
      room, { ...room, id: "p", project_id: "proj" }, { ...room, id: "a", archived_at: "yesterday" },
      { ...room, id: "c", room_kind: "chat" }, { ...room, id: "legacy", project_id: undefined },
    ] } });
    bridge.shareTeamFlow.mockResolvedValueOnce({ ok: false, error: "团队或关联对象不存在" });
    render(<ShareFlowDialog {...props} />);
    const dialog = screen.getByRole("dialog", { name: "分享流程快照" });
    const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: "企业团队" });
    expect(Array.from(select.options, (option) => option.value)).toEqual(["", "room"]);
    expect(select.value).toBe("");
    expect(dialog.textContent).toContain(flow.description);
    expect(dialog.textContent).toContain("不上传步骤指令、对话和运行记录");
    expect(dialog.textContent).not.toContain("内部");
    expect(screen.getByText("编辑")).toBeTruthy();
    expect(screen.getByText("人工确认")).toBeTruthy();
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "确认分享" });
    expect(submit.disabled).toBe(true);
    fireEvent.change(select, { target: { value: room.id } });
    expect(bridge.shareTeamFlow).not.toHaveBeenCalled();
    fireEvent.click(submit);
    expect((await screen.findByRole("alert")).textContent).toContain("团队或关联对象不存在");
    expect(props.onShared).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(select.value).toBe(room.id);
    fireEvent.click(submit);
    await waitFor(() => expect(props.onShared).toHaveBeenCalledOnce());
    expect(bridge.shareTeamFlow.mock.calls).toEqual([[snapshot], [snapshot]]);
  });

  it("allows retrying the room list and cancelling without publishing", async () => {
    bridge.collabRoomList.mockRejectedValueOnce(new Error("offline"));
    render(<ShareFlowDialog {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    expect(await screen.findByRole("option", { name: room.title })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(bridge.shareTeamFlow).not.toHaveBeenCalled();
  });

  it("does not notify the next account after unmount or allow a second submission", async () => {
    let finish!: (value: unknown) => void;
    bridge.shareTeamFlow.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { unmount } = render(<ShareFlowDialog {...props} />);
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: room.id } });
    const submit = screen.getByRole("button", { name: "确认分享" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    unmount();
    await act(async () => finish({ ok: true, data: { id: "s1" } }));
    expect(bridge.shareTeamFlow).toHaveBeenCalledOnce();
    expect(props.onShared).not.toHaveBeenCalled();
  });
});

describe("SharedFlowDetail", () => {
  it("shows only read-only source and steps, and reuses the exact description on request", () => {
    const onBack = vi.fn();
    const onReuse = vi.fn();
    const { container, rerender } = render(<SharedFlowDetail share={share} onBack={onBack} onReuse={onReuse} />);
    for (const text of [flow.name, share.author_name, share.team_name, flow.description, "撰稿", "编辑", "人工确认"]) {
      expect(container.textContent).toContain(text);
    }
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(container.textContent).not.toMatch(/运行|高级编辑器/);
    expect(onReuse).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "用此描述新建" }));
    expect(onReuse.mock.calls).toEqual([[flow.description]]);
    expect(onBack).not.toHaveBeenCalled();
    rerender(<SharedFlowDetail share={share} onBack={onBack} />);
    fireEvent.click(screen.getByRole("button", { name: "返回流程列表" }));
    expect(onBack).toHaveBeenCalledOnce();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    rerender(<SharedFlowDetail share={{ ...share, description: " " }} onBack={onBack} onReuse={onReuse} />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});
