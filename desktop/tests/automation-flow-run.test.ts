import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  FLOW_FAILURE_CODES,
  FLOW_TRIGGER_TIMEOUT_MS,
  applyFlowTriggerFailed,
  applyFlowTriggerStarted,
  classifyFlowTriggerFailure,
  flowTriggerErrorText,
  readAutomationFlowAction,
  triggerAutomationFlowRun,
} from "../electron/automation-flow-run";
import { applyRunOutcome, matchNeedsUserAction } from "../electron/automation-run-health";

// nat-08: pure flow-trigger helpers plus source assertions on main.ts wiring.
// main.ts cannot be imported in tests, so its branches are checked as text.

const mainSource = readFileSync(path.join(__dirname, "../electron/main.ts"), "utf8");

const BASE = "http://127.0.0.1:8000";
const NOW = "2026-12-18T01:00:01.000Z";
const FLOW_TASK = { id: "t1", action: { type: "run_flow", team_id: "t1", flow_id: "f1" } } as const;

type LegacyTask = {
  id: string;
  name: string;
  prompt: string;
  frequency: { type: "daily"; time: string; days: number[] };
  enabled: boolean;
  createdAt: string;
};

const LEGACY_TASK: LegacyTask = {
  id: "t1",
  name: "旧任务",
  prompt: "p",
  frequency: { type: "daily", time: "09:00", days: [1] },
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
};

function jsonResponse(status: number, body: unknown): () => Promise<Response> {
  return async () => new Response(JSON.stringify(body), { status });
}

async function trigger(respond: () => Promise<Response>, overrides: Record<string, unknown> = {}) {
  const fetchImpl = vi.fn<typeof fetch>(respond);
  const result = await triggerAutomationFlowRun(FLOW_TASK, {
    base: BASE,
    token: "",
    fetchImpl,
    nowIso: NOW,
    ...overrides,
  });
  return { fetchImpl, result };
}

