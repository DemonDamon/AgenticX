// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { TaskList } from "../src/components/automation/TaskList";
import type { AutomationTask } from "../src/components/automation/types";
import { i18n } from "../src/i18n/i18n";

// nat-08: flow tasks read their live run status through Studio; only studioFetch is stubbed.
const { studioFetchMock } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
}));

vi.mock("../src/utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

// ED-089 layer D: real TaskList mount over synthetic task rows. Real zh
// translations; only the row chevron (expand/collapse, component-owned
// state) is ever clicked — never run/edit/delete/toggle/log/session-open.

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FIXED_NOW = new Date("2026-06-15T12:00:00+08:00").getTime();
const isoAgo = (ms: number) => new Date(FIXED_NOW - ms).toISOString();

const PAUSED_REASON = "synth paused reason text";
const ERROR_TEXT = "synth failure detail text";
const INTERRUPTED_TEXT = "synth interrupted detail text";
const STALE_ERROR = "synth stale error should stay hidden";

function task(overrides: Partial<AutomationTask>): AutomationTask {
  return {
    id: "task_synth",
    name: "Synth Task",
    prompt: "synth prompt",
    frequency: { type: "daily", time: "09:00", days: [1, 2, 3, 4, 5] },
    enabled: true,
    createdAt: isoAgo(7 * 86_400_000),
    ...overrides,
  } as AutomationTask;
}

const ROWS: AutomationTask[] = [
  task({
    id: "task_ok",
    name: "Synth Alpha Task",
    prompt: "synth alpha prompt",
    lastRunAt: isoAgo(5 * 60_000),
    lastRunStatus: "success",
    lastRunError: STALE_ERROR,
  }),
  task({
    id: "task_err",
    name: "Synth Beta Task",
    prompt: "synth beta prompt",
    lastRunAt: isoAgo(2 * 3_600_000),
    lastRunStatus: "error",
    lastRunError: ERROR_TEXT,
    autoPausedReason: PAUSED_REASON,
    consecutiveFailures: 3,
  }),
  task({
    id: "task_int",
    name: "Synth Gamma Task",
    prompt: "synth gamma prompt",
    sessionId: "sess_synth_1",
    lastRunAt: isoAgo(26 * 3_600_000),
    lastRunStatus: "interrupted",
    lastRunError: INTERRUPTED_TEXT,
  }),
];

const RUN = {
  run_id: "r1",
  team_id: "t1",
  flow_id: "f1",
  status: "waiting_human",
  current_node_id: "n2",
  node_runs: {
    n1: { status: "succeeded", attempts: 1, output_summary: "草稿" },
    n2: { status: "running", attempts: 1, output_summary: "" },
  },
  artifact_refs: [],
  error: null,
  created_at: "2026-12-18T01:00:00.000Z",
  updated_at: "2026-12-18T01:05:00.000Z",
};

const FLOW_OK = task({
  id: "task_flow",
  name: "Synth Flow Task",
  prompt: "",
  action: { type: "run_flow", team_id: "t1", flow_id: "f1", flow_name: "周报流程" },
  lastRunAt: isoAgo(5 * 60_000),
  lastRunStatus: "success",
  lastFlowRun: { run_id: "r1", status: "running", started_at: isoAgo(5 * 60_000) },
});
const FLOW_ERR = task({
  id: "task_flow_err",
  name: "Synth Flow Error",
  prompt: "",
  action: { type: "run_flow", team_id: "t1", flow_id: "f1" },
  lastRunAt: isoAgo(60_000),
  lastRunStatus: "error",
  lastRunError: "流程触发失败：flow_run_limit_reached（HTTP 409 flow_run_limit_reached）",
  lastFlowFailure: { code: "flow_run_limit_reached", detail: "HTTP 409", at: isoAgo(60_000) },
});
const FLOW_IDLE = task({
  id: "task_flow_idle",
  name: "Synth Flow Idle",
  prompt: "",
  action: { type: "run_flow", team_id: "t1", flow_id: "f1" },
  lastRunAt: isoAgo(60_000),
  lastRunStatus: "success",
});

function okJson(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

function errJson(status: number, statusText: string, body: unknown): Response {
  return {
    ok: false,
    status,
    statusText,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

const callbacks = {
  onToggle: vi.fn(),
  onEdit: vi.fn(),
  onDelete: vi.fn(),
  onRunNow: vi.fn(),
  onOpenRunSession: vi.fn(),
};

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let nowSpy: ReturnType<typeof vi.spyOn> | undefined;

function mountList(tasks: AutomationTask[]): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      createElement(
        I18nextProvider,
        { i18n },
        createElement(TaskList, { tasks, ...callbacks }),
      ),
    );
  });
  return container;
}

