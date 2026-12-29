import type { PrvBBox, PrvHighlightOptions, PrvHighlightResult } from "./browser-prv-overlay";

export type PrvRunKind = "prv" | "acceptance";
export type PrvRunStatus = "recording" | "stopped" | "composed" | "degraded";
export type PrvVerifyStatus = "confirmed" | "mismatch" | "retry_suggested" | "no_change";
export type PrvRecorderState = "idle" | "recording" | "paused_takeover" | "stopped";

export type PrvStep = {
  step_index: number;
  timestamp_ms: number;
  action: string;
  target_label: string;
  selector_hint: string;
  bbox: PrvBBox;
  narration: string;
  caption: string;
  frame_relpath: string;
  verify_status: PrvVerifyStatus;
  generation_id: number;
  duration_ms: number;
};

export type PrvManifest = {
  schema_version: "1.0";
  run_id: string;
  session_id: string;
  kind: PrvRunKind;
  title: string;
  baseline_run_id: string | null;
  created_at_ms: number;
  completed_at_ms: number | null;
  status: PrvRunStatus;
  step_count: number;
  video_relpath: string;
  replay_html_relpath: string;
};

export type PrvFrameRecord = {
  relpath: string;
  data: unknown;
};

export type PrvRecordedPayload = {
  manifest: PrvManifest;
  steps: PrvStep[];
  frames: PrvFrameRecord[];
};

export type BrowserPrvRecorderDeps = {
  highlight: (options: PrvHighlightOptions) => Promise<PrvHighlightResult> | PrvHighlightResult;
  captureFrame: (stepIndex: number) => Promise<unknown> | unknown;
  clearHighlight: () => Promise<void> | void;
  isHumanTakeover: (sessionId: string) => boolean;
  now?: () => number;
};

export type BrowserPrvStartOptions = {
  runId: string;
  sessionId: string;
  kind: PrvRunKind;
  title: string;
  baselineRunId?: string | null;
};

export type BrowserPrvRecordStepInput = {
  action: string;
  index?: number;
  targetLabel: string;
  narration?: string;
  caption?: string;
  durationMs?: number;
  verifyStatus?: PrvVerifyStatus;
  generationId?: number;
};

export type BrowserPrvRecordStepResult =
  | { ok: true; step: PrvStep }
  | { ok: false; error: string };

export type BrowserPrvRecorder = {
  start: (options: BrowserPrvStartOptions) => void;
  recordStep: (input: BrowserPrvRecordStepInput) => Promise<BrowserPrvRecordStepResult>;
  handleKeyDown: (key: string, nowMs: number) => void;
  resume: () => void;
  stop: () => Promise<PrvRecordedPayload>;
  exportPayload: () => PrvRecordedPayload;
  getState: () => PrvRecorderState;
};

const DOUBLE_ESC_WINDOW_MS = 1000;
const EMPTY_BBOX: PrvBBox = { x: 0, y: 0, width: 0, height: 0 };

function padStepIndex(stepIndex: number): string {
  return String(stepIndex).padStart(4, "0");
}

function frameRelpath(stepIndex: number): string {
  return `frames/step_${padStepIndex(stepIndex)}.png`;
}

function emptyManifest(): PrvManifest {
  return {
    schema_version: "1.0",
    run_id: "",
    session_id: "",
    kind: "prv",
    title: "",
    baseline_run_id: null,
    created_at_ms: 0,
    completed_at_ms: null,
    status: "recording",
    step_count: 0,
    video_relpath: "output.mp4",
    replay_html_relpath: "replay.html",
  };
}

function assertNever(value: never): never {
  throw new Error(`unexpected recorder state: ${String(value)}`);
}

