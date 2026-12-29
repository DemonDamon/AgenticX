import { describe, expect, it, vi } from "vitest";
import type { PrvBBox, PrvHighlightOptions, PrvHighlightResult } from "./browser-prv-overlay";
import { createBrowserPrvRecorder } from "./browser-prv-recorder";

const STEP1_BBOX: PrvBBox = { x: 320, y: 240, width: 120, height: 40 };
const STEP2_BBOX: PrvBBox = { x: 80, y: 96, width: 64, height: 28 };

function createDeps(overrides?: {
  takeover?: boolean;
  nowMs?: number;
}) {
  const highlightCalls: PrvHighlightOptions[] = [];
  const captureCalls: number[] = [];
  let clearCount = 0;
  let takeover = overrides?.takeover === true;
  let nowMs = overrides?.nowMs ?? 1_735_450_000_000;
  const deps = {
    highlight: vi.fn(async (options: PrvHighlightOptions): Promise<PrvHighlightResult> => {
      highlightCalls.push(options);
      const bbox = options.index === 2 ? STEP2_BBOX : STEP1_BBOX;
      return { ok: true, bbox };
    }),
    captureFrame: vi.fn(async (stepIndex: number) => {
      captureCalls.push(stepIndex);
      return `frame-${stepIndex}`;
    }),
    clearHighlight: vi.fn(async () => {
      clearCount += 1;
    }),
    isHumanTakeover: vi.fn((_sessionId: string) => takeover),
    now: () => nowMs,
  };
  return {
    deps,
    highlightCalls,
    captureCalls,
    getClearCount: () => clearCount,
    setTakeover: (value: boolean) => {
      takeover = value;
    },
    setNow: (value: number) => {
      nowMs = value;
    },
  };
}