function rowFor(name: string): HTMLElement {
  const candidates = Array.from(container!.querySelectorAll("div")).filter((el) =>
    el.textContent?.includes(name),
  );
  candidates.sort(
    (a, b) => (a.textContent?.length ?? Infinity) - (b.textContent?.length ?? Infinity),
  );
  const info = candidates[0];
  if (!info) throw new Error(`task row not found for ${name}`);
  // Name sits in the info block inside the header line; the row root
  // (which also contains the expanded detail sibling) is three levels up.
  return info.parentElement?.parentElement?.parentElement ?? info;
}

function toggleExpand(row: HTMLElement): void {
  const chevron = row.querySelectorAll("button")[0];
  if (!chevron) throw new Error("expand toggle not found");
  act(() => {
    chevron.click();
  });
}

/** Same click, wrapped so the live run-status request triggered by expanding a flow row settles. */
async function toggleExpandAndSettle(row: HTMLElement): Promise<void> {
  const chevron = row.querySelectorAll("button")[0];
  if (!chevron) throw new Error("expand toggle not found");
  await act(async () => {
    chevron.click();
  });
}

function clickByText(row: HTMLElement, text: string): void {
  const button = Array.from(row.querySelectorAll("button")).find((el) => el.textContent === text);
  if (!button) throw new Error(`button not found: ${text}`);
  act(() => {
    button.click();
  });
}

/** Flow rows resolve the Studio auth token through the bridge; prompt rows never touch it. */
function stubBridgeToken(): void {
  vi.stubGlobal("agenticxDesktop", { getApiAuthToken: async () => "" });
}

function expectNoCallbacks(): void {
  expect(callbacks.onToggle).not.toHaveBeenCalled();
  expect(callbacks.onEdit).not.toHaveBeenCalled();
  expect(callbacks.onDelete).not.toHaveBeenCalled();
  expect(callbacks.onRunNow).not.toHaveBeenCalled();
  expect(callbacks.onOpenRunSession).not.toHaveBeenCalled();
}

beforeAll(async () => {
  await i18n.changeLanguage("zh");
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  nowSpy = vi.spyOn(Date, "now").mockReturnValue(FIXED_NOW);
  studioFetchMock.mockReset();
  for (const fn of Object.values(callbacks)) fn.mockClear();
});

afterEach(async () => {
  if (root) {
    const current = root;
    await act(async () => {
      current.unmount();
    });
    root = undefined;
  }
  container?.remove();
  container = undefined;
  nowSpy?.mockRestore();
  nowSpy = undefined;
  vi.unstubAllGlobals();
});

describe("TaskList run-state display (offline mount)", () => {
  it("shows the paused reason collapsed and keeps run errors hidden until expanded", () => {
    mountList(ROWS);

    const beta = rowFor("Synth Beta Task");
    expect(beta.textContent).toContain(PAUSED_REASON);
    const pausedEl = Array.from(beta.querySelectorAll("div")).find(
      (el) => el.getAttribute("title") === PAUSED_REASON,
    );
    expect(pausedEl?.textContent).toContain(PAUSED_REASON);
    expect(container!.textContent).not.toContain(ERROR_TEXT);
    expect(container!.textContent).not.toContain(INTERRUPTED_TEXT);
    expect(container!.textContent).not.toContain("上次执行");
    expectNoCallbacks();
    expect((window as unknown as { agenticxDesktop?: unknown }).agenticxDesktop).toBeUndefined();
  });

  it("expands one row at a time with its own relative time, status copy and error detail", () => {
    mountList(ROWS);
    const alpha = rowFor("Synth Alpha Task");
    const beta = rowFor("Synth Beta Task");
    const gamma = rowFor("Synth Gamma Task");

    toggleExpand(alpha);
    expect(alpha.textContent).toContain("上次执行");
    expect(alpha.textContent).toContain("5 分钟前");
    expect(alpha.textContent).toContain("成功");
    expect(alpha.textContent).not.toContain(STALE_ERROR);
    expect(alpha.textContent).not.toContain(ERROR_TEXT);
    expect(beta.textContent).not.toContain("上次执行");

    toggleExpand(beta);
    expect(alpha.textContent).not.toContain("上次执行");
    expect(beta.textContent).toContain("2 小时前");
    expect(beta.textContent).toContain("失败");
    expect(beta.textContent).toContain(ERROR_TEXT);
    const betaErrorEl = Array.from(beta.querySelectorAll("div")).find(
      (el) => el.getAttribute("title") === ERROR_TEXT,
    );
    expect(betaErrorEl?.textContent).toContain(ERROR_TEXT);
    expect(beta.textContent).not.toContain(INTERRUPTED_TEXT);

    toggleExpand(gamma);
    expect(beta.textContent).not.toContain("上次执行");
    expect(gamma.textContent).toContain("1 天前");
    expect(gamma.textContent).toContain("已中断");
    expect(gamma.textContent).toContain(INTERRUPTED_TEXT);
    const gammaErrorEl = Array.from(gamma.querySelectorAll("div")).find(
      (el) => el.getAttribute("title") === INTERRUPTED_TEXT,
    );
    expect(gammaErrorEl?.textContent).toContain(INTERRUPTED_TEXT);
    expect(gamma.textContent).toContain("查看那次会话");

    expectNoCallbacks();
  });
});

