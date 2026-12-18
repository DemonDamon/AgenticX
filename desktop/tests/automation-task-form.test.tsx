// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { TaskFormPanel } from "../src/components/automation/TaskFormPanel";
import type { AutomationTask } from "../src/components/automation/types";
import { i18n } from "../src/i18n/i18n";

// nat-08: real TaskFormPanel mount over the real zh translations. Studio calls
// go through a stubbed studioFetch; the bridge only exposes what the form reads.

const { studioFetchMock } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
}));

vi.mock("../src/utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEAMS = [{ id: "t1", name: "一组" }];
const FLOWS = [{ flow_id: "f1", team_id: "t1", name: "周报流程", description: "" }];

const LEGACY_TASK: AutomationTask = {
  id: "t1",
  name: "旧任务",
  prompt: "p",
  frequency: { type: "daily", time: "09:00", days: [1] },
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const FLOW_TASK: AutomationTask = {
  ...LEGACY_TASK,
  id: "task_flow",
  name: "周报任务",
  workspace: "/tmp/ws",
  provider: "openai",
  model: "gpt",
  action: { type: "run_flow", team_id: "t1", flow_id: "f1", flow_name: "周报流程" },
  lastFlowRun: { run_id: "r1", status: "running", started_at: "2026-12-18T01:00:01.000Z" },
  lastFlowFailure: { code: "network_error", detail: "fetch failed", at: "2026-12-17T01:00:01.000Z" },
};

const onSave = vi.fn();
const onCancel = vi.fn();

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function okJson(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

async function mountForm(initial: AutomationTask | null | undefined): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      createElement(
        I18nextProvider,
        { i18n },
        createElement(TaskFormPanel, { initial, onSave, onCancel }),
      ),
    );
  });
  return container;
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container!.querySelectorAll("button")).find((el) => el.textContent === text);
  if (!button) throw new Error(`button not found: ${text}`);
  return button;
}