describe("automation flow trigger (main process pure module)", () => {
  it("legacyTaskWithoutActionIsTreatedAsPromptTask", () => {
    expect(readAutomationFlowAction(undefined)).toBeUndefined();
    expect(readAutomationFlowAction(null)).toBeUndefined();
    expect(readAutomationFlowAction({ type: "run_flow" })).toBeUndefined();
    expect(readAutomationFlowAction({ type: "run_flow", team_id: "t1", flow_id: "" })).toBeUndefined();

    const recorded = applyRunOutcome(
      LEGACY_TASK,
      { ok: true },
      { trigger: "schedule", nowIso: "2026-01-02T09:00:00.000Z" },
    );
    expect(recorded).toMatchObject({ lastRunAt: "2026-01-02T09:00:00.000Z", lastRunStatus: "success" });
    expect("action" in recorded).toBe(false);
    expect("lastFlowRun" in recorded).toBe(false);
    expect("lastFlowFailure" in recorded).toBe(false);
  });

  it("readAutomationFlowActionReturnsWellFormedActionOnly", () => {
    expect(readAutomationFlowAction({ type: "run_flow", team_id: "t1", flow_id: "f1" })).toEqual({
      type: "run_flow",
      team_id: "t1",
      flow_id: "f1",
    });
    expect(
      readAutomationFlowAction({ type: "run_flow", team_id: "t1", flow_id: "f1", flow_name: "周报流程", extra: 1 }),
    ).toEqual({ type: "run_flow", team_id: "t1", flow_id: "f1", flow_name: "周报流程" });
    expect(readAutomationFlowAction({ type: "other", team_id: "t1", flow_id: "f1" })).toBeUndefined();
    expect(readAutomationFlowAction({ type: "run_flow", team_id: 1, flow_id: "f1" })).toBeUndefined();
    expect(readAutomationFlowAction("run_flow")).toBeUndefined();
  });

  it("triggerPostsFlowRunWithTeamActorAndScheduleSource", async () => {
    const { fetchImpl, result } = await trigger(
      jsonResponse(200, { run: { run_id: "r1", status: "running", created_at: "2026-12-18T01:00:00.000Z" } }),
      { token: "tok" },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${BASE}/api/flows/f1/runs`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json", "x-agx-desktop-token": "tok" });
    expect(init.body).toBe(JSON.stringify({ team_id: "t1", actor: "local-owner", trigger_type: "schedule" }));
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({
      ok: true,
      run: { run_id: "r1", status: "running", started_at: NOW },
    });
  });

  it("triggerEncodesFlowIdAndSkipsTokenHeaderWhenEmpty", async () => {
    const fetchImpl = vi.fn<typeof fetch>(jsonResponse(200, { run: { run_id: "r1" } }));
    const result = await triggerAutomationFlowRun(
      { id: "t1", action: { type: "run_flow", team_id: "t1", flow_id: "a/b c" } },
      { base: BASE, token: "", fetchImpl, nowIso: NOW },
    );
    expect(fetchImpl.mock.calls[0][0]).toBe(`${BASE}/api/flows/a%2Fb%20c/runs`);
    expect(fetchImpl.mock.calls[0][1]?.headers).toEqual({ "Content-Type": "application/json" });
    // status defaults to running when Studio omits it.
    expect(result).toEqual({ ok: true, run: { run_id: "r1", status: "running", started_at: NOW } });
  });

  it("flowBranchNeverCallsChatOrSessionEndpoints", async () => {
    const { fetchImpl } = await trigger(jsonResponse(200, { run: { run_id: "r1", status: "running" } }));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const url = String(fetchImpl.mock.calls[0][0]);
    expect(url).not.toContain("/api/chat");
    expect(url).not.toContain("/api/sessions");
    expect(url).not.toContain("/api/taskspace/workspaces");
  });

  it("applyFlowTriggerStartedRecordsRunRef", () => {
    const task = { id: "t1", lastFlowFailure: { code: "network_error" as const, detail: "d", at: "a" } };
    const result = applyFlowTriggerStarted(task, { run_id: "r1", status: "running", started_at: "s" });
    expect(result.lastFlowRun).toEqual({ run_id: "r1", status: "running", started_at: "s" });
    expect("lastFlowFailure" in result).toBe(false);
    expect(result).not.toBe(task);
    expect(task.lastFlowFailure).toEqual({ code: "network_error", detail: "d", at: "a" });
    expect("lastFlowRun" in task).toBe(false);
  });

  it("applyFlowTriggerFailedRecordsReason", () => {
    const task = { id: "t1", lastFlowRun: { run_id: "r0", status: "succeeded", started_at: "s0" } };
    const failure = { code: "flow_run_limit_reached" as const, detail: "HTTP 409", at: "a1" };
    const result = applyFlowTriggerFailed(task, failure);
    expect(result.lastFlowFailure).toEqual(failure);
    expect(result.lastFlowRun?.run_id).toBe("r0");
    expect(result).not.toBe(task);
    expect("lastFlowFailure" in task).toBe(false);
  });

  it.each([
    ["network_error", async () => {
      throw new TypeError("fetch failed");
    }],
    ["flow_api_unavailable", jsonResponse(404, { detail: "Not Found" })],
    ["team_not_found", jsonResponse(404, { detail: "team_not_found" })],
    ["flow_not_found", jsonResponse(404, { detail: "flow_not_found" })],
    ["flow_forbidden", jsonResponse(403, { detail: "mentor_permission_denied" })],
    ["flow_run_limit_reached", jsonResponse(409, { detail: "flow_run_limit_reached" })],
    [
      "flow_invalid_request",
      jsonResponse(422, { detail: { code: "invalid_flow_payload", errors: ["team_id is required"] } }),
    ],
    ["flow_storage_error", jsonResponse(500, { detail: "flow_storage_corrupt" })],
    ["flow_api_error", jsonResponse(503, {})],
    ["bad_response", jsonResponse(200, { run: {} })],
  ])("triggerFailuresAreClassifiedAndNeverThrown (%s)", async (expectedCode, respond) => {
    // A rejected promise would fail the test here: a failed trigger must never throw.
    const { result } = await trigger(respond);
    expect(result).toMatchObject({ ok: false });
    if (result.ok) throw new Error("expected the trigger to fail");
    expect(result.failure.code).toBe(expectedCode);
    expect(result.failure.detail).not.toBe("");
    expect(result.failure.at).toBe(NOW);
    expect(result.error).not.toBe("");
  });

  it("triggerTimesOutAsNetworkError", async () => {
    const started = Date.now();
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const result = await triggerAutomationFlowRun(FLOW_TASK, {
      base: BASE,
      token: "",
      fetchImpl,
      timeoutMs: 20,
      nowIso: NOW,
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result).toMatchObject({ ok: false, failure: { code: "network_error" } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("failingTriggerDoesNotAffectConcurrentTriggerOfAnotherTask", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/f_missing/runs")
        ? new Response(JSON.stringify({ detail: "flow_not_found" }), { status: 404 })
        : new Response(JSON.stringify({ run: { run_id: "r_ok", status: "running" } }), { status: 200 }));
    const opts = { base: BASE, token: "", fetchImpl, nowIso: NOW };
    const [resultA, resultB] = await Promise.all([
      triggerAutomationFlowRun({ id: "a", action: { type: "run_flow", team_id: "t1", flow_id: "f_missing" } }, opts),
      triggerAutomationFlowRun({ id: "b", action: { type: "run_flow", team_id: "t1", flow_id: "f_ok" } }, opts),
    ]);
    expect(resultA).toMatchObject({ ok: false, failure: { code: "flow_not_found" } });
    expect(resultB).toMatchObject({ ok: true, run: { run_id: "r_ok" } });
  });

  it("classifyFlowTriggerFailureFollowsTheContractOrder", () => {
    expect(FLOW_FAILURE_CODES).toEqual([
      "flow_api_unavailable",
      "team_not_found",
      "flow_not_found",
      "flow_forbidden",
      "flow_run_limit_reached",
      "flow_invalid_request",
      "flow_storage_error",
      "flow_api_error",
      "network_error",
      "bad_response",
    ]);
    expect(classifyFlowTriggerFailure(404, "Not Found")).toBe("flow_api_unavailable");
    expect(classifyFlowTriggerFailure(404, "team_not_found")).toBe("team_not_found");
    expect(classifyFlowTriggerFailure(404, "flow_not_found")).toBe("flow_not_found");
    expect(classifyFlowTriggerFailure(403, "mentor_permission_denied")).toBe("flow_forbidden");
    expect(classifyFlowTriggerFailure(409, "flow_run_limit_reached")).toBe("flow_run_limit_reached");
    expect(classifyFlowTriggerFailure(422, "invalid_flow_payload")).toBe("flow_invalid_request");
    expect(classifyFlowTriggerFailure(500, "flow_storage_corrupt")).toBe("flow_storage_error");
    expect(classifyFlowTriggerFailure(500, "other")).toBe("flow_api_error");
    expect(classifyFlowTriggerFailure(503, "")).toBe("flow_api_error");
  });

  it("flowTriggerErrorTextFollowsTheContract", async () => {
    const text = (failure: Parameters<typeof flowTriggerErrorText>[0]) => flowTriggerErrorText(failure);
    expect(text({ code: "network_error", detail: "fetch failed", at: "a" })).toBe(
      "流程触发失败：network_error（fetch failed）",
    );
    expect(text({ code: "bad_response", detail: "", at: "a" })).toBe(
      "流程触发失败：bad_response（响应里没有 run_id）",
    );
    expect(text({ code: "flow_run_limit_reached", detail: "HTTP 409 flow_run_limit_reached", at: "a" })).toBe(
      "流程触发失败：flow_run_limit_reached（HTTP 409 flow_run_limit_reached）",
    );

    const limited = await trigger(jsonResponse(409, { detail: "flow_run_limit_reached" }));
    expect(!limited.result.ok && limited.result.error).toBe(
      "流程触发失败：flow_run_limit_reached（HTTP 409 flow_run_limit_reached）",
    );
    // detail: object with code -> code; array -> msg joined by "；"; none -> status text.
    const coded = await trigger(jsonResponse(422, { detail: { code: "invalid_flow_payload", errors: ["x"] } }));
    expect(!coded.result.ok && coded.result.failure.detail).toBe("HTTP 422 invalid_flow_payload");
    const listed = await trigger(jsonResponse(422, { detail: [{ msg: "a" }, { msg: "b" }, { other: 1 }] }));
    expect(!listed.result.ok && listed.result.failure.detail).toBe("HTTP 422 a；b");
    const bare = await trigger(jsonResponse(503, {}));
    expect(!bare.result.ok && bare.result.failure.detail).toBe("HTTP 503");

    const forbidden = await trigger(jsonResponse(403, { detail: "mentor_permission_denied" }));
    expect(!forbidden.result.ok && matchNeedsUserAction(forbidden.result.error)).toBe("没有权限");
  });

  it("triggerClearsItsTimeoutTimer", async () => {
    vi.useFakeTimers();
    try {
      await trigger(jsonResponse(200, { run: { run_id: "r1" } }));
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("mainProcessGuardsFlowBranchInsideRunAutomationTaskHttp", () => {
    const fnStart = mainSource.indexOf("async function runAutomationTaskHttp(");
    expect(fnStart).toBeGreaterThan(-1);
    const body = mainSource.slice(fnStart, mainSource.indexOf("\nclass AutomationScheduler {", fnStart));

    const baseLine = "  const base = `http://127.0.0.1:${port}`;";
    const baseIndex = body.indexOf(baseLine);
    expect(baseIndex).toBeGreaterThan(-1);
    const afterBase = body.slice(baseIndex + baseLine.length);
    const nextThreeLines = afterBase.split("\n").slice(0, 3).join("\n");
    expect(nextThreeLines).toContain("readAutomationFlowAction(task.action)");
    const guard = "if (flowAction) return runAutomationFlowTaskHttp(task, base, token, flowAction);";
    expect(nextThreeLines.indexOf(guard)).toBeGreaterThan(nextThreeLines.indexOf("readAutomationFlowAction(task.action)"));

    expect(mainSource.split("triggerAutomationFlowRun(").length - 1).toBe(1);
    const flowFnStart = mainSource.indexOf("async function runAutomationFlowTaskHttp(");
    expect(flowFnStart).toBeGreaterThan(-1);
    const flowBody = mainSource.slice(flowFnStart, mainSource.indexOf("\n}\n", flowFnStart));
    expect(flowBody).toContain("triggerAutomationFlowRun(");
    // executeTask re-reads the task from disk, so the flow fields must be persisted here.
    expect(flowBody).toContain("persistAutomationFlowFields(task);");
    // A stale in-memory failure must not be written back after a successful trigger.
    expect(flowBody).toContain("if (outcome.ok) delete task.lastFlowFailure;");
  });

  it("runNowHandlerSharesRunAutomationTaskHttp", () => {
    const call = "const result = await runAutomationTaskHttp(task, {";
    const nowIndex = mainSource.indexOf('ipcMain.handle("run-automation-task-now"');
    expect(nowIndex).toBeGreaterThan(-1);
    const nowBlock = mainSource.slice(nowIndex, mainSource.indexOf('ipcMain.handle("', nowIndex + 1));
    expect(nowBlock).toContain(call);

    const execIndex = mainSource.indexOf(
      "private async executeTask(task: AutomationTaskData): Promise<void> {",
    );
    expect(execIndex).toBeGreaterThan(-1);
    const execLines = mainSource.slice(execIndex).split("\n").slice(0, 11);
    expect(execLines.join("\n")).toContain(call);
  });

  it("saveHandlerNormalizesActionBeforePersisting", () => {
    const saveIndex = mainSource.indexOf('ipcMain.handle("save-automation-task"');
    expect(saveIndex).toBeGreaterThan(-1);
    const saveBlock = mainSource.slice(saveIndex, mainSource.indexOf('ipcMain.handle("', saveIndex + 1));
    const nameIndex = saveBlock.indexOf("    task.name = name;");
    expect(nameIndex).toBeGreaterThan(-1);
    const nextLines = saveBlock.slice(nameIndex).split("\n").slice(1, 4);
    expect(nextLines).toEqual([
      "    const flowAction = readAutomationFlowAction(task.action);",
      "    if (flowAction) task.action = flowAction;",
      "    else delete task.action;",
    ]);
  });
});
