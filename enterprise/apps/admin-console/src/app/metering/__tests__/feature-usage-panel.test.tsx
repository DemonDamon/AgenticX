// @vitest-environment jsdom
import React, { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ED-109: real default metering page mount via react-dom/client +
// act (pattern mirrors enterprise/features/chat viewport test utils).
// adminFetch is fully mocked per-URL; no network, no database.
const mockAdminFetch = vi.fn();

vi.mock("../../../lib/admin-client-auth", () => ({
  adminFetch: (...args: unknown[]) => mockAdminFetch(...args),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: Record<string, unknown>) =>
    createElement("a", { href: String(href ?? "#"), ...rest }, children as React.ReactNode),
}));

const stableT = (key: string) => key;
vi.mock("next-intl", () => ({
  useTranslations: () => stableT,
}));

vi.mock("../../../components/metering/TokenHeatmap", () => ({
  TokenHeatmap: () => null,
}));
vi.mock("../../../components/metering/RidgeChart", () => ({
  RidgeChart: () => null,
}));
vi.mock("../../../components/metering/DistributionTable", () => ({
  DistributionTable: () => null,
}));
vi.mock("../../../components/metering/TraceListModal", () => ({
  TraceListModal: () => null,
}));

import MeteringPage from "../page";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const GOOD_TOTALS = {
  searchCalls: 3,
  researchRuns: 1,
  searchUsers: 1,
  researchUsers: 1,
  qaRounds: 12,
  deepResearchRounds: 2,
  historicalUnclassified: 5,
  unknownSource: 1,
  qaUnavailableReason: null,
  skillCalls: 9,
  skillFailures: 1,
  skillCancelled: 2,
  skillUnattributed: 3,
  skillUnavailableReason: null,
};

interface FeatureCall {
  body: Record<string, unknown>;
  resolve: (totals: unknown) => void;
  reject: (err: Error) => void;
}
let featureCalls: FeatureCall[] = [];
let featureMode: "deferred" | "immediate" | "reject" = "deferred";
let lastFeatureBody: Record<string, unknown> | null = null;

function genericRoute(url: string): unknown {
  if (url.includes("/api/admin/users")) {
    return json({ data: { items: [{ id: "u-1", displayName: "Alice", deptId: "d-1" }] } });
  }
  if (url.includes("/api/admin/providers")) return json({ data: { providers: [] } });
  if (url.includes("/api/admin/api-tokens")) return json({ data: { tokens: [] } });
  if (url.includes("/api/metering/feature-usage")) {
    return json({ code: "00000", message: "ok", data: { points: [], totals: GOOD_TOTALS } });
  }
  if (url.includes("/api/metering/overview")) {
    return json({
      data: { total_tokens: 0, daily_avg_tokens: 0, session_count: 0, input_tokens: 0, output_tokens: 0, io_ratio: 0, cached_tokens: 0, cache_hit_rate: 0, total_cost: 0, record_count: 0, day_count: 1 },
    });
  }
  if (url.includes("/api/metering/query")) {
    return json({
      code: "00000",
      data: {
        rows: [
          { dims: { company: "o1" }, input_tokens: 10, output_tokens: 5, total_tokens: 15, cached_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cost_usd: 1 },
        ],
      },
    });
  }
  if (url.includes("/api/metering/heatmap")) {
    return json({ code: "00000", data: { dimensions: [], time_slots: [], cells: [] } });
  }
  return json({ code: "00000", message: "ok", data: { rows: [], revenues: [], hours: [], models: [], series: {} } });
}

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
    root.render(createElement(MeteringPage));
  });
  await flush();
  return { container, root };
}

function rowText(container: HTMLElement, label: string): string {
  const cell = [...container.querySelectorAll("td")].find((td) => td.textContent?.trim() === label);
  return cell?.closest("tr")?.textContent ?? "";
}

function refreshButton(container: HTMLElement): HTMLElement {
  const btn = [...container.querySelectorAll("button")].find((b) =>
    (b.textContent ?? "").includes("actions.refresh"),
  );
  if (!btn) throw new Error("refresh button not found");
  return btn;
}

const origGlobals = {
  resizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver,
  scrollIntoView: Element.prototype.scrollIntoView,
  hasPointerCapture: HTMLElement.prototype.hasPointerCapture,
  releasePointerCapture: HTMLElement.prototype.releasePointerCapture,
  setPointerCapture: HTMLElement.prototype.setPointerCapture,
};