/** Click wrapped in an async act so state updates caused by the handler's awaited promises settle silently. */
async function click(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (!setter) throw new Error("value setter not found");
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

const nameInput = () => container!.querySelector('input[type="text"]') as HTMLInputElement;
const promptBox = () => container!.querySelector("textarea") as HTMLTextAreaElement | null;
const modeButton = (label: "发送提示词" | "运行团队流程") => buttonByText(label);
const saveButton = () => buttonByText("保存");
const selects = () => Array.from(container!.querySelectorAll("select")) as HTMLSelectElement[];

function pickOption(select: HTMLSelectElement, label: string): void {
  const option = Array.from(select.options).find((el) => el.textContent === label);
  if (!option) throw new Error(`option not found: ${label}`);
  setControlValue(select, option.value);
}

/** Flush the async Studio list requests triggered by entering flow mode / picking a team. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeAll(async () => {
  await i18n.changeLanguage("zh");
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("agenticxDesktop", {
    getApiBase: async () => "",
    getApiAuthToken: async () => "",
    chooseDirectory: vi.fn(),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ workspaces: [] }), { status: 200 })),
  );
  studioFetchMock.mockReset();
  studioFetchMock.mockImplementation(async (path: string) => {
    if (path === "/api/teams") return okJson({ teams: TEAMS });
    if (path === "/api/flows?team_id=t1") return okJson({ flows: FLOWS });
    throw new Error(`unexpected request ${path}`);
  });
  onSave.mockReset().mockResolvedValue({ ok: true });
  onCancel.mockReset();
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
  vi.unstubAllGlobals();
});

async function switchToFlowModeAndPick(): Promise<void> {
  await click(modeButton("运行团队流程"));
  await settle();
  const [teamSelect, flowSelect] = selects();
  setControlValue(teamSelect, "t1");
  await settle();
  setControlValue(flowSelect, "f1");
}

describe("TaskFormPanel execution content (offline mount)", () => {
  it("defaultFormSavesPromptTaskWithoutActionKey", async () => {
    await mountForm(null);

    expect(modeButton("发送提示词").getAttribute("aria-pressed")).toBe("true");
    expect(modeButton("运行团队流程").getAttribute("aria-pressed")).toBe("false");
    expect(studioFetchMock).not.toHaveBeenCalled();

    setControlValue(nameInput(), "日报");
    setControlValue(promptBox()!, "总结今天");
    await click(saveButton());

    expect(onSave).toHaveBeenCalledTimes(1);
    const task = onSave.mock.calls[0][0] as AutomationTask;
    expect("action" in task).toBe(false);
    expect("lastFlowRun" in task).toBe(false);
    expect("lastFlowFailure" in task).toBe(false);
    expect(task.prompt).toBe("总结今天");
    expect(task.name).toBe("日报");
  });

  it("flowModeSavesRunFlowAction", async () => {
    await mountForm(null);
    await click(modeButton("运行团队流程"));
    await settle();

    expect(modeButton("运行团队流程").getAttribute("aria-pressed")).toBe("true");
    expect(promptBox()).toBeNull();
    expect(saveButton().disabled).toBe(true);

    const [teamSelect, flowSelect] = selects();
    pickOption(teamSelect, "一组");
    await settle();
    pickOption(flowSelect, "周报流程");
    expect(flowSelect.value).toBe("f1");
    expect(flowSelect.options[flowSelect.selectedIndex].textContent).toBe("周报流程");
    setControlValue(nameInput(), "周报任务");
    expect(saveButton().disabled).toBe(false);
    await click(saveButton());

    expect(onSave).toHaveBeenCalledTimes(1);
    const task = onSave.mock.calls[0][0] as AutomationTask;
    expect(task.action).toEqual({ type: "run_flow", team_id: "t1", flow_id: "f1", flow_name: "周报流程" });
    expect(task.prompt).toBe("");
    expect(studioFetchMock.mock.calls.map((call) => call[0])).toEqual([
      "/api/teams",
      "/api/flows?team_id=t1",
    ]);
  });

  it("editingLegacyTaskOpensInPromptMode", async () => {
    await mountForm(LEGACY_TASK);

    expect(modeButton("发送提示词").getAttribute("aria-pressed")).toBe("true");
    expect(promptBox()?.value).toBe("p");
    expect(studioFetchMock).not.toHaveBeenCalled();
  });

  it("flowModeDropsTheStaleSessionOfAPromptTask", async () => {
    await mountForm({ ...LEGACY_TASK, id: "a1", sessionId: "old-session" });
    await click(modeButton("运行团队流程"));
    await settle();

    const [teamSelect, flowSelect] = selects();
    pickOption(teamSelect, "一组");
    await settle();
    pickOption(flowSelect, "周报流程");
    await click(saveButton());

    const task = onSave.mock.calls[0][0] as AutomationTask;
    expect(task.action?.type).toBe("run_flow");
    expect(task.sessionId).toBeUndefined();
  });

  it("editingFlowTaskKeepsActionAndRunFieldsOnSave", async () => {
    await mountForm(FLOW_TASK);
    await settle();

    expect(modeButton("运行团队流程").getAttribute("aria-pressed")).toBe("true");
    expect(promptBox()).toBeNull();
    const [teamSelect, flowSelect] = selects();
    expect(teamSelect.value).toBe("t1");
    expect(flowSelect.value).toBe("f1");
    setControlValue(nameInput(), "周报任务（改）");
    await click(saveButton());

    expect(onSave).toHaveBeenCalledTimes(1);
    const task = onSave.mock.calls[0][0] as AutomationTask;
    expect(task.name).toBe("周报任务（改）");
    expect(task.action).toEqual({ type: "run_flow", team_id: "t1", flow_id: "f1", flow_name: "周报流程" });
    expect(task.lastFlowRun).toEqual(FLOW_TASK.lastFlowRun);
    expect(task.lastFlowFailure).toEqual(FLOW_TASK.lastFlowFailure);
    // Flow mode never rewrites prompt / provider / model / workspace.
    expect(task.prompt).toBe("p");
    expect(task.provider).toBe("openai");
    expect(task.model).toBe("gpt");
    expect(task.workspace).toBe("/tmp/ws");
  });

  it("switchingAFlowTaskBackToPromptDropsFlowFields", async () => {
    await mountForm(FLOW_TASK);
    await settle();
    await click(modeButton("发送提示词"));

    expect(promptBox()?.value).toBe("p");
    await click(saveButton());

    const task = onSave.mock.calls[0][0] as AutomationTask;
    expect("action" in task).toBe(false);
    expect("lastFlowRun" in task).toBe(false);
    expect("lastFlowFailure" in task).toBe(false);
  });

  it("flowModeWithoutTeamsExplainsThatATeamIsRequired", async () => {
    studioFetchMock.mockImplementation(async (path: string) => {
      if (path === "/api/teams") return okJson({ teams: [] });
      throw new Error(`unexpected request ${path}`);
    });
    await mountForm(null);
    await click(modeButton("运行团队流程"));
    await settle();
    expect(container!.textContent).toContain("还没有团队，请先在团队空间创建团队和流程。");
    expect(saveButton().disabled).toBe(true);
  });

  it("flowModeWithoutFlowsExplainsThatTheTeamHasNoFlow", async () => {
    studioFetchMock.mockImplementation(async (path: string) => {
      if (path === "/api/teams") return okJson({ teams: TEAMS });
      if (path === "/api/flows?team_id=t1") return okJson({ flows: [] });
      throw new Error(`unexpected request ${path}`);
    });
    await mountForm(null);
    await click(modeButton("运行团队流程"));
    await settle();
    const [teamSelect] = selects();
    pickOption(teamSelect, "一组");
    await settle();
    expect(container!.textContent).toContain("该团队下还没有流程。");
    expect(saveButton().disabled).toBe(true);
  });

  it("flowListLoadFailureIsShown", async () => {
    studioFetchMock.mockImplementation(async (path: string) => {
      if (path === "/api/teams") {
        return { ok: false, status: 404, statusText: "Not Found", json: async () => ({ detail: "Not Found" }) } as Response;
      }
      throw new Error(`unexpected request ${path}`);
    });
    await mountForm(null);
    await click(modeButton("运行团队流程"));
    await settle();
    expect(container!.textContent).toContain("读取团队或流程失败：Not Found");
  });
});
