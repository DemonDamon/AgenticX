/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendPrvStep,
  comparePrvRuns,
  composePrvRun,
  createPrvRun,
  type PrvClientConfig,
} from "./browser-prv-client";
import {
  _resetFocusPrvBridgeForTests,
  getLatestFocusNarration,
  publishFocusNarration,
  subscribeFocusNarration,
} from "./focus-prv-bridge";
import { PrvCompareDrawer, type PrvCompareReport } from "./PrvCompareDrawer";
import { PrvControlBar } from "./PrvControlBar";
import { PrvLibraryPanel } from "./PrvLibraryPanel";

const TEST_AUTH_HEADER = ["prv", "unit", "stub"].join("-");

const CFG: PrvClientConfig = {
  apiBase: "http://127.0.0.1:8000",
  apiToken: TEST_AUTH_HEADER,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function headerValue(init: RequestInit | undefined, name: string): string {
  const headers = init?.headers;
  if (!headers) return "";
  if (headers instanceof Headers) return headers.get(name) ?? "";
  if (Array.isArray(headers)) {
    const hit = headers.find(([key]) => key.toLowerCase() === name.toLowerCase());
    return hit?.[1] ?? "";
  }
  const record = headers as Record<string, string>;
  return record[name] ?? record[name.toLowerCase()] ?? "";
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  _resetFocusPrvBridgeForTests();
});