export function createBrowserPrvRecorder(deps: BrowserPrvRecorderDeps): BrowserPrvRecorder {
  let state: PrvRecorderState = "idle";
  let manifest = emptyManifest();
  let steps: PrvStep[] = [];
  let frames: PrvFrameRecord[] = [];
  let lastEscapeAtMs: number | null = null;

  const now = () => (deps.now ? deps.now() : Date.now());

  const snapshotPayload = (): PrvRecordedPayload => ({
    manifest: { ...manifest, step_count: steps.length },
    steps: steps.map((step) => ({ ...step, bbox: { ...step.bbox } })),
    frames: frames.map((frame) => ({ ...frame })),
  });

  const rejectByState = (): BrowserPrvRecordStepResult | null => {
    switch (state) {
      case "idle":
      case "stopped":
        return { ok: false, error: "not_recording" };
      case "paused_takeover":
        return { ok: false, error: "human_preempted" };
      case "recording":
        return null;
      default:
        return assertNever(state);
    }
  };

  const enterTakeover = async (): Promise<void> => {
    state = "paused_takeover";
    lastEscapeAtMs = null;
    await deps.clearHighlight();
  };

  return {
    start(options) {
      const createdAt = now();
      state = "recording";
      lastEscapeAtMs = null;
      steps = [];
      frames = [];
      manifest = {
        schema_version: "1.0",
        run_id: options.runId,
        session_id: options.sessionId,
        kind: options.kind,
        title: options.title,
        baseline_run_id: options.baselineRunId ?? null,
        created_at_ms: createdAt,
        completed_at_ms: null,
        status: "recording",
        step_count: 0,
        video_relpath: "output.mp4",
        replay_html_relpath: "replay.html",
      };
    },

    async recordStep(input) {
      const blocked = rejectByState();
      if (blocked) return blocked;
      if (deps.isHumanTakeover(manifest.session_id)) {
        return { ok: false, error: "human_preempted" };
      }

      const stepIndex = steps.length + 1;
      const highlight = await deps.highlight({
        index: input.index,
        stepIndex,
        label: input.targetLabel,
      });
      if (!highlight.ok || !highlight.bbox) {
        return { ok: false, error: highlight.error || "target_not_found" };
      }

      const frameData = await deps.captureFrame(stepIndex);
      const relpath = frameRelpath(stepIndex);
      const step: PrvStep = {
        step_index: stepIndex,
        timestamp_ms: now(),
        action: input.action,
        target_label: input.targetLabel,
        selector_hint: typeof input.index === "number" ? `idx:${input.index}` : "",
        bbox: highlight.bbox ?? EMPTY_BBOX,
        narration: input.narration ?? "",
        caption: input.caption ?? `步骤 ${stepIndex}：${input.targetLabel}`,
        frame_relpath: relpath,
        verify_status: input.verifyStatus ?? "confirmed",
        generation_id: input.generationId ?? 0,
        duration_ms: input.durationMs ?? 0,
      };
      steps.push(step);
      frames.push({ relpath, data: frameData });
      manifest = { ...manifest, step_count: steps.length };
      return { ok: true, step };
    },

    handleKeyDown(key, nowMs) {
      switch (state) {
        case "idle":
        case "stopped":
        case "paused_takeover":
          return;
        case "recording":
          break;
        default:
          assertNever(state);
      }
      if (key !== "Escape") return;
      if (lastEscapeAtMs != null && nowMs - lastEscapeAtMs <= DOUBLE_ESC_WINDOW_MS) {
        void enterTakeover();
        return;
      }
      lastEscapeAtMs = nowMs;
    },

    resume() {
      switch (state) {
        case "paused_takeover":
          state = "recording";
          lastEscapeAtMs = null;
          return;
        case "idle":
        case "recording":
        case "stopped":
          return;
        default:
          assertNever(state);
      }
    },

    async stop() {
      switch (state) {
        case "idle":
        case "stopped":
          return snapshotPayload();
        case "recording":
        case "paused_takeover":
          break;
        default:
          assertNever(state);
      }
      await deps.clearHighlight();
      manifest = {
        ...manifest,
        completed_at_ms: now(),
        status: "stopped",
        step_count: steps.length,
      };
      state = "stopped";
      lastEscapeAtMs = null;
      return snapshotPayload();
    },

    exportPayload() {
      return snapshotPayload();
    },

    getState() {
      return state;
    },
  };
}
