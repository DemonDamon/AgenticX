// @vitest-environment jsdom
import React, { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LocaleProvider } from "@agenticx/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ED-116: real agents page mount (pattern mirrors the metering
// feature-usage panel test). adminFetch is fully mocked per URL;
// no network, no database. Only adminFetch and next-intl are mocked.
const mockAdminFetch = vi.fn();

vi.mock("../../../../lib/admin-client-auth", () => ({
  adminFetch: (...args: unknown[]) => mockAdminFetch(...args),
}));

const stableT = (key: string) => key;
vi.mock("next-intl", () => ({
  useTranslations: () => stableT,
}));

import AgentsPage from "../page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const SYNTHETIC_ROWS = [
  {
    dims: { agent: "agent-a", agent_name: "Alpha" },
    input_tokens: 10,
    output_tokens: 5,
    total_tokens: 15,
    cache_read_input_tokens: 2,
    requests: 3,
    sessions: 2,
  },
];

const CSV_TEXT =
  '"agent","agent_name","input_tokens","output_tokens","total_tokens","cache_read_input_tokens","requests","sessions"\n"agent-a","Alpha","10","5","15","2","3","2"';

interface UsageCall {
  url: string;
  body: Record<string, unknown>;
}

let usageCalls: UsageCall[] = [];
let createdBlobs: Blob[] = [];
let anchorDownloads: string[] = [];

const origGlobals = {
  resizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver,
  scrollIntoView: Element.prototype.scrollIntoView,
  hasPointerCapture: HTMLElement.prototype.hasPointerCapture,
  releasePointerCapture: HTMLElement.prototype.releasePointerCapture,
  setPointerCapture: HTMLElement.prototype.setPointerCapture,
  createObjectURL: (globalThis as { URL?: typeof URL }).URL?.createObjectURL,
  revokeObjectURL: (globalThis as { URL?: typeof URL }).URL?.revokeObjectURL,
  anchorClick: HTMLAnchorElement.prototype.click,
};

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

async function mountPage(): Promise<{ container: HTMLDivElement; root: Root }> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  activeRoot = root;
  activeContainer = container;
  await act(async () => {
    root.render(createElement(LocaleProvider, null, createElement(AgentsPage)));
  });
  await flush();
  return { container, root };
}

beforeEach(() => {
  vi.clearAllMocks();
  usageCalls = [];
  createdBlobs = [];
  anchorDownloads = [];
  mockAdminFetch.mockImplementation(async (url: string, init?: { body?: string; method?: string }) => {
    const u = String(url);
    if (u.includes("/api/admin/agents")) {
      return json({
        data: {
          agents: [
            { id: "agent-a", displayName: "Alpha" },
            { id: "agent-b", displayName: "Beta" },
          ],
        },
      });
    }
    if (u.includes("/api/metering/agents/usage")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      usageCalls.push({ url: u, body });
      if (body.format === "csv") {
        return new Response(CSV_TEXT, {
          status: 200,
          headers: { "content-type": "text/csv; charset=utf-8" },
        });
      }
      return json({
        code: "00000",
        message: "ok",
        data: {
          rows: SYNTHETIC_ROWS,
          timezone: "Asia/Shanghai",
          windows: {
            day: "2026-10-25T16:00:00.000Z",
            week: "2026-10-18T16:00:00.000Z",
            month: "2026-09-30T16:00:00.000Z",
          },
        },
      });
    }
    return json({ code: "00000", message: "ok", data: {} });
  });
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
  Element.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.setPointerCapture = vi.fn();
  URL.createObjectURL = vi.fn((blob: Blob) => {
    createdBlobs.push(blob);
    return "blob:synthetic-agent-usage";
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
  HTMLAnchorElement.prototype.click = vi.fn(function (this: HTMLAnchorElement) {
    anchorDownloads.push(this.download);
  });
});

afterEach(async () => {
  if (activeRoot) {
    const root = activeRoot;
    activeRoot = null;
    await act(async () => root.unmount());
  }
  activeContainer?.remove();
  activeContainer = null;
  document.body.innerHTML = "";
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = origGlobals.resizeObserver;
  Element.prototype.scrollIntoView = origGlobals.scrollIntoView;
  HTMLElement.prototype.hasPointerCapture = origGlobals.hasPointerCapture;
  HTMLElement.prototype.releasePointerCapture = origGlobals.releasePointerCapture;
  HTMLElement.prototype.setPointerCapture = origGlobals.setPointerCapture;
  if (origGlobals.createObjectURL) URL.createObjectURL = origGlobals.createObjectURL;
  if (origGlobals.revokeObjectURL) URL.revokeObjectURL = origGlobals.revokeObjectURL;
  HTMLAnchorElement.prototype.click = origGlobals.anchorClick;
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

describe("agents page usage export (real mount)", () => {
  it("agents page exports usage csv with current filters", async () => {
    const { container } = await mountPage();

    // Initial JSON usage query fired on mount with the current filters.
    const initialCall = usageCalls.find((call) => call.body.format !== "csv");
    expect(initialCall).toBeTruthy();

    const exportButton = [...container.querySelectorAll("button")].find((button) =>
      (button.textContent ?? "").trim().includes("导出 CSV"),
    );
    if (!exportButton) throw new Error("export csv button not found");
    await act(async () => {
      exportButton.click();
    });
    await flush();

    const exportCalls = usageCalls.filter((call) => call.body.format === "csv");
    expect(exportCalls).toHaveLength(1);
    const exportBody = exportCalls[0]!.body;
    // Same filter window as the JSON query on screen, plus format.
    expect(exportBody.start).toBe(initialCall!.body.start);
    expect(exportBody.end).toBe(initialCall!.body.end);
    expect(exportBody.agent_id).toEqual(initialCall!.body.agent_id);
    expect(exportBody.group_by).toEqual(initialCall!.body.group_by);
    expect(exportBody.group_by).toEqual(["agent"]);

    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(createdBlobs).toHaveLength(1);
    expect(createdBlobs[0]).toBeInstanceOf(Blob);
    expect(createdBlobs[0]!.type).toBe("text/csv;charset=utf-8");
    expect(anchorDownloads).toHaveLength(1);
    expect(anchorDownloads[0]).toMatch(/^agent-usage-report-\d{4}-\d{2}-\d{2}\.csv$/);
  });
});
