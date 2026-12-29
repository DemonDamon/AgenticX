import { describe, expect, it, vi } from "vitest";
import {
  createTeamFlowBridge,
  listTeamFlowShares,
  shareTeamFlow,
  type TeamFlowShare,
  type TeamFlowShareInput,
} from "../electron/collab-room-client";
import "../electron/preload";

const bridge = vi.hoisted(() => ({ exposeInMainWorld: vi.fn(), invoke: vi.fn() }));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: bridge.exposeInMainWorld },
  ipcRenderer: { invoke: bridge.invoke, sendSync: vi.fn() },
  webUtils: {},
}));

const deps = { baseUrl: "https://portal.example.com/", token: ["test", "session"].join("-") };
const url = `${deps.baseUrl}api/desktop/team-flows`;
const input: TeamFlowShareInput = {
  team_id: "01HZX3NDEKTSV4RRFFQ69G5FAA", name: "汇总", description: "整理进度",
  steps: [{ name: "检查", role: "审核" }], trigger_type: "github",
};
const share: TeamFlowShare = {
  ...input, id: "a", team_name: "Team", author_name: "Bob", mine: false, created_at: new Date().toISOString(),
};

describe("team flow desktop bridge", () => {
  it("exposes both preload channels without credentials", async () => {
    const api = bridge.exposeInMainWorld.mock.calls.find(([name]) => name === "agenticxDesktop")?.[1];
    expect(api.listTeamFlowShares).toBeTypeOf("function");
    expect(api.shareTeamFlow).toBeTypeOf("function");
    const reply = { ok: false, error: "enterprise-login-required" };
    bridge.invoke.mockResolvedValue(reply);
    expect(await api.listTeamFlowShares()).toEqual(reply);
    expect(await api.shareTeamFlow(input)).toEqual(reply);
    expect(bridge.invoke.mock.calls).toEqual([["team-flow-shares-list"], ["team-flow-share", input]]);
  });

  it("sends only preview fields and uses the enterprise session even with extra renderer fields", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ data: { id: "a", token: "ignored" } }));
    const untrusted = {
      ...input, token: "ignored", mine: true, files: ["file"], github: { repository: "private" },
      steps: [{ ...input.steps[0], instruction: "private", agent_id: "private" }],
    };
    expect(await shareTeamFlow({ ...deps, fetchImpl }, untrusted)).toEqual({ ok: true, data: { id: "a" } });
    const [target, init] = fetchImpl.mock.calls[0];
    expect(target).toBe(url);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ authorization: `Bearer ${deps.token}`, "content-type": "application/json" });
    expect(JSON.parse(String(init?.body))).toEqual(input);
  });

  it("does not send invalid structured fields", async () => {
    const fetchImpl = vi.fn();
    for (const fields of [{ steps: [null] }, { description: { path: "/private" } }, { trigger_type: "other" }]) {
      expect((await shareTeamFlow({ ...deps, fetchImpl }, { ...input, ...fields } as TeamFlowShareInput)).ok).toBe(false);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps every preview field and removes unrelated response fields", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({
      data: { shares: [{ ...share, sender_id: "ignored", steps: [{ ...share.steps[0], instruction: "ignored" }] }] },
    }));
    expect(await listTeamFlowShares({ ...deps, fetchImpl })).toEqual({ ok: true, data: { shares: [share] } });
    expect(fetchImpl).toHaveBeenCalledWith(url, expect.objectContaining({
      headers: expect.objectContaining({ authorization: `Bearer ${deps.token}` }),
    }));
  });

  it("discards an in-flight response on account change and refuses logged-out requests", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ data: { shares: [share] } }));
    const session = { ...deps, fetchImpl };
    const current = vi.fn().mockReturnValueOnce(session).mockReturnValueOnce({ ...session, token: "changed" }).mockReturnValue(null);
    const api = createTeamFlowBridge(current);
    expect(await api.listTeamFlowShares()).toEqual({ ok: false, error: "enterprise-login-required" });
    expect(await api.shareTeamFlow(input)).toEqual({ ok: false, error: "enterprise-login-required" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, "企业登录已失效，请重新登录"], [403, "无权执行该团队操作"], [404, "团队或关联对象不存在"],
    [422, "流程分享参数无效"], [500, "云房间服务暂时不可用"],
  ] as const)("maps HTTP %i without leaking server messages", async (status, error) => {
    const fetchImpl = async () => Response.json({ message: deps.token }, { status });
    expect(await shareTeamFlow({ ...deps, fetchImpl }, input)).toEqual({ ok: false, error });
    expect(await listTeamFlowShares({ ...deps, fetchImpl })).toEqual({ ok: false, error });
  });

  it("rejects incomplete successful responses", async () => {
    const fetchImpl = async () => Response.json({ data: { shares: [{ ...share, mine: undefined }] } });
    expect((await listTeamFlowShares({ ...deps, fetchImpl })).ok).toBe(false);
    expect((await shareTeamFlow({ ...deps, fetchImpl }, input)).ok).toBe(false);
  });
});
