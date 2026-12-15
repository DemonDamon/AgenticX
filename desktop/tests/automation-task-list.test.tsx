// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { TaskList } from "../src/components/automation/TaskList";
import type { AutomationTask } from "../src/components/automation/types";
import { i18n } from "../src/i18n/i18n";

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
