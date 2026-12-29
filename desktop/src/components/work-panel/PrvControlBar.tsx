import { useEffect, useMemo, useRef, useState } from "react";
import { BROWSER_AGENT_INDEX_JS } from "./browser-agent-actions";
import { isBrowserHumanTakeover } from "./browser-agent-registry";
import {
  appendPrvStep,
  comparePrvRuns,
  composePrvRun,
  createPrvRun,
  listPrvRuns,
  prvArtifactUrl,
  stopPrvRun,
  type PrvClientConfig,
  type PrvRunListItem,
} from "./browser-prv-client";
import {
  browserPrvClearHighlightJs,
  browserPrvHighlightJs,
  parsePrvHighlightResult,
  type PrvHighlightOptions,
} from "./browser-prv-overlay";
import {
  createBrowserPrvRecorder,
  type BrowserPrvRecorder,
  type PrvRecorderState,
  type PrvRunKind,
  type PrvRunStatus,
} from "./browser-prv-recorder";
import { getLatestFocusNarration, subscribeFocusNarration } from "./focus-prv-bridge";
import {
  PrvCompareDrawer,
  type CompareStepStatus,
  type PrvCompareReport,
  type PrvCompareStepItem,
} from "./PrvCompareDrawer";

export type PrvControlBarProps = {
  sessionId: string;
  apiBase: string;
  apiToken: string;
  disabled?: boolean;
  executeGuestJs: (script: string) => Promise<unknown>;
  capturePage: () => Promise<string | null>;
};

function assertNever(value: never): never {
  throw new Error(`unexpected prv union value: ${String(value)}`);
}

function recorderStateLabel(state: PrvRecorderState): string {
  switch (state) {
    case "idle":
      return "未开始";
    case "recording":
      return "录制中";
    case "paused_takeover":
      return "已接管";
    case "stopped":
      return "已停止";
    default:
      return assertNever(state);
  }
}

function runStatusLabel(status: PrvRunStatus): string {
  switch (status) {
    case "recording":
      return "录制中";
    case "stopped":
      return "已停止";
    case "composed":
      return "已合成";
    case "degraded":
      return "已降级合成";
    default:
      return assertNever(status);
  }
}

function isCompareStepStatus(value: string): value is CompareStepStatus {
  return (
    value === "matched" ||
    value === "drifted" ||
    value === "failed" ||
    value === "missing" ||
    value === "extra"
  );
}

function parseCompareReport(raw: unknown): PrvCompareReport | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const itemsRaw = Array.isArray(data.items) ? data.items : [];
  const items: PrvCompareStepItem[] = [];
  for (const item of itemsRaw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const status = String(row.status ?? "");
    if (!isCompareStepStatus(status)) continue;
    items.push({
      step_index: Number(row.step_index) || items.length + 1,
      status,
      reason: row.reason != null ? String(row.reason) : undefined,
      baseline_action: row.baseline_action != null ? String(row.baseline_action) : null,
      acceptance_action: row.acceptance_action != null ? String(row.acceptance_action) : null,
      baseline_target_label:
        row.baseline_target_label != null ? String(row.baseline_target_label) : null,
      acceptance_target_label:
        row.acceptance_target_label != null ? String(row.acceptance_target_label) : null,
      baseline_verify_status:
        row.baseline_verify_status != null ? String(row.baseline_verify_status) : null,
      acceptance_verify_status:
        row.acceptance_verify_status != null ? String(row.acceptance_verify_status) : null,
      visual_diff: typeof row.visual_diff === "number" ? row.visual_diff : null,
    });
  }
  return {
    baseline_run_id: String(data.baseline_run_id ?? data.prv_run_id ?? ""),
    acceptance_run_id: String(data.acceptance_run_id ?? ""),
    baseline_step_count: Number(data.baseline_step_count) || 0,
    acceptance_step_count: Number(data.acceptance_step_count) || 0,
    matched_count: Number(data.matched_count) || 0,
    pass_rate: Number(data.pass_rate) || 0,
    overall_status: String(data.overall_status ?? "failed"),
    items,
    visual_diff_threshold:
      typeof data.visual_diff_threshold === "number" ? data.visual_diff_threshold : undefined,
  };
}

