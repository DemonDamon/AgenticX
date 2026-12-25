/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import type { Team, TeamMember } from "./api";
import { ProjectDialogueWorkbench, type ProjectDialogueWorkbenchProps } from "./ProjectDialogueWorkbench";

const { studioFetchMock, flowFlags } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
  flowFlags: { FLOW_CANVAS_ENTRY_ENABLED: true },
}));

vi.mock("../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

vi.mock("./flows/flow-flags", () => flowFlags);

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
  group_id: "g1",
};

const teamT2: Team = {
  ...teamT1,
  id: "t2",
  name: "第二个项目",
  group_id: "g2",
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
  card: { prompt: "负责实现", tools: ["file_read"], skills: ["testing"], brains: ["kb1"] },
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

function workItemFixture() {
  return {
    id: "wi-1",
    group_id: "g1",
    title: "完成接口文档",
    status: "in_progress",
    owner_kind: "avatar",
    owner_id: "av-1",
    definition_of_done: "通过评审",
    artifact_paths: [],
    blocked_by: [],
    version: 1,
  };
}

function flowRunFixture() {
  return {
    run_id: "r1",
    team_id: "t1",
    flow_id: "f1",
    flow_version: "1.1.0",
    status: "running",
    current_node_id: "step_1",
    definition: {
      version: "1.1.0",
      nodes: [{ id: "step_1", type: "prompt", name: "汇总日报", config: {} }],
      edges: [],
    },
    node_runs: {},
    artifact_refs: [],
    returns: [],
    error: null,
    created_by: "local-owner",
    created_at: "2026-12-20T10:00:00Z",
    updated_at: "2026-12-20T10:00:00Z",
    trigger_type: "manual",
  };
}

function artifactFixture(overrides: Record<string, unknown> = {}) {
  return {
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
    ...overrides,
  };
}

function updatedMember(): TeamMember {
  return {
    ...memberDev,
    card_version: 2,
    card: { prompt: "负责高质量实现", tools: ["file_read", "bash"], skills: ["testing"], brains: ["kb1"] },
  };
}

function baseProps(overrides: Partial<ProjectDialogueWorkbenchProps> = {}): ProjectDialogueWorkbenchProps {
  return {
    team: teamT1,
    members: [memberDev],
    canEdit: true,
    enablingGroup: false,
    onEnterGroupChat: vi.fn(),
    onEnableGroupChat: vi.fn(),
    onOpenTasks: vi.fn(),
    onOpenFlows: vi.fn(),
    onOpenArtifacts: vi.fn(),
    onManageMembers: vi.fn(),
    onMembersChanged: vi.fn(async () => undefined),
    onMemberUpdated: vi.fn(),
    onNotice: vi.fn(),
    ...overrides,
  };
}

function registerDefaultRoutes() {
  route("GET", "/api/groups/g1/work-items", () => okJson({ items: [workItemFixture()] }));
  route("GET", "/api/groups/g2/work-items", () => okJson({ items: [] }));
  route("GET", "/api/flows/runs?team_id=t1", () => okJson({ runs: [flowRunFixture()] }));
  route("GET", "/api/flows/runs?team_id=t2", () => okJson({ runs: [] }));
  route("GET", "/api/teams/t1/artifacts", () => okJson({ artifacts: [artifactFixture()] }));
  route("GET", "/api/teams/t2/artifacts", () => okJson({ artifacts: [] }));
  route("GET", "/api/teams/t1/assistant", () => okJson({ assistant: { model: "model-a" } }));
  route("GET", "/api/teams/t2/assistant", () => okJson({ assistant: { model: "model-a2" } }));
}

describe("ProjectDialogueWorkbench", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    flowFlags.FLOW_CANVAS_ENTRY_ENABLED = true;
    routes.clear();
    studioFetchMock.mockReset();
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const handler = routes.get(`${init?.method ?? "GET"} ${path}`);
      return handler ? handler(init) : errJson(500, `unexpected ${init?.method ?? "GET"} ${path}`);
    });
    useAppStore.setState({ apiToken: "tok" });
    registerDefaultRoutes();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the assistant badge and real recent tasks/artifacts, and jumps via onOpenTasks/onOpenArtifacts", async () => {
    const props = baseProps();
    render(<ProjectDialogueWorkbench {...props} />);

    // Left column assistant entry + roster first item.
    expect(await screen.findByRole("button", { name: /进入项目群聊/ })).toBeTruthy();
    expect(screen.getByText("研发交付项目")).toBeTruthy();
    expect(screen.getByRole("button", { name: /项目助理/ })?.getAttribute("aria-pressed")).toBe("true");

    // Right badge card shows the assistant identity and group status.
    expect(await screen.findByText("最近任务")).toBeTruthy();
    expect(screen.getByText("@研发交付项目")).toBeTruthy();
    expect(screen.getByText("项目群聊已就绪")).toBeTruthy();

    // Real recent tasks (work item + flow run) are clickable.
    fireEvent.click(await screen.findByRole("button", { name: /完成接口文档/ }));
    expect(props.onOpenTasks).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: /汇总日报/ })).toBeTruthy();

    // Real recent artifacts are clickable.
    fireEvent.click(await screen.findByRole("button", { name: /技术方案/ }));
    expect(props.onOpenArtifacts).toHaveBeenCalledTimes(1);
  });

  it("switches badge to a member and saves edited prompt/tools via PATCH /api/teams/t1/members/m1", async () => {
    route("PATCH", "/api/teams/t1/members/m1", () =>
      okJson({ member: updatedMember(), avatar_sync: { status: "applied", avatar_id: "av-1", card_version: 2 } }),
    );
    const props = baseProps();
    render(<ProjectDialogueWorkbench {...props} />);

    fireEvent.click(await screen.findByRole("button", { name: /开发工程师/ }));
    // Badge card now targets the member.
    expect(await screen.findByText("v1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "能力配置" }));
    const promptInput = await screen.findByLabelText(/角色设定/);
    fireEvent.change(promptInput, { target: { value: "负责高质量实现" } });
    fireEvent.change(screen.getByLabelText(/工具/), { target: { value: "file_read, bash" } });

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(callsTo("PATCH", "/api/teams/t1/members/m1")).toHaveLength(1));
    const body = JSON.parse(String(callsTo("PATCH", "/api/teams/t1/members/m1")[0][1]?.body));
    expect(body.card.prompt).toBe("负责高质量实现");
    expect(body.card.tools).toEqual(["file_read", "bash"]);
    await waitFor(() => expect(props.onMemberUpdated).toHaveBeenCalled());
    expect(props.onMemberUpdated).toHaveBeenCalledWith(updatedMember(), expect.objectContaining({ status: "applied" }));
  });

  it("edits the assistant model for the project assistant via PUT /api/teams/t1/assistant", async () => {
    route("PUT", "/api/teams/t1/assistant", () => okJson({ assistant: { model: "model-b" } }));
    const props = baseProps();
    render(<ProjectDialogueWorkbench {...props} />);

    fireEvent.click(await screen.findByRole("button", { name: "能力配置" }));
    const modelInput = await screen.findByDisplayValue("model-a");
    fireEvent.change(modelInput, { target: { value: "model-b" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(callsTo("PUT", "/api/teams/t1/assistant")).toHaveLength(1));
    const body = JSON.parse(String(callsTo("PUT", "/api/teams/t1/assistant")[0][1]?.body));
    expect(body.model).toBe("model-b");
    await waitFor(() => expect(props.onNotice).toHaveBeenCalledWith({ kind: "ok", text: "能力配置已更新" }));
  });

  it("runs the propose -> apply flow, clears the draft and fires onMembersChanged + ok notice", async () => {
    const proposed = [
      {
        role_key: "frontend",
        role_name: "前端工程师",
        deliverables: ["交付登录页面"],
        tools: ["file_read"],
        skills: ["testing"],
      },
    ];
    route("POST", "/api/teams/t1/assistant/propose", () => okJson({ roles: proposed }));
    route("POST", "/api/teams/t1/assistant/apply", () =>
      okJson({
        members: [
          {
            ...memberDev,
            member_id: "m2",
            role_key: "frontend",
            role_name: "前端工程师",
            avatar_id: "av-2",
          },
        ],
      }),
    );
    const props = baseProps();
    render(<ProjectDialogueWorkbench {...props} />);

    const goalInput = await screen.findByPlaceholderText(/描述项目要做的事/);
    fireEvent.change(goalInput, { target: { value: "做一个登录页面并补测试" } });
    fireEvent.change(screen.getByPlaceholderText(/本地代码仓库路径/), { target: { value: "/workspace/app" } });
    fireEvent.click(screen.getByRole("button", { name: "生成班底方案" }));

    await waitFor(() => expect(callsTo("POST", "/api/teams/t1/assistant/propose")).toHaveLength(1));
    const proposeBody = JSON.parse(String(callsTo("POST", "/api/teams/t1/assistant/propose")[0][1]?.body));
    expect(proposeBody).toEqual(
      expect.objectContaining({ goal: "做一个登录页面并补测试", repo_path: "/workspace/app", actor: "local-owner" }),
    );

    expect(await screen.findByText("前端工程师")).toBeTruthy();
    expect(screen.getByText(/交付登录页面/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "一键组建团队" }));
    await waitFor(() => expect(callsTo("POST", "/api/teams/t1/assistant/apply")).toHaveLength(1));
    const applyBody = JSON.parse(String(callsTo("POST", "/api/teams/t1/assistant/apply")[0][1]?.body));
    expect(applyBody.roles).toEqual(proposed);

    await waitFor(() => expect(props.onMembersChanged).toHaveBeenCalledTimes(1));
    expect(props.onNotice).toHaveBeenCalledWith({
      kind: "ok",
      text: "已按方案组建 1 位数字专家并同步至项目群聊",
    });
    // Draft cleared after a successful apply.
    expect((screen.getByPlaceholderText(/描述项目要做的事/) as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "一键组建团队" })).toBeNull();
  });

  it("shows the propose error inline and keeps the filled goal", async () => {
    route("POST", "/api/teams/t1/assistant/propose", () => errJson(500, "propose_failed"));
    render(<ProjectDialogueWorkbench {...baseProps()} />);

    const goalInput = await screen.findByPlaceholderText(/描述项目要做的事/);
    fireEvent.change(goalInput, { target: { value: "保留这段目标" } });
    fireEvent.click(screen.getByRole("button", { name: "生成班底方案" }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("propose_failed");
    expect((goalInput as HTMLInputElement).value).toBe("保留这段目标");
  });

  it("discards stale results when team.id switches", async () => {
    const stale = deferred<ReturnType<typeof okJson>>();
    route("GET", "/api/teams/t1/artifacts", () => stale.promise);
    route("GET", "/api/teams/t2/artifacts", () =>
      okJson({ artifacts: [artifactFixture({ team_id: "t2", artifact_id: "art-2", title: "第二个项目的产物" })] }),
    );
    // t2 has no work items / flow runs; keep the recent-tasks area quiet with empties.
    route("GET", "/api/teams/t2/assistant", () => okJson({ assistant: { model: "model-a2" } }));

    const props = baseProps();
    const { rerender } = render(<ProjectDialogueWorkbench {...props} />);
    expect(await screen.findByText("最近任务")).toBeTruthy();

    rerender(<ProjectDialogueWorkbench {...props} team={teamT2} members={[]} />);
    expect(await screen.findByRole("button", { name: /第二个项目的产物/ })).toBeTruthy();

    // The t1 response arrives late and must be discarded.
    stale.resolve(okJson({ artifacts: [artifactFixture({ title: "迟到的旧产物" })] }));
    await waitFor(() => expect(screen.queryByText("迟到的旧产物")).toBeNull());
    expect(screen.getByRole("button", { name: /第二个项目的产物/ })).toBeTruthy();
  });

  it("hides propose section and save buttons when canEdit is false", async () => {
    render(<ProjectDialogueWorkbench {...baseProps({ canEdit: false })} />);

    expect(await screen.findByText("最近任务")).toBeTruthy();
    expect(screen.queryByText("让项目助理自动搭班底")).toBeNull();
    expect(screen.queryByRole("button", { name: "管理成员" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "能力配置" }));
    expect(await screen.findByLabelText(/项目助理模型/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "保存配置" })).toBeNull();
  });
});