describe("TaskList flow tasks (nat-08)", () => {
  it("promptTaskRowsRenderWithoutFlowSection", () => {
    mountList(ROWS);

    for (const row of [rowFor("Synth Alpha Task"), rowFor("Synth Beta Task"), rowFor("Synth Gamma Task")]) {
      toggleExpand(row);
      expect(row.textContent).not.toContain("流程：");
      expect(row.textContent).not.toContain("最近一次运行");
      expect(row.textContent).not.toContain("最近一次触发失败");
      expect(row.textContent).not.toContain("查看运行详情");
      expect(row.textContent).toContain("提示词：");
    }
    expect(studioFetchMock).toHaveBeenCalledTimes(0);
    expectNoCallbacks();
  });

  it("flowTaskShowsTriggerFailureReason", () => {
    stubBridgeToken();
    mountList([FLOW_ERR]);
    const row = rowFor("Synth Flow Error");
    toggleExpand(row);

    expect(row.textContent).toContain("最近一次触发失败：");
    expect(row.textContent).toContain("同时运行的流程已到上限（8 个），本次没有启动。");
    expect(row.textContent).toContain("尚未启动过运行");
    expect(studioFetchMock).toHaveBeenCalledTimes(0);
    expectNoCallbacks();
  });

  it("flowTaskShowsLiveRunStatusAndOpensRunDetail", async () => {
    stubBridgeToken();
    studioFetchMock.mockResolvedValue(okJson({ run: { ...RUN, updated_at: isoAgo(5 * 60_000) } }));
    mountList([FLOW_OK]);
    expect(studioFetchMock).toHaveBeenCalledTimes(0);

    const row = rowFor("Synth Flow Task");
    await toggleExpandAndSettle(row);

    expect(studioFetchMock).toHaveBeenCalledTimes(1);
    expect(studioFetchMock.mock.calls[0][0]).toBe("/api/flows/runs/r1");
    expect(row.textContent).toContain("流程：周报流程");
    expect(row.textContent).toContain("最近一次运行：");
    expect(row.textContent).toContain("等待人工确认");
    expect(row.textContent).toContain("5 分钟前");
    expect(row.textContent).toContain("运行 ID：r1");
    expect(row.textContent).not.toContain("提示词：");
    expect(row.textContent).toContain("查看运行详情");

    clickByText(row, "查看运行详情");
    expect(row.textContent).toContain("n1");
    expect(row.textContent).toContain("成功");
    expect(row.textContent).toContain("草稿");
    expect(row.textContent).toContain("n2");
    expect(row.textContent).toContain("运行中");
    expect(row.textContent).toContain("收起运行详情");

    expectNoCallbacks();
  });

  it("flowTaskWithoutRunShowsNotStarted", () => {
    stubBridgeToken();
    mountList([FLOW_IDLE]);
    const row = rowFor("Synth Flow Idle");
    toggleExpand(row);

    expect(row.textContent).toContain("尚未启动过运行");
    expect(studioFetchMock).toHaveBeenCalledTimes(0);
    expectNoCallbacks();
  });

  it("runStatusLoadFailureIsReported", async () => {
    stubBridgeToken();
    studioFetchMock.mockResolvedValue(errJson(404, "Not Found", { detail: "flow_run_not_found" }));
    mountList([FLOW_OK]);
    const row = rowFor("Synth Flow Task");
    await toggleExpandAndSettle(row);

    expect(studioFetchMock).toHaveBeenCalledTimes(1);
    expect(row.textContent).toContain("读取运行状态失败：flow_run_not_found");
    expect(row.textContent).toContain("运行中");
    expect(row.textContent).toContain("5 分钟前");
    expectNoCallbacks();
  });
});
