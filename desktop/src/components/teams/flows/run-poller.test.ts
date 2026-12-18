import { describe, expect, it, vi } from "vitest";
import { FlowApiError } from "./api";
import {
  FLOW_RUN_POLL_INTERVAL_MS,
  createRunPoller,
  isFlowRunTerminal,
  type RunPollerOptions,
} from "./run-poller";
import type { FlowDefinition, FlowNodeRun, FlowRun } from "./flow-types";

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

/** A promise the test settles by hand, to control when a request answers. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function manualClock() {
  let handler: (() => void) | null = null;
  return {
    setInterval: (fn: () => void) => {
      handler = fn;
      return 1;
    },
    clearInterval: () => {
      handler = null;
    },
    fire: () => {
      handler?.();
    },
    hasTimer: () => handler !== null,
  };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

function pollerOptions(overrides: Partial<RunPollerOptions>): RunPollerOptions {
  return { fetchRun: vi.fn(), onRun: vi.fn(), onError: vi.fn(), ...overrides };
}

describe("flow run poller", () => {
  it("pollsEveryIntervalAndStopsOnTerminalStatus", async () => {
    const clock = manualClock();
    const fetchRun = vi.fn().mockResolvedValueOnce(runRunning).mockResolvedValueOnce(runSucceeded);
    const onRun = vi.fn();
    const poller = createRunPoller(
      pollerOptions({
        fetchRun,
        onRun,
        intervalMs: 1500,
        setInterval: clock.setInterval,
        clearInterval: clock.clearInterval,
      }),
    );

    poller.start(runRunning);
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(fetchRun).not.toHaveBeenCalled();
    expect(poller.isActive()).toBe(true);
    expect(FLOW_RUN_POLL_INTERVAL_MS).toBe(1500);

    clock.fire();
    await flush();
    expect(fetchRun).toHaveBeenCalledTimes(1);
    expect(fetchRun.mock.calls[0]).toEqual(["r1"]);
    expect(onRun).toHaveBeenCalledTimes(2);

    clock.fire();
    await flush();
    expect(onRun).toHaveBeenLastCalledWith(runSucceeded);
    expect(onRun).toHaveBeenCalledTimes(3);
    expect(poller.isActive()).toBe(false);
    expect(clock.hasTimer()).toBe(false);

    clock.fire();
    await flush();
    expect(fetchRun).toHaveBeenCalledTimes(2);
  });

  it("dropsInFlightResponseAfterStop", async () => {
    const clock = manualClock();
    const pending = deferred<FlowRun>();
    const fetchRun = vi.fn().mockReturnValue(pending.promise);
    const onRun = vi.fn();
    const poller = createRunPoller(
      pollerOptions({
        fetchRun,
        onRun,
        setInterval: clock.setInterval,
        clearInterval: clock.clearInterval,
      }),
    );

    poller.start(runRunning);
    clock.fire();
    poller.stop();
    pending.resolve(runSucceeded);
    await flush();

    expect(onRun).toHaveBeenCalledTimes(1);
    expect(poller.isActive()).toBe(false);
    expect(clock.hasTimer()).toBe(false);
  });

  it("skipsOverlappingTicksAndHandlesErrors", async () => {
    const clock = manualClock();
    const onRun = vi.fn();
    const onError = vi.fn();
    let pending = deferred<FlowRun>();
    const fetchRun = vi.fn().mockImplementation(() => pending.promise);
    const poller = createRunPoller(
      pollerOptions({
        fetchRun,
        onRun,
        onError,
        setInterval: clock.setInterval,
        clearInterval: clock.clearInterval,
      }),
    );

    poller.start(runRunning);
    clock.fire();
    clock.fire();
    expect(fetchRun).toHaveBeenCalledTimes(1);

    pending.reject(new Error("network"));
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(poller.isActive()).toBe(true);

    pending = deferred<FlowRun>();
    clock.fire();
    pending.resolve(runRunning);
    await flush();
    expect(onRun).toHaveBeenCalledTimes(2);

    pending = deferred<FlowRun>();
    clock.fire();
    pending.reject(new FlowApiError(404, "flow_run_not_found", null, []));
    await flush();
    expect(onError).toHaveBeenCalledTimes(2);
    expect(poller.isActive()).toBe(false);

    poller.start(runSucceeded);
    expect(isFlowRunTerminal(runSucceeded)).toBe(true);
    expect(poller.isActive()).toBe(false);
    expect(clock.hasTimer()).toBe(false);
  });
});
