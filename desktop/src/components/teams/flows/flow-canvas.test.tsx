/** @vitest-environment jsdom */
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../i18n/i18n";
import { useAppStore } from "../../../store";
import type { InterveneRequest, PaneGraphState } from "../../graph/graph-types";
import type { Team, TeamMember } from "../api";
import { FlowApiError } from "./api";
import { FlowCanvas } from "./FlowCanvas";
import type { Flow, FlowDecision, FlowDefinition, FlowNode, FlowNodeRun, FlowRun } from "./flow-types";

type CanvasStubProps = {
  state: PaneGraphState;
  preferAgentView: boolean;
  onSelectIds: (ids: string[]) => void;
  onIntervene: (body: InterveneRequest) => Promise<{ ok: boolean; warnings: string[] }>;
  onRequestForceReassign: (body: InterveneRequest) => void;
};

type PollerOptions = {
  fetchRun: (runId: string) => Promise<FlowRun>;
  onRun: (run: FlowRun) => void;
  onError: (err: unknown) => void;
};

const { studioFetchMock, canvasProps, fakePoller } = vi.hoisted(() => {
  const fakePoller = {
    options: null as unknown,
    startCalls: [] as FlowRun[],
    stopCount: 0,
    start(run: FlowRun) {
      this.startCalls.push(run);
      (this.options as PollerOptions).onRun(run);
    },
    stop() {
      this.stopCount += 1;
    },
    isActive: () => false,
  };
  return { studioFetchMock: vi.fn(), canvasProps: {} as CanvasStubProps, fakePoller };
});

