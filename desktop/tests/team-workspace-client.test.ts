import { describe, expect, it, vi } from "vitest";
import {
  listProjects,
  listRooms,
  teamWorkspaceCommand,
  updateTeamProjectLinks,
  type TeamWorkspaceCommandInput,
} from "../electron/collab-room-client";
import "../electron/preload";

const bridge = vi.hoisted(() => ({ exposeInMainWorld: vi.fn(), invoke: vi.fn() }));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: bridge.exposeInMainWorld },
  ipcRenderer: { invoke: bridge.invoke, sendSync: vi.fn() },
  webUtils: {},
}));

const sessionToken = ["test", "pat"].join("-");
const deps = { baseUrl: "https://portal.example.com/", token: sessionToken };
const team_id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const user_id = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
const project_id = "01ARZ3NDEKTSV4RRFFQ69G5FAX";
const commands: TeamWorkspaceCommandInput[] = [
  { action: "create", title: "协作组" },
  { action: "invite", team_id, user_id },
  { action: "transfer", team_id, user_id },
  { action: "dissolve", team_id },
  { action: "link", team_id, project_id },
  { action: "unlink", team_id, project_id },
];

describe("team workspace IPC", () => {
  it("invokes the dedicated channel with just the renderer input", async () => {
    const api = bridge.exposeInMainWorld.mock.calls.find(([name]) => name === "agenticxDesktop")?.[1];
    expect(api.teamWorkspaceCommand).toBeTypeOf("function");
    const reply = { ok: false, error: "enterprise-login-required" };
    bridge.invoke.mockResolvedValueOnce(reply);
    expect(await api.teamWorkspaceCommand(commands[0])).toEqual(reply);
    expect(bridge.invoke.mock.calls).toEqual([["team-workspace-command", commands[0]]]);
  });

  it.each(commands)("posts only the $action fields and returns only team_id", async (input) => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ data: { team_id, token: deps.token } }),
    );
    const injectedToken = ["un", "trusted"].join("");
    const payload = { ...input, role: "owner", token: injectedToken };
    const result = await teamWorkspaceCommand({ ...deps, fetchImpl }, payload);
    expect(result).toEqual({ ok: true, data: { team_id } });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://portal.example.com/api/desktop/team-workspaces");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      authorization: `Bearer ${sessionToken}`,
      "content-type": "application/json",
    });
    expect(JSON.parse(String(init?.body))).toEqual(input);
  });

  it("rejects incomplete IPC input before making a request", async () => {
    const fetchImpl = vi.fn();
    const input = { action: "link", team_id } as TeamWorkspaceCommandInput;
    expect(await teamWorkspaceCommand({ ...deps, fetchImpl }, input)).toEqual({
      ok: false, error: "团队操作参数无效",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [400, "团队操作参数无效"],
    [401, "企业登录已失效，请重新登录"],
    [403, "无权执行该团队操作"],
    [404, "团队或关联对象不存在"],
    [500, "云房间服务暂时不可用"],
  ] as const)("returns a safe failure on HTTP %i", async (status, error) => {
    const fetchImpl = async () => Response.json({ message: deps.token }, { status });
    expect(await teamWorkspaceCommand({ ...deps, fetchImpl }, commands[1])).toEqual({ ok: false, error });
  });

  it("rejects an incomplete success response", async () => {
    const fetchImpl = async () => Response.json({ data: {} });
    expect(await teamWorkspaceCommand({ ...deps, fetchImpl }, commands[0])).toEqual({
      ok: false, error: "云房间服务暂时不可用",
    });
  });
});

describe("team workspace lists", () => {
  it("keeps the original room fields including nullable project_id", async () => {
    const rooms = [{ id: team_id, room_kind: "team", project_id: null, archived_at: null, created_by: user_id }];
    const fetchImpl = async () => Response.json({ data: { rooms } });
    expect(await listRooms({ ...deps, fetchImpl })).toEqual({ ok: true, data: { rooms } });
  });

  it("retains project ownership and team membership alongside legacy projects", async () => {
    const projects = [
      { id: project_id, name: "关联项目", owner_user_id: user_id, settings: { team_id } },
      { id: "legacy", name: "旧项目" },
    ];
    const fetchImpl = async () => Response.json({ data: { projects } });
    const result = await listProjects({ ...deps, fetchImpl });
    expect(result).toMatchObject({ ok: true, data: { projects } });
    if (!result.ok) return;
    expect(result.data.projects[1].settings?.team_id).toBeUndefined();
    expect(result.data.projects[1].owner_user_id).toBeUndefined();
  });

  it("updates only matching cache rows on link, unlink and dissolve without losing other settings", () => {
    const project = { id: project_id, owner_user_id: user_id };
    const sameTeam = { id: "second", settings: { team_id, skills: ["s"] } };
    const other = { id: "other", settings: { team_id: "other-team" } };
    const linked = updateTeamProjectLinks([project, sameTeam, other], { action: "link", team_id, project_id });
    expect(linked).toEqual([{ ...project, settings: { team_id } }, sameTeam, other]);
    const unlinked = updateTeamProjectLinks(linked, { action: "unlink", team_id, project_id });
    expect(unlinked).toEqual([{ ...project, settings: {} }, sameTeam, other]);
    expect(updateTeamProjectLinks(linked, { action: "dissolve", team_id })).toEqual([
      { ...project, settings: {} }, { id: "second", settings: { skills: ["s"] } }, other,
    ]);
  });
});