beforeEach(() => {
  vi.clearAllMocks();
  featureCalls = [];
  featureMode = "deferred";
  lastFeatureBody = null;
  mockAdminFetch.mockImplementation(async (url: string, init?: { body?: string }) => {
    const u = String(url);
    if (u.includes("/api/metering/feature-usage")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      lastFeatureBody = body;
      if (featureMode === "reject") throw new Error("down");
      if (featureMode === "deferred") {
        return new Promise<Response>((resolve, reject) => {
          featureCalls.push({
            body,
            resolve: (totals) =>
              resolve(json({ code: "00000", message: "ok", data: { points: [], totals } })),
            reject,
          });
        });
      }
      return genericRoute(u);
    }
    return genericRoute(u);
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
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

describe("metering page feature usage segment (real mount)", () => {
  it("metering page shows qa and skill buckets with dept-filter unavailable state", async () => {
    const { container } = await mountPage();

    // Initial feature request is in flight; resolve with non-zero totals.
    const first = featureCalls.shift()!;
    expect(first).toBeTruthy();
    await act(async () => {
      first.resolve(GOOD_TOTALS);
    });
    await flush();
    expect(rowText(container, "问答轮次")).toContain("12");
    expect(rowText(container, "历史未分类")).toContain("5");
    expect(rowText(container, "技能成功")).toContain("9");

    // Select department d-1 in the first (dept) Radix select, then refresh.
    featureMode = "immediate";
    mockAdminFetch.mockImplementation(async (url: string, init?: { body?: string }) => {
      const u = String(url);
      if (u.includes("/api/metering/feature-usage")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        lastFeatureBody = body;
        const deptIds = (body.dept_id as string[] | undefined) ?? [];
        expect(deptIds).toEqual(["d-1"]);
        const totals =
          deptIds.length > 0
            ? { ...GOOD_TOTALS, qaRounds: 4, skillCalls: null, skillFailures: null, skillCancelled: null, skillUnattributed: null, skillUnavailableReason: "dept_filter_unsupported" }
            : GOOD_TOTALS;
        return json({ code: "00000", message: "ok", data: { points: [], totals } });
      }
      return genericRoute(u);
    });
    const trigger = container.querySelector('[role="combobox"]');
    expect(trigger).toBeTruthy();
    await act(async () => {
      trigger!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
      (trigger as HTMLElement).click();
    });
    await flush();
    const option = [...document.querySelectorAll('[role="option"]')].find(
      (el) => el.textContent?.trim() === "d-1",
    );
    expect(option).toBeTruthy();
    await act(async () => {
      option!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
      option!.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true }));
      (option as HTMLElement).click();
    });
    await flush();
    await act(async () => {
      refreshButton(container).click();
    });
    await flush();
    expect(lastFeatureBody?.dept_id).toEqual(["d-1"]);
    expect(rowText(container, "问答轮次")).toContain("4");
    expect(rowText(container, "技能成功")).toContain("已选部门，技能统计不可用");
    expect(container.textContent).not.toContain("dept_filter_unsupported");
  });

  it("stale feature response does not overwrite newer filter result", async () => {
    const { container } = await mountPage();
    const first = featureCalls.shift()!;
    expect(first).toBeTruthy();

    // Second query completes first with a newer value.
    featureMode = "immediate";
    await act(async () => {
      refreshButton(container).click();
    });
    await flush();
    // Immediate mode returns GOOD_TOTALS (qaRounds 12); assert panel shows it.
    expect(rowText(container, "问答轮次")).toContain("12");

    // Resolve the stale first request with a different value; seq guard must ignore it.
    await act(async () => {
      first.resolve({ ...GOOD_TOTALS, qaRounds: 99 });
    });
    await flush();
    expect(rowText(container, "问答轮次")).not.toContain("99");
    expect(rowText(container, "问答轮次")).toContain("12");
  });

  it("feature request failure is isolated from the metering panels", async () => {
    featureMode = "reject";
    const { container } = await mountPage();
    await flush();
    expect(container.textContent).toContain("功能用量暂时无法汇总");
    // Original metering surface: the actual company row from
    // /api/metering/query (company o1, total_tokens 15) still rendered.
    const companyRow = [...container.querySelectorAll("tr")].find((tr) =>
      (tr.textContent ?? "").includes("o1"),
    );
    expect(companyRow).toBeTruthy();
    expect(companyRow!.textContent).toContain("15");
    expect(container.textContent).toContain("按公司汇总");
  });
});