vi.mock("../../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

vi.mock("../../graph/RunGraphCanvas", () => ({
  RunGraphCanvas: (props: CanvasStubProps) => {
    Object.assign(canvasProps, props);
    return <div data-testid="flow-canvas" />;
  },
}));

vi.mock("./run-poller", () => ({
  createRunPoller: (options: PollerOptions) => {
    fakePoller.options = options;
    return fakePoller;
  },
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

const reviewer: TeamMember = { ...memberA, member_id: "m2", role_key: "test-engineer", role_name: "测试" };

function node(id: string): FlowNode {
  return { id, type: "prompt", config: { instruction: "做点事" } };
}

const STARTER: FlowDefinition = {
  version: "1.1.0",
  nodes: [{ id: "start", type: "prompt", config: { instruction: "描述这一步要做什么" } }],
  edges: [],
};

const flowA: Flow = {
  flow_id: "f1",
  team_id: "t1",
  name: "评审流程",
  description: "",
  definition: STARTER,
  created_by: "local-owner",
  created_at: "2026-12-18T08:00:00+00:00",
  updated_at: "2026-12-18T08:00:00+00:00",
};

const DRAFT: FlowDefinition = {
  version: "1.1.0",
  nodes: [
    {
      id: "collect",
      type: "prompt",
      name: "收集输入",
      config: { instruction: "围绕目标收集必要的输入与上下文：写一份登录页面的测试用例" },
    },
    {
      id: "draft",
      type: "role_step",
      name: "起草",
      config: {
        agent_id: "m2",
        instruction: "以测试工程师的身份，按目标起草一份可评审的草稿：写一份登录页面的测试用例",
        output_contract: "一份可直接评审的草稿，区分事实、假设、风险与待确认项",
      },
    },
    {
      id: "confirm",
      type: "human_confirm",
      name: "人工确认",
      config: {
        approver: "local-owner",
        summary: "请确认草稿是否可以整理成产物。",
        allow_return: true,
        on_timeout: "wait",
      },
    },
    {
      id: "artifact",
      type: "artifact_out",
      name: "产物",
      config: {
        title_template: "草稿 {{date}}",
        path_template: "drafts/{{date}}/{{flow_id}}.md",
        source_node: "draft",
      },
    },
  ],
  edges: [
    { source: "collect", target: "draft" },
    { source: "draft", target: "confirm" },
    { source: "confirm", target: "artifact" },
    { source: "confirm", target: "draft", branch: "return" },
  ],
};

const RUN_BASE = {
  run_id: "r1",
  team_id: "t1",
  flow_id: "f1",
  flow_version: "1.1.0",
  definition: DRAFT,
  artifact_refs: [],
  returns: [],
  error: null,
  created_by: "local-owner",
  created_at: "2026-12-18T08:00:00+00:00",
  updated_at: "2026-12-18T08:00:01+00:00",
};

function nr(status: FlowNodeRun["status"], attempts = 1): FlowNodeRun {
  return {
    status,
    attempts,
    output_summary: null,
    started_at: "2026-12-18T08:00:00+00:00",
    ended_at: status === "running" ? null : "2026-12-18T08:00:01+00:00",
    decision: null,
  };
}

const runRunning: FlowRun = { ...RUN_BASE, status: "running", current_node_id: "collect", node_runs: { collect: nr("running") } };
const runWaiting: FlowRun = {
  ...RUN_BASE,
  status: "waiting_human",
  current_node_id: "confirm",
  node_runs: { collect: nr("succeeded"), draft: nr("succeeded"), confirm: nr("running") },
};
const runSucceeded: FlowRun = {
  ...RUN_BASE,
  status: "succeeded",
  current_node_id: null,
  node_runs: {
    collect: nr("succeeded"),
    draft: nr("succeeded"),
    confirm: {
      ...nr("succeeded"),
      decision: { approved: true, comment: "可以", actor: "local-owner", at: "2026-12-18T08:00:02+00:00" },
    },
    artifact: nr("succeeded"),
  },
  artifact_refs: [{ artifact_id: "a1", node_id: "artifact", path: "drafts/2026-12-18/f1.md", title: "草稿 2026-12-18" }],
};
const runCancelled: FlowRun = { ...RUN_BASE, status: "cancelled", current_node_id: "collect", node_runs: { collect: nr("cancelled") } };
const runFailed: FlowRun = {
  ...RUN_BASE,
  status: "failed",
  current_node_id: "draft",
  node_runs: { collect: nr("succeeded"), draft: nr("failed") },
  error: { code: "node_failed", message: "模型调用失败", node_id: "draft" },
};

type Call = [string, (RequestInit & { headers?: Record<string, string> })?];
type Handler = (init?: RequestInit) => unknown;

const routes = new Map<string, Handler>();

function route(method: string, path: string, handler: Handler) {
  routes.set(`${method} ${path}`, handler);
}

function okJson(body: unknown) {
  return { ok: true, status: 200, statusText: "OK", json: async () => body, text: async () => JSON.stringify(body) };
}

function errJson(status: number, statusText: string, body: unknown) {
  return { ok: false, status, statusText, json: async () => body, text: async () => JSON.stringify(body) };
}

function errValidation(...errors: string[]) {
  return errJson(422, "Unprocessable Entity", { detail: { code: "invalid_flow_definition", errors } });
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

function modalOf(title: string): HTMLElement {
  const heading = screen.getByRole("heading", { name: title });
  return heading.parentElement?.parentElement as HTMLElement;
}

function sectionOf(title: string): HTMLElement {
  return screen.getByRole("heading", { name: title }).closest("section") as HTMLElement;
}

type HarnessProps = {
  flow: Flow;
  members?: TeamMember[];
  canEdit?: boolean;
  onBack?: () => void;
  onDeleted?: () => void;
  onNotice?: (notice: { kind: "ok" | "warn" | "error"; text: string }) => void;
};

/** 渲染画布，并把 onNotice 收到的提示显示出来（真实界面里由团队视图的 Toast 显示）。 */
function Harness({ flow, members, canEdit, onBack, onDeleted, onNotice }: HarnessProps) {
  const [notices, setNotices] = useState<string[]>([]);
  return (
    <>
      <FlowCanvas
        flow={flow}
        members={members ?? [memberA]}
        canEdit={canEdit ?? true}
        onBack={onBack ?? (() => undefined)}
        onDeleted={onDeleted ?? (() => undefined)}
        onNotice={(notice) => {
          onNotice?.(notice);
          setNotices((prev) => [...prev, notice.text]);
        }}
      />
      <div data-testid="notices">
        {notices.map((text, index) => (
          <span key={index}>{text}</span>
        ))}
      </div>
    </>
  );
}

async function renderFlow(props: HarnessProps) {
  const view = render(<Harness {...props} />);
  await waitFor(() => expect(canvasProps.state).toBeDefined());
  return view;
}

async function startRun(flow: Flow = { ...flowA, definition: DRAFT }, members: TeamMember[] = [memberA, reviewer]) {
  route("POST", "/api/flows/f1/runs", () => okJson({ run: runRunning }));
  const view = await renderFlow({ flow, members });
  fireEvent.click(screen.getByRole("button", { name: "试运行" }));
  await waitForCall("POST", "/api/flows/f1/runs");
  return view;
}

async function enterWaiting() {
  act(() => {
    (fakePoller.options as PollerOptions).onRun(runWaiting);
  });
  await screen.findByRole("heading", { name: "需要人工确认" });
}

describe("FlowCanvas", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    useAppStore.setState({ apiBase: "http://studio.test", apiToken: "tok", avatars: [] });
    routes.clear();
    studioFetchMock.mockReset();
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const handler = routes.get(`${init?.method ?? "GET"} ${path}`);
      return handler ? handler(init) : errJson(500, "Error", { detail: `unexpected ${path}` });
    });
    for (const key of Object.keys(canvasProps)) delete canvasProps[key as keyof CanvasStubProps];
    fakePoller.startCalls = [];
    fakePoller.stopCount = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it("passesDefinitionToCanvasAndOpensSelectedNodeInEditor", async () => {
    await renderFlow({ flow: { ...flowA, definition: DRAFT }, members: [memberA, reviewer] });
    expect(Object.keys(canvasProps.state.nodes)).toHaveLength(4);
    expect(canvasProps.state.edges).toHaveLength(4);
    expect(canvasProps.preferAgentView).toBe(false);

    act(() => {
      canvasProps.onSelectIds(["draft"]);
    });
    const section = sectionOf("节点配置");
    const idInput = within(section).getByLabelText("节点 ID") as HTMLInputElement;
    expect(idInput.value).toBe("draft");
    expect(idInput.readOnly).toBe(true);
    expect((within(section).getByLabelText("负责成员") as HTMLSelectElement).value).toBe("m2");
    expect((within(section).getByLabelText("指令") as HTMLTextAreaElement).value).toBe(DRAFT.nodes[1].config.instruction);
    expect((screen.getByLabelText("负责成员") as HTMLSelectElement).value).toBe("m2");
  });

  it("addsConditionNodeFromFormAndRemovesIt", async () => {
    await renderFlow({ flow: flowA, members: [memberA] });
    fireEvent.change(screen.getByLabelText("节点类型"), { target: { value: "condition" } });
    fireEvent.change(screen.getByLabelText("节点 ID"), { target: { value: "check" } });
    fireEvent.change(screen.getByLabelText("判断条件"), { target: { value: 'last.output contains "ready"' } });
    fireEvent.change(screen.getByLabelText("条件为真时走向"), { target: { value: "start" } });
    fireEvent.change(screen.getByLabelText("条件为假时走向"), { target: { value: "start" } });
    fireEvent.click(within(sectionOf("添加节点")).getByRole("button", { name: "添加" }));

    expect(canvasProps.state.nodes.check?.kind).toBe("condition");
    expect(callsTo("PATCH", "/api/flows/f1")).toHaveLength(0);

    act(() => {
      canvasProps.onSelectIds(["check"]);
    });
    fireEvent.click(screen.getByRole("button", { name: "删除节点" }));
    expect(canvasProps.state.nodes).not.toHaveProperty("check");
  });

  it("rejectsMalformedOrTakenNodeIdWithText", async () => {
    await renderFlow({ flow: flowA, members: [memberA] });
    fireEvent.change(screen.getByLabelText("节点 ID"), { target: { value: "Bad ID" } });
    fireEvent.click(within(sectionOf("添加节点")).getByRole("button", { name: "添加" }));
    expect(screen.getByText("节点 ID 不能为空，且要符合格式要求。")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("节点 ID"), { target: { value: "start" } });
    fireEvent.click(within(sectionOf("添加节点")).getByRole("button", { name: "添加" }));
    expect(screen.getByText("节点 ID「start」已被使用。")).toBeTruthy();
    expect(Object.keys(canvasProps.state.nodes)).toEqual(["start"]);
  });

  it("addsAndRemovesEdgeFromForm", async () => {
    await renderFlow({ flow: { ...flowA, definition: { version: "1.1.0", nodes: [node("start"), node("node_1")], edges: [] } } });
    const section = sectionOf("添加边");
    fireEvent.change(within(section).getByLabelText("起点"), { target: { value: "start" } });
    fireEvent.change(within(section).getByLabelText("终点"), { target: { value: "node_1" } });
    fireEvent.change(within(section).getByLabelText("分支"), { target: { value: "true" } });
    fireEvent.click(within(section).getByRole("button", { name: "添加" }));
    expect(canvasProps.state.edges[0]?.id).toBe("start->node_1#true");
    expect(canvasProps.state.edges[0]?.label).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "移除这条边" }));
    expect(canvasProps.state.edges).toHaveLength(0);
  });

  it("canvasInterventionsNeverChangeDefinitionOrSendRequests", async () => {
    const noticeMock = vi.fn();
    await renderFlow({ flow: { ...flowA, definition: DRAFT }, members: [memberA, reviewer], onNotice: noticeMock });
    const before = Object.keys(canvasProps.state.nodes);
    let result: { ok: boolean; warnings: string[] } | undefined;
    await act(async () => {
      result = await canvasProps.onIntervene({ op: "pause", version: 0, payload: {} });
      canvasProps.onRequestForceReassign({ op: "edge_reassign", version: 0, payload: {} });
    });
    expect(result).toEqual({ ok: false, warnings: [] });
    expect(Object.keys(canvasProps.state.nodes)).toEqual(before);
    expect(
      (studioFetchMock.mock.calls as Call[]).filter((call) => call[0].startsWith("/api/graph/")),
    ).toHaveLength(0);
    expect(noticeMock).toHaveBeenCalledTimes(1);
    expect(noticeMock).toHaveBeenCalledWith({
      kind: "warn",
      text: "流程画布只用于查看与试运行：暂停、恢复、改派等运行干预操作在这里不可用。",
    });
  });

  it("blocksSaveOnLocalErrorsAndSendsPatchWhenTheyPass", async () => {
    route("PATCH", "/api/flows/f1", () => okJson({ flow: { ...flowA, definition: STARTER } }));
    await renderFlow({
      flow: { ...flowA, definition: { version: "1.1.0", nodes: [node("start"), node("start2")], edges: [] } },
    });
    // 「保存流程」只在有未保存的修改时出现，所以先改一个字段把工作副本弄脏。
    act(() => {
      canvasProps.onSelectIds(["start2"]);
    });
    fireEvent.change(within(sectionOf("节点配置")).getByLabelText("指令"), { target: { value: "临时指令" } });
    fireEvent.click(screen.getByRole("button", { name: "应用修改" }));
    expect(screen.getByText("有未保存的修改")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存流程" }));
    expect(callsTo("PATCH", "/api/flows/f1")).toHaveLength(0);
    expect(screen.getByText("流程定义未通过校验：")).toBeTruthy();
    expect(screen.getByText("有且只能有一个没有入边的起点节点，实际有 2 个。")).toBeTruthy();

    act(() => {
      canvasProps.onSelectIds(["start2"]);
    });
    fireEvent.click(screen.getByRole("button", { name: "删除节点" }));
    expect(screen.getByText("有未保存的修改")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存流程" }));
    expect(bodyOf(await waitForCall("PATCH", "/api/flows/f1"))).toEqual({
      team_id: "t1",
      definition: { version: "1.1.0", nodes: [node("start")], edges: [] },
      actor: "local-owner",
    });
    await screen.findByText("流程已保存");
    expect(screen.queryByText("有未保存的修改")).toBeNull();
  });

  it("listsBackendValidationErrorsBesideCanvas", async () => {
    route("PATCH", "/api/flows/f1", () =>
      errValidation("节点 draft 的 agent_id 不存在于团队", "节点 confirm 最多只能有一条默认出边，实际 2 条"),
    );
    await renderFlow({ flow: { ...flowA, definition: DRAFT }, members: [memberA, reviewer] });
    act(() => {
      canvasProps.onSelectIds(["collect"]);
    });
    fireEvent.change(within(sectionOf("节点配置")).getByLabelText("指令"), { target: { value: "新的指令" } });
    fireEvent.click(screen.getByRole("button", { name: "应用修改" }));
    fireEvent.click(screen.getByRole("button", { name: "保存流程" }));

    const title = await screen.findByText("流程定义未通过校验：");
    const list = title.nextElementSibling as HTMLElement;
    expect(list.tagName).toBe("UL");
    expect(Array.from(list.querySelectorAll("li")).map((item) => item.textContent)).toEqual([
      "节点 draft 的 agent_id 不存在于团队",
      "节点 confirm 最多只能有一条默认出边，实际 2 条",
    ]);
    expect(Object.keys(canvasProps.state.nodes)).toHaveLength(4);
    expect(screen.queryByText("流程已保存")).toBeNull();
    expect(screen.getByText("有未保存的修改")).toBeTruthy();
  });

  it("deletesFlowWithConfirmAndReturnsOnNotFound", async () => {
    const deletePath = "/api/flows/f1?team_id=t1&actor=local-owner";
    let attempts = 0;
    route("DELETE", deletePath, () => {
      attempts += 1;
      return attempts === 1 ? errJson(404, "Not Found", { detail: "flow_not_found" }) : okJson({ ok: true });
    });

    const onDeleted = vi.fn();
    const first = await renderFlow({ flow: flowA, onDeleted });
    fireEvent.click(screen.getByRole("button", { name: "删除流程" }));
    const dialog = modalOf("删除流程");
    expect(within(dialog).getByText("删除流程「评审流程」？此操作无法撤销。")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitForCall("DELETE", deletePath);
    expect(onDeleted).toHaveBeenCalledTimes(1);
    first.unmount();

    const onDeletedAgain = vi.fn();
    await renderFlow({ flow: flowA, onDeleted: onDeletedAgain });
    fireEvent.click(screen.getByRole("button", { name: "删除流程" }));
    fireEvent.click(within(modalOf("删除流程")).getByRole("button", { name: "删除" }));
    await waitForCall("DELETE", deletePath);
    expect(onDeletedAgain).toHaveBeenCalledTimes(1);
  });

  it("startsRunWithTeamIdAndActorThenTracksResponse", async () => {
    await startRun();
    expect(bodyOf(callsTo("POST", "/api/flows/f1/runs")[0])).toEqual({ team_id: "t1", actor: "local-owner" });
    expect(fakePoller.startCalls[0]?.run_id).toBe("r1");
    expect(screen.getByRole("button", { name: "取消运行" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "试运行" })).toBeNull();
    expect(screen.getAllByText("执行中").length).toBeGreaterThan(0);
    expect(canvasProps.state.nodes.collect?.status).toBe("running");
  });

  it("pollsRunThroughGetFlowRunWithApiToken", async () => {
    route("GET", "/api/flows/runs/r1", () => okJson({ run: runWaiting }));
    await startRun();
    const run = await (fakePoller.options as PollerOptions).fetchRun("r1");
    expect(run.status).toBe("waiting_human");
    const call = callsTo("GET", "/api/flows/runs/r1");
    expect(call).toHaveLength(1);
    expect(call[0][1]?.headers?.["x-agx-desktop-token"]).toBe("tok");
  });

  it("stopsPollingWhenLeavingCanvasOrUnmounting", async () => {
    await startRun();
    const afterStart = fakePoller.stopCount;
    fireEvent.click(screen.getByRole("button", { name: "返回流程列表" }));
    expect(fakePoller.stopCount).toBe(afterStart + 1);
    cleanup();

    const second = await startRun();
    const beforeUnmount = fakePoller.stopCount;
    second.unmount();
    expect(fakePoller.stopCount).toBe(beforeUnmount + 1);

    route("POST", "/api/flows/runs/r1/cancel", () => okJson({ run: runCancelled }));
    await startRun();
    fireEvent.click(screen.getByRole("button", { name: "取消运行" }));
    await waitFor(() => expect(screen.getAllByText("已取消").length).toBeGreaterThan(0));
  });

  it("recolorsNodesAsRunRecordsArrive", async () => {
    await startRun();
    expect(canvasProps.state.nodes.collect?.status).toBe("running");
    expect(canvasProps.state.nodes.confirm?.status).toBe("pending");

    act(() => {
      (fakePoller.options as PollerOptions).onRun(runWaiting);
    });
    expect(canvasProps.state.nodes.confirm?.status).toBe("blocked");
    expect(canvasProps.state.nodes.draft?.status).toBe("done");
    expect(canvasProps.state.nodes.collect?.status).toBe("done");
    expect(canvasProps.state.runId).toBe("r1");
  });

  it("approvesWithCommentAndTracksReturnedRun", async () => {
    route("POST", "/api/flows/runs/r1/decision", () => okJson({ run: runSucceeded }));
    await startRun();
    await enterWaiting();
    expect(screen.getByText("节点「人工确认」在等待你的决定。")).toBeTruthy();
    expect(screen.getByText("请确认草稿是否可以整理成产物。")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("备注"), { target: { value: "可以" } });
    fireEvent.click(screen.getByRole("button", { name: "批准" }));
    expect(bodyOf(await waitForCall("POST", "/api/flows/runs/r1/decision"))).toEqual({
      approved: true,
      comment: "可以",
      actor: "local-owner",
    });
    await waitFor(() => expect(screen.queryByRole("heading", { name: "需要人工确认" })).toBeNull());
    await screen.findByText("已成功");
  });

  it("rejectsWithoutCommentWhenBlank", async () => {
    route("POST", "/api/flows/runs/r1/decision", () => okJson({ run: runSucceeded }));
    await startRun();
    await enterWaiting();
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(bodyOf(await waitForCall("POST", "/api/flows/runs/r1/decision"))).toEqual({
      approved: false,
      actor: "local-owner",
    });
  });

  it("showsNotWaitingErrorAndRefreshesRun", async () => {
    route("POST", "/api/flows/runs/r1/decision", () => errJson(409, "Conflict", { detail: "flow_run_not_waiting" }));
    route("GET", "/api/flows/runs/r1", () => okJson({ run: runSucceeded }));
    await startRun();
    await enterWaiting();
    fireEvent.click(screen.getByRole("button", { name: "批准" }));
    expect(
      await screen.findByText("这次运行已不在等待确认的状态，可能已被处理；已刷新运行状态。"),
    ).toBeTruthy();
    expect(callsTo("GET", "/api/flows/runs/r1")).toHaveLength(1);
    await screen.findByText("已成功");
  });

  it("laterOnlyClosesDialogAndKeepsRunWaiting", async () => {
    await startRun();
    await enterWaiting();
    fireEvent.click(screen.getByRole("button", { name: "稍后处理" }));
    expect(screen.queryByRole("heading", { name: "需要人工确认" })).toBeNull();
    expect(callsTo("POST", "/api/flows/runs/r1/decision")).toHaveLength(0);
    expect(canvasProps.state.nodes.confirm?.status).toBe("blocked");

    fireEvent.click(screen.getByRole("button", { name: "去确认" }));
    expect(screen.getByRole("heading", { name: "需要人工确认" })).toBeTruthy();
  });

  it("cancelsRunWithActorAndShowsReturnedStatus", async () => {
    await startRun();
    route("POST", "/api/flows/runs/r1/cancel", () => okJson({ run: runCancelled }));
    fireEvent.click(screen.getByRole("button", { name: "取消运行" }));
    expect(bodyOf(await waitForCall("POST", "/api/flows/runs/r1/cancel"))).toEqual({ actor: "local-owner" });
    await waitFor(() => expect(screen.getAllByText("已取消").length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: "取消运行" })).toBeNull();
    expect(screen.getByRole("button", { name: "试运行" })).toBeTruthy();
  });

  it("listsArtifactsAndRunErrorAfterRunEnds", async () => {
    await startRun();
    act(() => {
      (fakePoller.options as PollerOptions).onRun(runSucceeded);
    });
    expect(await screen.findByText("草稿 2026-12-18")).toBeTruthy();
    expect(screen.getByText("drafts/2026-12-18/f1.md")).toBeTruthy();

    act(() => {
      (fakePoller.options as PollerOptions).onRun(runFailed);
    });
    expect(await screen.findByText("运行失败：模型调用失败")).toBeTruthy();
    expect(screen.queryByText("草稿 2026-12-18")).toBeNull();
    expect(screen.getByText("这次运行没有产生产物。")).toBeTruthy();
  });

  it("showsLimitReachedAndNotActiveErrors", async () => {
    route("POST", "/api/flows/f1/runs", () => errJson(409, "Conflict", { detail: "flow_run_limit_reached" }));
    await renderFlow({ flow: { ...flowA, definition: DRAFT }, members: [memberA, reviewer] });
    fireEvent.click(screen.getByRole("button", { name: "试运行" }));
    expect(await screen.findByText("同时运行的流程已到上限（8 个），请等其它运行结束后再试。")).toBeTruthy();
    expect(fakePoller.startCalls).toHaveLength(0);

    route("POST", "/api/flows/f1/runs", () => okJson({ run: runRunning }));
    fireEvent.click(screen.getByRole("button", { name: "试运行" }));
    await screen.findByRole("button", { name: "取消运行" });
    route("POST", "/api/flows/runs/r1/cancel", () => errJson(409, "Conflict", { detail: "flow_run_not_active" }));
    fireEvent.click(screen.getByRole("button", { name: "取消运行" }));
    expect(await screen.findByText("这次运行已经结束，无法取消。")).toBeTruthy();
  });

  it("rendersReadOnlyCanvasWithoutEditingControls", async () => {
    await renderFlow({ flow: { ...flowA, definition: DRAFT }, members: [memberA], canEdit: false });
    expect(
      screen.getByText("当前为只读：可以查看流程与运行状态，不能修改，也不能启动运行。"),
    ).toBeTruthy();
    for (const name of ["保存流程", "删除流程", "试运行", "添加节点"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("heading", { name: "添加节点" })).toBeNull();
    expect(Object.keys(canvasProps.state.nodes)).toHaveLength(4);
  });

  it("showsForbiddenTextWhenServerReturns403", async () => {
    route("PATCH", "/api/flows/f1", () => errJson(403, "Forbidden", { detail: "mentor_permission_denied" }));
    route("POST", "/api/flows/f1/runs", () => errJson(403, "Forbidden", { detail: "mentor_permission_denied" }));
    await renderFlow({ flow: flowA });
    act(() => {
      canvasProps.onSelectIds(["start"]);
    });
    fireEvent.change(within(sectionOf("节点配置")).getByLabelText("指令"), { target: { value: "新指令" } });
    fireEvent.click(screen.getByRole("button", { name: "应用修改" }));
    fireEvent.click(screen.getByRole("button", { name: "保存流程" }));
    expect(await screen.findByText("当前操作者没有权限执行此操作（需要团队创建者或导师身份）。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "试运行" }));
    await waitForCall("POST", "/api/flows/f1/runs");
    expect(callsTo("POST", "/api/flows/f1/runs")).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getAllByText("当前操作者没有权限执行此操作（需要团队创建者或导师身份）。").length).toBeGreaterThan(0),
    );
    expect(fakePoller.startCalls).toHaveLength(0);
  });

  it("showsRunMissingAndLoadFailedTextsWhenPollingFails", async () => {
    await startRun();
    act(() => {
      (fakePoller.options as PollerOptions).onError(new Error("network"));
    });
    expect(screen.getByText("流程数据加载失败")).toBeTruthy();
    expect(screen.queryByText("这次运行已不存在。")).toBeNull();

    // 之后收到新的运行记录时，加载失败的提示消失。
    act(() => {
      (fakePoller.options as PollerOptions).onRun(runWaiting);
    });
    expect(screen.queryByText("流程数据加载失败")).toBeNull();

    act(() => {
      (fakePoller.options as PollerOptions).onError(new FlowApiError(404, "flow_run_not_found", null, []));
    });
    expect(screen.getByText("这次运行已不存在。")).toBeTruthy();
    expect(screen.queryByText("流程数据加载失败")).toBeNull();
  });

  it("showsJoinedErrorListWhenDecisionReturns422", async () => {
    route("POST", "/api/flows/runs/r1/decision", () =>
      errJson(422, "Unprocessable Entity", {
        detail: { code: "invalid_flow_payload", errors: ["approved 须为布尔值", "comment 须为字符串"] },
      }),
    );
    await startRun();
    await enterWaiting();
    fireEvent.click(screen.getByRole("button", { name: "批准" }));
    expect(
      await screen.findByText("invalid_flow_payload；approved 须为布尔值；comment 须为字符串"),
    ).toBeTruthy();
  });

  it("showsRunMissingTextWhenDecisionReturns404", async () => {
    route("POST", "/api/flows/runs/r1/decision", () => errJson(404, "Not Found", { detail: "flow_run_not_found" }));
    await startRun();
    await enterWaiting();
    fireEvent.click(screen.getByRole("button", { name: "批准" }));
    await waitForCall("POST", "/api/flows/runs/r1/decision");
    expect(await screen.findByText("这次运行已不存在。")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "需要人工确认" })).toBeNull();
    expect(screen.getByText("还没有运行记录。点击「试运行」会按已保存的流程启动一次运行。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "试运行" })).toBeTruthy();
  });

  it("tracksRunAlongReturnEdgeAfterRejection", async () => {
    const returned: FlowDecision = {
      approved: false,
      comment: "重写",
      actor: "local-owner",
      at: "2026-12-18T08:00:02+00:00",
    };
    const runBackToDraft: FlowRun = {
      ...RUN_BASE,
      status: "running",
      current_node_id: "draft",
      node_runs: {
        collect: nr("succeeded"),
        draft: nr("running", 2),
        confirm: { ...nr("rejected"), decision: returned },
      },
      returns: [{ from_node_id: "confirm", to_node_id: "draft", reason: "rejected", comment: "重写", at: returned.at }],
    };
    route("POST", "/api/flows/runs/r1/decision", () => okJson({ run: runBackToDraft }));
    await startRun();
    await enterWaiting();
    fireEvent.change(screen.getByLabelText("备注"), { target: { value: "重写" } });
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(bodyOf(await waitForCall("POST", "/api/flows/runs/r1/decision"))).toEqual({
      approved: false,
      comment: "重写",
      actor: "local-owner",
    });

    expect(await screen.findByText("confirm → draft · rejected · 重写")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "需要人工确认" })).toBeNull();
    // 退回边把运行带回起草节点：界面按新记录更新，并继续跟踪这次运行。
    expect(canvasProps.state.nodes.draft?.status).toBe("running");
    expect(canvasProps.state.nodes.confirm?.status).toBe("failed");
    expect(canvasProps.state.nodes.collect?.status).toBe("done");
    expect(screen.getAllByText("执行中").length).toBeGreaterThan(0);
    expect(fakePoller.startCalls[fakePoller.startCalls.length - 1]).toEqual(runBackToDraft);
    expect(screen.getByRole("button", { name: "取消运行" })).toBeTruthy();
  });
});