function makeRunId(kind: PrvRunKind): string {
  const stamp = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${kind}_${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}_${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`;
}

export function PrvControlBar({
  sessionId,
  apiBase,
  apiToken,
  disabled = false,
  executeGuestJs,
  capturePage,
}: PrvControlBarProps) {
  const sid = sessionId.trim();
  const blocked = disabled || !sid;
  const [expanded, setExpanded] = useState(false);
  const [recorderState, setRecorderState] = useState<PrvRecorderState>("idle");
  const [runStatus, setRunStatus] = useState<PrvRunStatus | null>(null);
  const [stepCount, setStepCount] = useState(0);
  const [targetLabel, setTargetLabel] = useState("");
  const [targetIndex, setTargetIndex] = useState("0");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [latestNarration, setLatestNarration] = useState("");
  const [prvRunId, setPrvRunId] = useState("");
  const [acceptanceRunId, setAcceptanceRunId] = useState("");
  const [activeRunId, setActiveRunId] = useState("");
  const [lastVideoPath, setLastVideoPath] = useState("");
  const [lastReplayPath, setLastReplayPath] = useState("");
  const [historyRuns, setHistoryRuns] = useState<PrvRunListItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyScope, setHistoryScope] = useState<"session" | "all">("all");
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareReport, setCompareReport] = useState<PrvCompareReport | null>(null);
  const [compareHtmlPath, setCompareHtmlPath] = useState("");
  const [compareJsonPath, setCompareJsonPath] = useState("");

  const cfg = useMemo<PrvClientConfig>(
    () => ({ apiBase, apiToken }),
    [apiBase, apiToken],
  );

  const executeGuestJsRef = useRef(executeGuestJs);
  const capturePageRef = useRef(capturePage);
  executeGuestJsRef.current = executeGuestJs;
  capturePageRef.current = capturePage;

  const recorderRef = useRef<BrowserPrvRecorder | null>(null);
  if (!recorderRef.current) {
    recorderRef.current = createBrowserPrvRecorder({
      highlight: async (options: PrvHighlightOptions) => {
        await executeGuestJsRef.current(BROWSER_AGENT_INDEX_JS);
        const raw = await executeGuestJsRef.current(browserPrvHighlightJs(options));
        return parsePrvHighlightResult(raw);
      },
      captureFrame: async () => capturePageRef.current(),
      clearHighlight: async () => {
        await executeGuestJsRef.current(browserPrvClearHighlightJs());
      },
      isHumanTakeover: (id) => isBrowserHumanTakeover(id),
    });
  }
  const recorder = recorderRef.current;

  useEffect(() => {
    if (!sid) return;
    return subscribeFocusNarration(sid, (entry) => {
      setLatestNarration(entry.text);
    });
  }, [sid]);

  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      recorder.handleKeyDown(event.key, Date.now());
      setRecorderState(recorder.getState());
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expanded, recorder]);

  const refreshHistory = async () => {
    if (blocked) return;
    setHistoryLoading(true);
    try {
      const resp = await listPrvRuns(cfg);
      const runs = Array.isArray(resp?.runs) ? resp.runs : [];
      setHistoryRuns(runs);
      const currentSessionRuns = runs.filter((r) => r.session_id === sid);
      setHistoryScope((prev) => {
        if (prev === "session" && currentSessionRuns.length === 0 && runs.length > 0) {
          return "all";
        }
        return prev;
      });
      if (!prvRunId) {
        const latestPrv =
          currentSessionRuns.find((r) => r.kind === "prv") ??
          runs.find((r) => r.kind === "prv");
        if (latestPrv?.run_id) setPrvRunId(latestPrv.run_id);
      }
      if (!acceptanceRunId) {
        const latestAcc =
          currentSessionRuns.find((r) => r.kind === "acceptance") ??
          runs.find((r) => r.kind === "acceptance");
        if (latestAcc?.run_id) setAcceptanceRunId(latestAcc.run_id);
      }
    } catch {
      /* keep recording panel usable even if history fetch fails */
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => {
    if (!expanded || blocked) return;
    void refreshHistory();
  }, [expanded, blocked, sid, cfg]);

  const startRun = async (kind: PrvRunKind) => {
    if (blocked || busy) return;
    setBusy(true);
    setError("");
    try {
      const runId = makeRunId(kind);
      const title = kind === "prv" ? "需求 PRV" : "验收实录";
      const created = await createPrvRun(cfg, {
        session_id: sid,
        kind,
        title,
        run_id: runId,
        baseline_run_id: kind === "acceptance" ? prvRunId || null : null,
      });
      const resolvedId = created.manifest?.run_id || runId;
      recorder.start({
        runId: resolvedId,
        sessionId: sid,
        kind,
        title,
        baselineRunId: kind === "acceptance" ? prvRunId || null : null,
      });
      setActiveRunId(resolvedId);
      if (kind === "prv") setPrvRunId(resolvedId);
      else setAcceptanceRunId(resolvedId);
      setStepCount(0);
      setLastVideoPath("");
      setLastReplayPath("");
      setRecorderState(recorder.getState());
      setRunStatus("recording");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const recordCurrentStep = async () => {
    if (blocked || busy) return;
    if (recorderState !== "recording" || !activeRunId) {
      setError("请先点击「开始 PRV」或「开始验收」");
      return;
    }
    const label = targetLabel.trim() || `步骤 ${stepCount + 1}`;
    setBusy(true);
    setError("");
    try {
      const narration = getLatestFocusNarration(sid)?.text || latestNarration || "";
      const trimmedIndex = targetIndex.trim();
      const indexNum = trimmedIndex === "" ? NaN : Number(trimmedIndex);
      const recorded = await recorder.recordStep({
        action: "click",
        index: Number.isInteger(indexNum) && indexNum >= 0 ? indexNum : undefined,
        targetLabel: label,
        narration,
      });
      if (!recorded.ok) {
        setError(recorded.error);
        setRecorderState(recorder.getState());
        return;
      }
      const frames = recorder.exportPayload().frames;
      const lastFrame = frames[frames.length - 1];
      const frameB64 = typeof lastFrame?.data === "string" ? lastFrame.data : undefined;
      await appendPrvStep(cfg, activeRunId, {
        session_id: sid,
        action: recorded.step.action,
        target_label: recorded.step.target_label,
        selector_hint: recorded.step.selector_hint,
        bbox: recorded.step.bbox,
        narration: recorded.step.narration,
        caption: recorded.step.caption,
        verify_status: recorded.step.verify_status,
        generation_id: recorded.step.generation_id,
        duration_ms: recorded.step.duration_ms,
        frame_b64: frameB64,
      });
      setStepCount((prev) => prev + 1);
      setRecorderState(recorder.getState());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const stopAndCompose = async () => {
    if (blocked || busy || !activeRunId) return;
    if (stepCount <= 0) {
      setError("请先至少点击一次「记录步骤」，再停止并合成");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await recorder.stop();
      setRecorderState(recorder.getState());
      await stopPrvRun(cfg, activeRunId, sid);
      setRunStatus("stopped");
      const composed = await composePrvRun(cfg, activeRunId, {
        session_id: sid,
        prefer_ffmpeg: true,
      });
      const status = composed.manifest?.status ?? (composed.result?.degraded ? "degraded" : "composed");
      setRunStatus(status);
      setLastVideoPath(composed.result?.video_path ?? "");
      setLastReplayPath(composed.result?.replay_html_path ?? "");
      void refreshHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const openCompare = async () => {
    if (blocked || busy) return;
    if (!prvRunId || !acceptanceRunId) {
      setError("请先完成一条 PRV 与一条验收实录");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const prvItem = historyRuns.find((r) => r.run_id === prvRunId);
      const accItem = historyRuns.find((r) => r.run_id === acceptanceRunId);
      const compared = await comparePrvRuns(cfg, {
        prv_run_id: prvRunId,
        acceptance_run_id: acceptanceRunId,
        session_id:
          prvItem && accItem && prvItem.session_id !== accItem.session_id
            ? undefined
            : (prvItem?.session_id ?? sid),
      });
      const report = parseCompareReport(compared.report);
      if (!report) {
        setError("对比报告解析失败");
        return;
      }
      setCompareReport(report);
      setCompareHtmlPath(compared.compare_html_path ?? "");
      setCompareJsonPath(compared.compare_json_path ?? "");
      setCompareOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const collapse = () => {
    setExpanded(false);
    setCompareOpen(false);
  };

  if (!expanded) {
    return (
      <div className="pointer-events-none absolute bottom-3 right-3 z-20">
        <button
          type="button"
          aria-label="PRV"
          disabled={blocked}
          className="pointer-events-auto rounded-full border border-border-strong bg-surface-popover px-3 py-1 text-[12px] font-medium text-text-strong shadow-md transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
          onClick={() => {
            if (!blocked) setExpanded(true);
          }}
        >
          PRV
        </button>
      </div>
    );
  }

  const compareHtmlUrl = acceptanceRunId
    ? prvArtifactUrl(apiBase, acceptanceRunId, "compare_html")
    : undefined;

  const displayStatusText =
    runStatus === "composed" || runStatus === "degraded"
      ? runStatusLabel(runStatus)
      : recorderStateLabel(recorderState);

  const workflowHint = (() => {
    if (runStatus === "composed" || runStatus === "degraded") {
      return `已完成合成（共 ${stepCount} 步），可直接打开视频或离线回放页，或点「开始验收」录制对照实录。`;
    }
    if (recorderState === "recording" && stepCount === 0) {
      return "第 2 步：在页面上操作后点「记录步骤」抓拍当前画面（标签可留空自动命名），至少录 1 步后再点「停止并合成」。";
    }
    if (recorderState === "recording") {
      return `已录 ${stepCount} 步：可继续在页面操作并点「记录步骤」，全部录完后点「停止并合成」。`;
    }
    if (recorderState === "paused_takeover") {
      return "已暂停录制（人工接管中）：点「继续录制」恢复，或点「停止并合成」结束。";
    }
    return "第 1 步：点「开始 PRV」启动录制 → 操作页面并点「记录步骤」→ 最后点「停止并合成」。";
  })();

  const openLocalFile = async (filePath: string) => {
    if (!filePath) return;
    setError("");
    const api = window.agenticxDesktop;
    if (api?.shellOpenPath) {
      const res = await api.shellOpenPath(filePath);
      if (res && !res.ok && res.error) {
        setError(`打开失败：${res.error}`);
      }
      return;
    }
    setError("当前环境不支持直接打开本地文件");
  };

  const revealLocalFile = async (filePath: string) => {
    if (!filePath) return;
    setError("");
    const api = window.agenticxDesktop;
    if (api?.shellShowItemInFolder) {
      const res = await api.shellShowItemInFolder(filePath);
      if (res && !res.ok && res.error) {
        setError(`定位文件失败：${res.error}`);
      }
    }
  };

  return (
    <div className="relative z-20 w-full shrink-0 border-t border-border bg-surface-popover px-3 py-2.5 text-text-strong shadow-[0_-6px_20px_rgba(0,0,0,0.08)]">
      <div className="mx-auto w-full max-w-2xl">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <div className="text-[12px] font-medium text-text-strong">PRV 录制</div>
          <div className="flex items-center gap-1.5 text-[11px] text-text-muted">
            <span className="rounded-full border border-border bg-surface-card-solid px-2 py-0.5 text-text-strong">
              {displayStatusText}
            </span>
            <span className="rounded-full border border-border bg-surface-card-solid px-2 py-0.5">
              已录 {stepCount} 步
            </span>
          </div>
        </div>
        <div className="mb-2 text-[11px] text-text-muted">{workflowHint}</div>
        {latestNarration ? (
          <div className="mb-2 rounded-md border border-border bg-surface-card-solid px-2.5 py-1 text-[11px] text-text-muted">
            旁白：{latestNarration}
          </div>
        ) : null}
        <div className="mb-2.5 grid grid-cols-2 gap-2">
          <label className="text-[11px] text-text-muted">
            目标标签（可选）
            <input
              aria-label="目标标签"
              placeholder="留空自动命名为「步骤 N」"
              className="mt-1 h-8 w-full rounded-md border border-border bg-surface-card-solid px-2 text-[12px] text-text-strong outline-none focus:border-[var(--ui-btn-primary-border,#3b82f6)]"
              value={targetLabel}
              onChange={(event) => setTargetLabel(event.target.value)}
            />
          </label>
          <label className="text-[11px] text-text-muted">
            元素索引（可选）
            <input
              aria-label="元素索引"
              placeholder="从 0 开始，如 0"
              className="mt-1 h-8 w-full rounded-md border border-border bg-surface-card-solid px-2 text-[12px] text-text-strong outline-none focus:border-[var(--ui-btn-primary-border,#3b82f6)]"
              value={targetIndex}
              onChange={(event) => setTargetIndex(event.target.value)}
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="h-8 rounded-md border border-border bg-surface-card-solid px-2.5 text-[12px] text-text-strong transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
              onClick={() => void startRun("prv")}
              disabled={busy || blocked}
            >
              开始 PRV
            </button>
            <button
              type="button"
              className="h-8 rounded-md border border-border bg-surface-card-solid px-2.5 text-[12px] text-text-strong transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
              onClick={() => void startRun("acceptance")}
              disabled={busy || blocked}
            >
              开始验收
            </button>
            <button
              type="button"
              className="h-8 rounded-md border border-border bg-surface-card-solid px-2.5 text-[12px] font-medium text-text-strong transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
              onClick={() => void recordCurrentStep()}
              disabled={busy || blocked || recorderState !== "recording"}
            >
              记录步骤
            </button>
            {recorderState === "paused_takeover" ? (
              <button
                type="button"
                className="h-8 rounded-md border border-border bg-surface-card-solid px-2.5 text-[12px] text-text-strong transition-colors hover:bg-surface-hover"
                onClick={() => {
                  recorder.resume();
                  setRecorderState(recorder.getState());
                }}
              >
                继续录制
              </button>
            ) : null}
            <button
              type="button"
              className="h-8 rounded-md border border-border bg-surface-card-solid px-2.5 text-[12px] text-text-strong transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
              onClick={() => void openCompare()}
              disabled={busy || blocked || !prvRunId || !acceptanceRunId}
            >
              打开并排对比
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="h-8 rounded-lg border border-border bg-surface-card-solid px-3 text-[12px] text-text-strong transition-colors hover:bg-surface-hover"
              onClick={collapse}
            >
              收起
            </button>
            <button
              type="button"
              className="h-8 rounded-lg bg-[var(--ui-btn-primary-bg)] px-3 text-[12px] text-[var(--ui-btn-primary-fg,#fff)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
              onClick={() => void stopAndCompose()}
              disabled={busy || blocked || !activeRunId || stepCount <= 0}
            >
              停止并合成
            </button>
          </div>
        </div>
        {(lastVideoPath || lastReplayPath) && (runStatus === "composed" || runStatus === "degraded") ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-card-solid px-2.5 py-1.5 text-[11px] text-text-muted">
            <span className="font-medium text-text-strong">产物已生成：</span>
            {lastVideoPath ? (
              <button
                type="button"
                className="text-text-strong underline hover:opacity-80"
                onClick={() => void openLocalFile(lastVideoPath)}
              >
                打开 MP4 视频
              </button>
            ) : null}
            {lastReplayPath ? (
              <button
                type="button"
                className="text-text-strong underline hover:opacity-80"
                onClick={() => void openLocalFile(lastReplayPath)}
              >
                打开离线回放页
              </button>
            ) : null}
            <button
              type="button"
              className="text-text-strong underline hover:opacity-80"
              onClick={() => void revealLocalFile(lastVideoPath || lastReplayPath)}
            >
              在文件夹中显示
            </button>
            <span className="truncate text-text-faint">{lastVideoPath || lastReplayPath}</span>
          </div>
        ) : null}
        {error ? <div className="mt-2 text-[11px] text-status-error">{error}</div> : null}
        <div className="mt-2.5 border-t border-border pt-2">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-text-muted">
            <span className="font-medium text-text-strong">
              历史记录（{historyScope === "session" ? historyRuns.filter((r) => r.session_id === sid).length : historyRuns.length}）
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className={`rounded px-1.5 py-0.5 ${historyScope === "session" ? "bg-surface-hover text-text-strong font-medium" : "hover:bg-surface-hover"}`}
                onClick={() => setHistoryScope("session")}
              >
                当前会话
              </button>
              <button
                type="button"
                className={`rounded px-1.5 py-0.5 ${historyScope === "all" ? "bg-surface-hover text-text-strong font-medium" : "hover:bg-surface-hover"}`}
                onClick={() => setHistoryScope("all")}
              >
                全部
              </button>
              <button
                type="button"
                className="rounded px-1.5 py-0.5 hover:bg-surface-hover"
                onClick={() => void refreshHistory()}
                disabled={historyLoading}
              >
                {historyLoading ? "刷新中…" : "刷新"}
              </button>
            </div>
          </div>
          {(() => {
            const visibleRuns =
              historyScope === "session"
                ? historyRuns.filter((r) => r.session_id === sid)
                : historyRuns;
            if (visibleRuns.length === 0) {
              return (
                <div className="text-[11px] text-text-faint">
                  {historyLoading ? "正在加载历史 PRV…" : "暂无已保存记录"}
                </div>
              );
            }
            return (
              <ul className="max-h-32 space-y-1 overflow-y-auto pr-0.5">
                {visibleRuns.slice(0, 12).map((item) => {
                  const isPrvSelected = item.kind === "prv" && item.run_id === prvRunId;
                  const isAccSelected = item.kind === "acceptance" && item.run_id === acceptanceRunId;
                  return (
                    <li
                      key={`${item.session_id}:${item.run_id}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface-card-solid px-2 py-1 text-[11px]"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-[10px] font-medium text-text-strong">
                          {item.kind === "prv" ? "PRV" : "验收"}
                        </span>
                        <span className="truncate font-medium text-text-strong" title={item.run_id}>
                          {item.title || item.run_id}
                        </span>
                        <span className="shrink-0 text-text-faint">
                          {item.step_count}步 · {runStatusLabel(item.status)}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-text-muted">
                        {item.video_path ? (
                          <button
                            type="button"
                            className="text-text-strong underline hover:opacity-80"
                            onClick={() => void openLocalFile(item.video_path || "")}
                          >
                            视频
                          </button>
                        ) : null}
                        {item.replay_html_path ? (
                          <button
                            type="button"
                            className="text-text-strong underline hover:opacity-80"
                            onClick={() => void openLocalFile(item.replay_html_path || "")}
                          >
                            回放
                          </button>
                        ) : null}
                        {item.run_dir ? (
                          <button
                            type="button"
                            className="hover:text-text-strong"
                            onClick={() => void revealLocalFile(item.video_path || item.replay_html_path || item.run_dir || "")}
                          >
                            文件夹
                          </button>
                        ) : null}
                        {item.kind === "prv" ? (
                          <button
                            type="button"
                            className={isPrvSelected ? "font-medium text-text-strong" : "hover:text-text-strong"}
                            onClick={() => setPrvRunId(item.run_id)}
                          >
                            {isPrvSelected ? "已选基准" : "设为基准"}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={isAccSelected ? "font-medium text-text-strong" : "hover:text-text-strong"}
                            onClick={() => setAcceptanceRunId(item.run_id)}
                          >
                            {isAccSelected ? "已选验收" : "选为验收"}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            );
          })()}
        </div>
      </div>
      <PrvCompareDrawer
        open={compareOpen}
        report={compareReport}
        compareHtmlUrl={compareHtmlUrl}
        compareHtmlPath={compareHtmlPath}
        compareJsonPath={compareJsonPath}
        onClose={() => setCompareOpen(false)}
      />
    </div>
  );
}
