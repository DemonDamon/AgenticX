import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FlowApiError,
  cancelFlowRun,
  composeFlow,
  createFlow,
  decideFlowRun,
  deleteFlow,
  flowErrorText,
  getFlowRun,
  isFlowApiError,
  isFlowForbidden,
  isFlowNotFound,
  isFlowRouteMissing,
  isFlowRunLimitReached,
  isFlowRunNotActive,
  isFlowRunNotFound,
  isFlowRunNotWaiting,
  isTeamNotFound,
  listFlows,
  listFlowRuns,
  startFlowRun,
  updateFlow,
} from "./api";
import type { Flow, FlowDefinition, FlowNodeRun, FlowRun } from "./flow-types";

const { studioFetchMock } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
}));

vi.mock("../../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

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

const runRunning: FlowRun = {
  ...RUN_BASE,
  status: "running",
  current_node_id: "collect",
  node_runs: { collect: nr("running") },
};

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

const runCancelled: FlowRun = {
  ...RUN_BASE,
  status: "cancelled",
  current_node_id: "collect",
  node_runs: { collect: nr("cancelled") },
};

type Call = [string, (RequestInit & { apiToken?: string; headers?: Record<string, string> })?];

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

function errValidation(...errors: string[]) {
  return errJson(422, "Unprocessable Entity", { detail: { code: "invalid_flow_definition", errors } });
}

function notJson(status: number, statusText: string) {
  return {
    ok: false,
    status,
    statusText,
    json: async () => {
      throw new SyntaxError("Unexpected token");
    },
    text: async () => "not json",
  };
}

describe("flow api", () => {
  beforeEach(() => {
    studioFetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("composes in mention order and fetches team and flow histories separately", async () => {
    const draft = { mode: "model", name: "评审", summary: "准备评审", definition: DRAFT };
    const body = { team_id: "a b", description: "@开发 编写 @测试 验收", agent_ids: ["two", "one"] };
    studioFetchMock.mockResolvedValueOnce(okJson(draft))
      .mockResolvedValueOnce(okJson({ runs: [RUN_BASE] })).mockResolvedValueOnce(okJson({ runs: [] }));
    expect(await composeFlow("tok", body)).toEqual(draft);
    expect(JSON.parse(studioFetchMock.mock.calls[0][1].body)).toEqual({ ...body, actor: "local-owner" });
    expect(await listFlowRuns("tok", "a b")).toEqual([RUN_BASE]);
    expect(await listFlowRuns("tok", "a b", "f/1")).toEqual([]);
    expect(studioFetchMock.mock.calls.map(([path]) => path)).toEqual([
      "/api/flows/compose", "/api/flows/runs?team_id=a%20b", "/api/flows/f%2F1/runs?team_id=a%20b",
    ]);
  });

  it("flowApiSendsTokenAndActorOnEveryMutation", async () => {
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (path === "/api/flows?team_id=t1" && method === "GET") return okJson({ flows: [flowA] });
      if (path === "/api/flows" && method === "POST") return okJson({ flow: flowA });
      if (path === "/api/flows/f1" && method === "PATCH") return okJson({ flow: flowA });
      if (path === "/api/flows/f1?team_id=t1&actor=local-owner" && method === "DELETE") {
        return okJson({ ok: true });
      }
      if (path === "/api/flows/f1/runs" && method === "POST") return okJson({ run: runRunning });
      if (path === "/api/flows/runs/r1" && method === "GET") return okJson({ run: runWaiting });
      if (path === "/api/flows/runs/r1/decision" && method === "POST") return okJson({ run: runSucceeded });
      if (path === "/api/flows/runs/r1/cancel" && method === "POST") return okJson({ run: runCancelled });
      throw new Error(`unexpected request ${method} ${path}`);
    });

    const listed = await listFlows("tok", "t1");
    const created = await createFlow("tok", { team_id: "t1", name: "评审流程", definition: STARTER });
    const updated = await updateFlow("tok", "f1", { team_id: "t1", definition: DRAFT });
    await deleteFlow("tok", "t1", "f1");
    const started = await startFlowRun("tok", "t1", "f1");
    const fetched = await getFlowRun("tok", "r1");
    const decided = await decideFlowRun("tok", "r1", { approved: true, comment: "可以" });
    const cancelled = await cancelFlowRun("tok", "r1");

    expect(listed).toEqual([flowA]);
    expect(created).toEqual(flowA);
    expect(updated).toEqual(flowA);
    expect(started).toEqual(runRunning);
    expect(fetched).toEqual(runWaiting);
    expect(decided).toEqual(runSucceeded);
    expect(cancelled).toEqual(runCancelled);

    const calls = studioFetchMock.mock.calls as Call[];
    expect(calls.map((call) => [call[0], call[1]?.method ?? "GET"])).toEqual([
      ["/api/flows?team_id=t1", "GET"],
      ["/api/flows", "POST"],
      ["/api/flows/f1", "PATCH"],
      ["/api/flows/f1?team_id=t1&actor=local-owner", "DELETE"],
      ["/api/flows/f1/runs", "POST"],
      ["/api/flows/runs/r1", "GET"],
      ["/api/flows/runs/r1/decision", "POST"],
      ["/api/flows/runs/r1/cancel", "POST"],
    ]);
    expect(calls.filter((call) => call[1]?.body !== undefined).map((call) => JSON.parse(String(call[1]?.body)))).toEqual([
      { team_id: "t1", name: "评审流程", definition: STARTER, actor: "local-owner" },
      { team_id: "t1", definition: DRAFT, actor: "local-owner" },
      { team_id: "t1", actor: "local-owner" },
      { approved: true, comment: "可以", actor: "local-owner" },
      { actor: "local-owner" },
    ]);
    for (const call of calls) {
      expect(call[1]?.apiToken).toBe("tok");
      expect(call[1]?.headers?.["x-agx-desktop-token"]).toBe("tok");
    }
  });

  it("flowApiParsesEveryErrorDetailShape", async () => {
    const cases = [
      {
        response: errValidation("第一条", "第二条"),
        expected: [422, "invalid_flow_definition", "invalid_flow_definition", ["第一条", "第二条"]],
      },
      {
        response: errJson(404, "Not Found", { detail: "flow_not_found" }),
        expected: [404, "flow_not_found", null, []],
      },
      {
        response: errJson(422, "Unprocessable Entity", {
          detail: [{ msg: "name must be a string" }, "second"],
        }),
        expected: [422, "name must be a string；second", null, ["name must be a string", "second"]],
      },
      { response: notJson(500, "Server Error"), expected: [500, "Server Error", null, []] },
    ];

    const errors: unknown[] = [];
    for (const testCase of cases) {
      studioFetchMock.mockReset();
      studioFetchMock.mockResolvedValueOnce(testCase.response);
      try {
        await createFlow("tok", { team_id: "t1", name: "评审流程", definition: STARTER });
        throw new Error("expected createFlow to reject");
      } catch (err) {
        errors.push(err);
      }
    }

    expect(errors.map((err) => isFlowApiError(err))).toEqual(cases.map(() => true));
    expect(
      errors.map((err) => {
        if (!isFlowApiError(err)) return null;
        return [err.status, err.detail, err.code, err.errors];
      }),
    ).toEqual(cases.map((testCase) => testCase.expected));
  });

  it("flowApiPredicatesRecognizeDocumentedCodes", () => {
    const cases: Array<[number, string, (err: unknown) => boolean]> = [
      [403, "mentor_permission_denied", isFlowForbidden],
      [404, "team_not_found", isTeamNotFound],
      [404, "flow_not_found", isFlowNotFound],
      [404, "flow_run_not_found", isFlowRunNotFound],
      [404, "Not Found", isFlowRouteMissing],
      [409, "flow_run_not_waiting", isFlowRunNotWaiting],
      [409, "flow_run_not_active", isFlowRunNotActive],
      [409, "flow_run_limit_reached", isFlowRunLimitReached],
    ];
    const predicates = [
      isFlowForbidden,
      isTeamNotFound,
      isFlowNotFound,
      isFlowRunNotFound,
      isFlowRouteMissing,
      isFlowRunNotWaiting,
      isFlowRunNotActive,
      isFlowRunLimitReached,
    ];
    for (const [status, detail, expected] of cases) {
      const err = new FlowApiError(status, detail, null, []);
      for (const predicate of predicates) {
        expect(predicate(err)).toBe(predicate === expected);
      }
    }
    expect(isFlowApiError(new Error("x"))).toBe(false);
    expect(isFlowApiError(null)).toBe(false);
  });

  it("flowErrorTextMapsEveryDocumentedError", async () => {
    const cases: Array<[FlowApiError, string]> = [
      [new FlowApiError(403, "mentor_permission_denied", null, []), "teams.error.forbidden"],
      [new FlowApiError(404, "team_not_found", null, []), "teams.teamMissing"],
      [new FlowApiError(404, "flow_not_found", null, []), "teams.flows.error.flowMissing"],
      [new FlowApiError(404, "flow_run_not_found", null, []), "teams.flows.error.runMissing"],
      [new FlowApiError(409, "flow_run_not_waiting", null, []), "teams.flows.error.notWaiting"],
      [new FlowApiError(409, "flow_run_not_active", null, []), "teams.flows.error.notActive"],
      [new FlowApiError(409, "flow_run_limit_reached", null, []), "teams.flows.error.limitReached"],
      [new FlowApiError(500, "flow_storage_corrupt", null, []), "teams.flows.error.storage"],
      [new FlowApiError(400, "Bad Request", null, []), "Bad Request"],
    ];
    const t = (key: string) => key;
    for (const [err, expected] of cases) {
      expect(flowErrorText(err, t)).toBe(expected);
    }
    expect(flowErrorText(new Error("boom"), t)).toBe("boom");
    expect(flowErrorText("plain", t)).toBe("plain");
  });

  it("flowErrorTextJoinsErrorListAfterTheCode", () => {
    const t = (key: string) => key;
    const coded = new FlowApiError(422, "invalid_flow_payload", "invalid_flow_payload", [
      "approved 须为布尔值",
      "comment 须为字符串",
    ]);
    expect(flowErrorText(coded, t)).toBe("invalid_flow_payload；approved 须为布尔值；comment 须为字符串");

    // FastAPI 数组 detail 的 detail 已经是拼接后的错误，不再重复拼接。
    const listed = new FlowApiError(422, "name must be a string；second", null, ["name must be a string", "second"]);
    expect(flowErrorText(listed, t)).toBe("name must be a string；second");
  });
});