describe("browser prv ui", () => {
  it("prv client sends authenticated requests across lifecycle endpoints", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, manifest: { run_id: "prv_1" }, step: {}, result: {}, report: {} }));
    vi.stubGlobal("fetch", fetchMock);

    await createPrvRun(CFG, {
      session_id: "sess_demo",
      kind: "prv",
      title: "审批单提交流程 PRV",
      run_id: "prv_1",
    });
    await appendPrvStep(CFG, "prv_1", {
      session_id: "sess_demo",
      action: "click",
      target_label: "提交审批",
      narration: "点击提交审批按钮发起单据流转",
    });
    await composePrvRun(CFG, "prv_1", { session_id: "sess_demo", prefer_ffmpeg: true });
    await comparePrvRuns(CFG, {
      prv_run_id: "prv_1",
      acceptance_run_id: "acc_1",
      session_id: "sess_demo",
    });

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const calls = fetchMock.mock.calls.map(([input, init]) => ({
      url: String(input),
      method: String(init?.method ?? "GET").toUpperCase(),
      token: headerValue(init, "x-agx-desktop-token"),
      contentType: headerValue(init, "Content-Type"),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    }));

    expect(calls[0]).toMatchObject({
      url: "http://127.0.0.1:8000/api/prv/runs",
      method: "POST",
      token: TEST_AUTH_HEADER,
      contentType: "application/json",
      body: {
        session_id: "sess_demo",
        kind: "prv",
        title: "审批单提交流程 PRV",
        run_id: "prv_1",
      },
    });
    expect(calls[1]).toMatchObject({
      url: "http://127.0.0.1:8000/api/prv/runs/prv_1/steps",
      method: "POST",
      token: TEST_AUTH_HEADER,
      body: {
        session_id: "sess_demo",
        action: "click",
        target_label: "提交审批",
        narration: "点击提交审批按钮发起单据流转",
      },
    });
    expect(calls[2]).toMatchObject({
      url: "http://127.0.0.1:8000/api/prv/runs/prv_1/compose",
      method: "POST",
      token: TEST_AUTH_HEADER,
      body: { session_id: "sess_demo", prefer_ffmpeg: true },
    });
    expect(calls[3]).toMatchObject({
      url: "http://127.0.0.1:8000/api/prv/compare",
      method: "POST",
      token: TEST_AUTH_HEADER,
      body: {
        prv_run_id: "prv_1",
        acceptance_run_id: "acc_1",
        session_id: "sess_demo",
      },
    });
  });

  it("prv client throws descriptive error on non-ok http response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ detail: "no_steps" }, 400)),
    );

    await expect(
      composePrvRun(CFG, "prv_empty", { session_id: "sess_demo" }),
    ).rejects.toThrow(/400/);
    await expect(
      composePrvRun(CFG, "prv_empty", { session_id: "sess_demo" }),
    ).rejects.toThrow(/no_steps/);
  });

  it("focus prv bridge delivers voice narration to matching session subscribers", () => {
    const received: string[] = [];
    const unsubscribe = subscribeFocusNarration("sess_demo", (entry) => {
      received.push(entry.text);
    });

    publishFocusNarration("sess_demo", "点击提交审批按钮发起单据流转", 1_735_450_000_000);

    expect(received).toEqual(["点击提交审批按钮发起单据流转"]);
    expect(getLatestFocusNarration("sess_demo")).toEqual({
      sessionId: "sess_demo",
      text: "点击提交审批按钮发起单据流转",
      atMs: 1_735_450_000_000,
    });
    unsubscribe();
  });

  it("focus prv bridge isolates narrations across sessions", () => {
    let sessBHits = 0;
    subscribeFocusNarration("sess_b", () => {
      sessBHits += 1;
    });

    publishFocusNarration("sess_a", "只属于会话 A 的旁白");

    expect(sessBHits).toBe(0);
    expect(getLatestFocusNarration("sess_b")).toBeNull();
    expect(getLatestFocusNarration("sess_a")?.text).toBe("只属于会话 A 的旁白");
  });

  it("PrvControlBar stays collapsed with zero network calls when idle", () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const executeGuestJs = vi.fn(async () => JSON.stringify({ ok: true }));
    const capturePage = vi.fn(async () => "data:image/png;base64,AAA");

    render(
      <PrvControlBar
        sessionId="sess_demo"
        apiBase={CFG.apiBase}
        apiToken={CFG.apiToken}
        executeGuestJs={executeGuestJs}
        capturePage={capturePage}
      />,
    );

    expect(screen.getByRole("button", { name: "PRV" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "开始 PRV" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(executeGuestJs).toHaveBeenCalledTimes(0);
    expect(capturePage).toHaveBeenCalledTimes(0);
  });

  it("PrvControlBar records step with Focus Mode narration and composes PRV", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.endsWith("/api/prv/runs")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { run_id?: string; session_id?: string; kind?: string; title?: string };
        return jsonResponse({
          ok: true,
          manifest: {
            schema_version: "1.0",
            run_id: body.run_id ?? "prv_live",
            session_id: body.session_id ?? "sess_demo",
            kind: body.kind ?? "prv",
            title: body.title ?? "PRV",
            baseline_run_id: null,
            created_at_ms: 1,
            completed_at_ms: null,
            status: "recording",
            step_count: 0,
            video_relpath: "output.mp4",
            replay_html_relpath: "replay.html",
          },
        });
      }
      if (method === "POST" && url.includes("/steps")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { narration?: string; target_label?: string };
        return jsonResponse({
          ok: true,
          step: { step_index: 1, narration: body.narration, target_label: body.target_label },
          manifest: { run_id: "prv_live", status: "recording", step_count: 1 },
        });
      }
      if (method === "POST" && url.endsWith("/stop")) {
        return jsonResponse({ ok: true, manifest: { run_id: "prv_live", status: "stopped", step_count: 1 } });
      }
      if (method === "POST" && url.endsWith("/compose")) {
        return jsonResponse({
          ok: true,
          result: { ok: true, degraded: false, video_path: "output.mp4" },
          manifest: { run_id: "prv_live", status: "composed", step_count: 1 },
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    const executeGuestJs = vi.fn(async (script: string) => {
      if (script.includes("removed")) {
        return JSON.stringify({ ok: true, removed: 1 });
      }
      return JSON.stringify({ ok: true, bbox: { x: 320, y: 240, width: 120, height: 40 } });
    });
    const capturePage = vi.fn(async () => "data:image/png;base64,FRAME1");

    render(
      <PrvControlBar
        sessionId="sess_demo"
        apiBase={CFG.apiBase}
        apiToken={CFG.apiToken}
        executeGuestJs={executeGuestJs}
        capturePage={capturePage}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "PRV" }));
    fireEvent.click(screen.getByRole("button", { name: "开始 PRV" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/api/prv/runs"))).toBe(true);
    });

    publishFocusNarration("sess_demo", "点击提交审批按钮发起单据流转");
    fireEvent.change(screen.getByLabelText("目标标签"), { target: { value: "提交审批" } });
    fireEvent.click(screen.getByRole("button", { name: "记录步骤" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/steps"))).toBe(true);
    });

    const stepCall = fetchMock.mock.calls.find(([input]) => String(input).includes("/steps"));
    const stepBody = JSON.parse(String(stepCall?.[1]?.body ?? "{}")) as { narration?: string; target_label?: string };
    expect(stepBody.narration).toBe("点击提交审批按钮发起单据流转");
    expect(stepBody.target_label).toBe("提交审批");

    fireEvent.click(screen.getByRole("button", { name: "停止并合成" }));

    await waitFor(() => {
      expect(screen.getByText("已合成")).toBeTruthy();
    });
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/compose"))).toBe(true);
  });

  it("PrvCompareDrawer renders side-by-side step statuses and pass rate", () => {
    const report: PrvCompareReport = {
      baseline_run_id: "prv_1",
      acceptance_run_id: "acc_1",
      baseline_step_count: 2,
      acceptance_step_count: 2,
      matched_count: 1,
      pass_rate: 0.5,
      overall_status: "failed",
      items: [
        {
          step_index: 1,
          status: "matched",
          reason: "ok",
          baseline_target_label: "提交审批",
          acceptance_target_label: "提交审批",
        },
        {
          step_index: 2,
          status: "drifted",
          reason: "target_mismatch",
          baseline_target_label: "确认",
          acceptance_target_label: "取消",
        },
      ],
    };

    render(
      <PrvCompareDrawer
        open
        report={report}
        compareHtmlUrl="http://127.0.0.1:8000/api/prv/runs/acc_1/artifact/compare_html"
        onClose={() => undefined}
      />,
    );

    expect(screen.getByText("50%")).toBeTruthy();
    expect(screen.getAllByText("提交审批").length).toBeGreaterThan(0);
    expect(screen.getByText("确认")).toBeTruthy();
    expect(screen.getByText("matched")).toBeTruthy();
    expect(screen.getByText("drifted")).toBeTruthy();
  });

  it("PrvControlBar disables compose with zero steps and auto-labels blank step", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.endsWith("/api/prv/runs")) {
        return jsonResponse({ ok: true, manifest: { run_id: "prv_auto", status: "recording", step_count: 0 } });
      }
      if (method === "POST" && url.includes("/steps")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { target_label?: string };
        return jsonResponse({
          ok: true,
          step: { step_index: 1, target_label: body.target_label },
          manifest: { run_id: "prv_auto", status: "recording", step_count: 1 },
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PrvControlBar
        sessionId="sess_demo"
        apiBase={CFG.apiBase}
        apiToken={CFG.apiToken}
        executeGuestJs={vi.fn(async () => JSON.stringify({ ok: true, bbox: { x: 10, y: 10, width: 50, height: 20 } }))}
        capturePage={vi.fn(async () => "data:image/png;base64,FRAME0")}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "PRV" }));
    expect((screen.getByRole("button", { name: "记录步骤" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "停止并合成" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "开始 PRV" }));
    await waitFor(() => {
      expect((screen.getByRole("button", { name: "记录步骤" }) as HTMLButtonElement).disabled).toBe(false);
    });
    expect((screen.getByRole("button", { name: "停止并合成" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("已录 0 步")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "记录步骤" }));
    await waitFor(() => {
      expect(screen.getByText("已录 1 步")).toBeTruthy();
    });
    const stepCall = fetchMock.mock.calls.find(([input]) => String(input).includes("/steps"));
    const stepBody = JSON.parse(String(stepCall?.[1]?.body ?? "{}")) as { target_label?: string };
    expect(stepBody.target_label).toBe("步骤 1");
    expect((screen.getByRole("button", { name: "停止并合成" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("PrvControlBar loads persisted history runs on expand and opens video via shellOpenPath", async () => {
    const shellOpenPath = vi.fn(async () => ({ ok: true }));
    (window as unknown as { agenticxDesktop?: Record<string, unknown> }).agenticxDesktop = {
      shellOpenPath,
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.endsWith("/api/prv/runs")) {
        return jsonResponse({
          ok: true,
          count: 1,
          runs: [
            {
              schema_version: "1.0",
              run_id: "prv_20261229_175349",
              session_id: "sess_prev",
              kind: "prv",
              title: "需求 PRV",
              baseline_run_id: null,
              created_at_ms: 1_735_450_000_000,
              completed_at_ms: 1_735_450_010_000,
              status: "composed",
              step_count: 2,
              video_relpath: "output.mp4",
              replay_html_relpath: "replay.html",
              run_dir: "/tmp/prv/sess_prev/prv_20261229_175349",
              video_path: "/tmp/prv/sess_prev/prv_20261229_175349/output.mp4",
              replay_html_path: "/tmp/prv/sess_prev/prv_20261229_175349/replay.html",
            },
          ],
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PrvControlBar
        sessionId="sess_new"
        apiBase={CFG.apiBase}
        apiToken={CFG.apiToken}
        executeGuestJs={vi.fn(async () => JSON.stringify({ ok: true }))}
        capturePage={vi.fn(async () => null)}
      />,
    );

    // Still zero network calls while collapsed.
    expect(fetchMock).toHaveBeenCalledTimes(0);
    fireEvent.click(screen.getByRole("button", { name: "PRV" }));

    await waitFor(() => {
      expect(screen.getByText("历史记录（1）")).toBeTruthy();
      expect(screen.getByText("需求 PRV")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "视频" }));
    expect(shellOpenPath).toHaveBeenCalledWith("/tmp/prv/sess_prev/prv_20261229_175349/output.mp4");
  });

  it("PrvLibraryPanel groups versions, renames, and deletes with inline confirmation", async () => {
    const runsState = [
      {
        schema_version: "1.0",
        run_id: "prv_v1",
        session_id: "sess_demo",
        kind: "prv",
        title: "登录流程",
        baseline_run_id: null,
        created_at_ms: 1_735_450_000_000,
        completed_at_ms: 1_735_450_005_000,
        status: "composed",
        step_count: 2,
        video_relpath: "output.mp4",
        replay_html_relpath: "replay.html",
        version: 1,
        run_dir: "/tmp/prv/sess_demo/prv_v1",
        video_path: "/tmp/prv/sess_demo/prv_v1/output.mp4",
        replay_html_path: "/tmp/prv/sess_demo/prv_v1/replay.html",
      },
      {
        schema_version: "1.0",
        run_id: "prv_v2",
        session_id: "sess_demo",
        kind: "prv",
        title: "登录流程",
        baseline_run_id: null,
        created_at_ms: 1_735_450_020_000,
        completed_at_ms: 1_735_450_025_000,
        status: "composed",
        step_count: 3,
        video_relpath: "output.mp4",
        replay_html_relpath: "replay.html",
        version: 2,
        run_dir: "/tmp/prv/sess_demo/prv_v2",
        video_path: "/tmp/prv/sess_demo/prv_v2/output.mp4",
        replay_html_path: "/tmp/prv/sess_demo/prv_v2/replay.html",
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.endsWith("/api/prv/runs")) {
        return jsonResponse({ ok: true, count: runsState.length, runs: [...runsState] });
      }
      if (method === "PATCH" && url.endsWith("/api/prv/runs/prv_v2")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { title?: string };
        runsState[1].title = body.title ?? runsState[1].title;
        return jsonResponse({ ok: true, manifest: runsState[1] });
      }
      if (method === "DELETE" && url.includes("/api/prv/runs/prv_v1")) {
        runsState.splice(0, 1);
        return jsonResponse({ ok: true, deleted: "prv_v1" });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PrvLibraryPanel
        sessionId="sess_demo"
        apiBase={CFG.apiBase}
        apiToken={CFG.apiToken}
        onOpenBrowserToRecord={() => undefined}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("v1")).toBeTruthy();
      expect(screen.getByText("v2")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "重命名 prv_v2" }));
    fireEvent.change(screen.getByLabelText("编辑版本标题"), { target: { value: "登录流程-新版" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(screen.getAllByText("登录流程-新版").length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("button", { name: "删除 prv_v1" }));
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(screen.queryByText("prv_v1")).toBeNull();
    });
  });
});