describe("createBrowserPrvRecorder", () => {
  it("records prv steps and exports C-03 manifest payload", async () => {
    const harness = createDeps();
    const recorder = createBrowserPrvRecorder(harness.deps);

    recorder.start({
      runId: "prv_20261229_001",
      sessionId: "sess_demo",
      kind: "prv",
      title: "审批单提交流程 PRV",
    });
    expect(recorder.getState()).toBe("recording");

    const first = await recorder.recordStep({
      action: "click",
      index: 4,
      targetLabel: "提交审批",
      narration: "点击提交审批按钮发起单据流转",
      caption: "步骤 1：点击「提交审批」",
      durationMs: 2000,
      verifyStatus: "confirmed",
      generationId: 1,
    });
    expect(first.ok).toBe(true);

    harness.setNow(1_735_450_002_000);
    const second = await recorder.recordStep({
      action: "click",
      index: 2,
      targetLabel: "确认",
      narration: "确认提交结果",
      caption: "步骤 2：点击「确认」",
      durationMs: 1500,
      verifyStatus: "confirmed",
      generationId: 2,
    });
    expect(second.ok).toBe(true);

    harness.setNow(1_735_450_012_000);
    const payload = await recorder.stop();

    expect(payload.manifest.schema_version).toBe("1.0");
    expect(payload.manifest.run_id).toBe("prv_20261229_001");
    expect(payload.manifest.session_id).toBe("sess_demo");
    expect(payload.manifest.kind).toBe("prv");
    expect(payload.manifest.title).toBe("审批单提交流程 PRV");
    expect(payload.manifest.baseline_run_id).toBeNull();
    expect(payload.manifest.created_at_ms).toBe(1_735_450_000_000);
    expect(payload.manifest.completed_at_ms).toBe(1_735_450_012_000);
    expect(payload.manifest.status).toBe("stopped");
    expect(payload.manifest.step_count).toBe(2);
    expect(payload.manifest.video_relpath).toBe("output.mp4");
    expect(payload.manifest.replay_html_relpath).toBe("replay.html");
    expect(payload.manifest.step_count).toBe(payload.steps.length);

    expect(payload.steps).toHaveLength(2);
    expect(payload.steps[0]).toEqual({
      step_index: 1,
      timestamp_ms: 1_735_450_000_000,
      action: "click",
      target_label: "提交审批",
      selector_hint: "idx:4",
      bbox: STEP1_BBOX,
      narration: "点击提交审批按钮发起单据流转",
      caption: "步骤 1：点击「提交审批」",
      frame_relpath: "frames/step_0001.png",
      verify_status: "confirmed",
      generation_id: 1,
      duration_ms: 2000,
    });
    expect(payload.steps[1]?.frame_relpath).toBe("frames/step_0002.png");
    expect(payload.steps[1]?.bbox).toEqual(STEP2_BBOX);
    expect(payload.steps[1]?.narration).toBe("确认提交结果");
    expect(payload.steps[1]?.caption).toBe("步骤 2：点击「确认」");
    expect(payload.frames).toEqual([
      { relpath: "frames/step_0001.png", data: "frame-1" },
      { relpath: "frames/step_0002.png", data: "frame-2" },
    ]);
    expect(harness.getClearCount()).toBeGreaterThanOrEqual(1);
    expect(recorder.getState()).toBe("stopped");
  });

  it("records acceptance run linked to baseline_run_id", async () => {
    const harness = createDeps();
    const recorder = createBrowserPrvRecorder(harness.deps);

    recorder.start({
      runId: "acc_20261229_001",
      sessionId: "sess_demo",
      kind: "acceptance",
      title: "审批单提交流程验收",
      baselineRunId: "prv_20261229_001",
    });

    await recorder.recordStep({
      action: "click",
      index: 4,
      targetLabel: "提交审批",
      narration: "按基准步骤点击提交审批",
      caption: "步骤 1：点击「提交审批」",
    });

    const payload = await recorder.stop();
    expect(payload.manifest.kind).toBe("acceptance");
    expect(payload.manifest.baseline_run_id).toBe("prv_20261229_001");
    expect(payload.manifest.schema_version).toBe("1.0");
    expect(payload.steps).toHaveLength(1);
  });

  it("preempts on double Escape within 1000ms and ignores slow presses", async () => {
    const harness = createDeps();
    const recorder = createBrowserPrvRecorder(harness.deps);
    recorder.start({
      runId: "prv_esc",
      sessionId: "sess_esc",
      kind: "prv",
      title: "Esc 抢占",
    });

    recorder.handleKeyDown("Escape", 1_000);
    recorder.handleKeyDown("Escape", 2_500);
    expect(recorder.getState()).toBe("recording");
    expect(harness.deps.clearHighlight).not.toHaveBeenCalled();

    recorder.handleKeyDown("Escape", 3_000);
    recorder.handleKeyDown("Escape", 3_400);
    expect(recorder.getState()).toBe("paused_takeover");
    expect(harness.deps.clearHighlight).toHaveBeenCalled();

    const blocked = await recorder.recordStep({
      action: "click",
      index: 4,
      targetLabel: "提交审批",
    });
    expect(blocked).toEqual({ ok: false, error: "human_preempted" });
    expect(harness.deps.highlight).not.toHaveBeenCalled();
    expect(harness.deps.captureFrame).not.toHaveBeenCalled();

    recorder.resume();
    expect(recorder.getState()).toBe("recording");
    const resumed = await recorder.recordStep({
      action: "click",
      index: 4,
      targetLabel: "提交审批",
      narration: "恢复后继续录制",
      caption: "步骤 1：点击「提交审批」",
    });
    expect(resumed.ok).toBe(true);
    expect(harness.deps.highlight).toHaveBeenCalledTimes(1);
  });

  it("blocks recording when external human takeover is active", async () => {
    const harness = createDeps({ takeover: true });
    const recorder = createBrowserPrvRecorder(harness.deps);
    recorder.start({
      runId: "prv_takeover",
      sessionId: "sess_takeover",
      kind: "prv",
      title: "人工接管",
    });

    const blocked = await recorder.recordStep({
      action: "click",
      index: 4,
      targetLabel: "提交审批",
    });
    expect(blocked).toEqual({ ok: false, error: "human_preempted" });
    expect(harness.deps.highlight).not.toHaveBeenCalled();
    expect(harness.deps.captureFrame).not.toHaveBeenCalled();
    expect(harness.deps.isHumanTakeover).toHaveBeenCalledWith("sess_takeover");
  });

  it("rejects step recording before start or after stop", async () => {
    const harness = createDeps();
    const recorder = createBrowserPrvRecorder(harness.deps);

    const idle = await recorder.recordStep({
      action: "click",
      targetLabel: "提交审批",
    });
    expect(idle).toEqual({ ok: false, error: "not_recording" });

    recorder.start({
      runId: "prv_stop_guard",
      sessionId: "sess_stop",
      kind: "prv",
      title: "停止后拒写",
    });
    await recorder.recordStep({
      action: "click",
      index: 4,
      targetLabel: "提交审批",
    });
    await recorder.stop();

    const stopped = await recorder.recordStep({
      action: "click",
      index: 4,
      targetLabel: "提交审批",
    });
    expect(stopped).toEqual({ ok: false, error: "not_recording" });
    expect(recorder.exportPayload().manifest.step_count).toBe(
      recorder.exportPayload().steps.length,
    );
  });
});
