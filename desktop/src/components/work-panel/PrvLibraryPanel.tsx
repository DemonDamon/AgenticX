import { Clapperboard, FolderOpen, GitCompare, Pencil, Play, RefreshCw, Search, Trash2, Video } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  comparePrvRuns,
  deletePrvRun,
  listPrvRuns,
  prvArtifactUrl,
  renamePrvRun,
  type PrvClientConfig,
  type PrvRunListItem,
} from "./browser-prv-client";
import type { PrvRunStatus } from "./browser-prv-recorder";
import {
  PrvCompareDrawer,
  type CompareStepStatus,
  type PrvCompareReport,
  type PrvCompareStepItem,
} from "./PrvCompareDrawer";

export type PrvLibraryPanelProps = {
  sessionId: string;
  apiBase: string;
  apiToken: string;
  onOpenBrowserToRecord: () => void;
};

type FilterMode = "all" | "session" | "prv" | "acceptance";

type VersionSeriesGroup = {
  key: string;
  title: string;
  runs: PrvRunListItem[];
};

function assertNever(value: never): never {
  throw new Error(`unexpected prv library union value: ${String(value)}`);
}

function statusLabel(status: PrvRunStatus): string {
  switch (status) {
    case "recording":
      return "录制中";
    case "stopped":
      return "已停止";
    case "composed":
      return "已合成";
    case "degraded":
      return "已降级";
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

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function groupPrvRunsIntoSeries(runs: PrvRunListItem[]): VersionSeriesGroup[] {
  const byRunId = new Map<string, PrvRunListItem>();
  for (const run of runs) byRunId.set(run.run_id, run);

  const buckets = new Map<string, VersionSeriesGroup>();
  for (const run of runs) {
    const baseline = run.baseline_run_id ? byRunId.get(run.baseline_run_id) : undefined;
    const rawTitle = (baseline?.title || run.title || "").trim();
    const seriesTitle = rawTitle || (run.kind === "prv" ? "需求 PRV" : "验收实录");
    const key = seriesTitle.toLowerCase();
    const existing = buckets.get(key);
    if (existing) {
      existing.runs.push(run);
    } else {
      buckets.set(key, { key, title: seriesTitle, runs: [run] });
    }
  }
  const groups = Array.from(buckets.values());
  for (const group of groups) {
    group.runs.sort((a, b) => b.created_at_ms - a.created_at_ms);
  }
  groups.sort(
    (a, b) => (b.runs[0]?.created_at_ms ?? 0) - (a.runs[0]?.created_at_ms ?? 0),
  );
  return groups;
}

export function PrvLibraryPanel({
  sessionId,
  apiBase,
  apiToken,
  onOpenBrowserToRecord,
}: PrvLibraryPanelProps) {
  const sid = sessionId.trim();
  const cfg = useMemo<PrvClientConfig>(() => ({ apiBase, apiToken }), [apiBase, apiToken]);

  const [runs, setRuns] = useState<PrvRunListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [baselineId, setBaselineId] = useState("");
  const [targetId, setTargetId] = useState("");

  const [editingRunId, setEditingRunId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const [compareOpen, setCompareOpen] = useState(false);
  const [compareReport, setCompareReport] = useState<PrvCompareReport | null>(null);
  const [compareHtmlPath, setCompareHtmlPath] = useState("");
  const [compareJsonPath, setCompareJsonPath] = useState("");

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const resp = await listPrvRuns(cfg);
      const list = Array.isArray(resp?.runs) ? resp.runs : [];
      setRuns(list);
      setBaselineId((prev) => {
        if (prev && list.some((r) => r.run_id === prev)) return prev;
        return list.find((r) => r.kind === "prv")?.run_id ?? list[0]?.run_id ?? "";
      });
      setTargetId((prev) => {
        if (prev && list.some((r) => r.run_id === prev)) return prev;
        const acc = list.find((r) => r.kind === "acceptance");
        if (acc) return acc.run_id;
        return list.length >= 2 ? list[1].run_id : "";
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cfg]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const filteredRuns = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return runs.filter((item) => {
      switch (filterMode) {
        case "all":
          break;
        case "session":
          if (item.session_id !== sid) return false;
          break;
        case "prv":
          if (item.kind !== "prv") return false;
          break;
        case "acceptance":
          if (item.kind !== "acceptance") return false;
          break;
        default:
          return assertNever(filterMode);
      }
      if (!q) return true;
      return (
        item.run_id.toLowerCase().includes(q) ||
        (item.title || "").toLowerCase().includes(q) ||
        item.session_id.toLowerCase().includes(q)
      );
    });
  }, [runs, filterMode, searchQuery, sid]);

  const seriesGroups = useMemo(() => groupPrvRunsIntoSeries(filteredRuns), [filteredRuns]);

  const openLocalFile = async (filePath: string) => {
    if (!filePath) return;
    setError("");
    const api = window.agenticxDesktop;
    if (api?.shellOpenPath) {
      const res = await api.shellOpenPath(filePath);
      if (res && !res.ok && res.error) setError(`打开失败：${res.error}`);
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
      if (res && !res.ok && res.error) setError(`定位失败：${res.error}`);
    }
  };

  const commitRename = async (item: PrvRunListItem) => {
    const nextTitle = editingTitle.trim();
    if (!nextTitle) {
      setError("标题不能为空");
      return;
    }
    setBusyAction(true);
    setError("");
    try {
      await renamePrvRun(cfg, item.run_id, {
        session_id: item.session_id,
        title: nextTitle,
      });
      setEditingRunId(null);
      setEditingTitle("");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const confirmDelete = async (item: PrvRunListItem) => {
    setBusyAction(true);
    setError("");
    try {
      await deletePrvRun(cfg, item.run_id, item.session_id);
      setPendingDeleteId(null);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const runVersionCompare = async () => {
    if (!baselineId || !targetId || baselineId === targetId) {
      setError("请选择两个不同的版本进行并排对比");
      return;
    }
    setBusyAction(true);
    setError("");
    try {
      const compared = await comparePrvRuns(cfg, {
        prv_run_id: baselineId,
        acceptance_run_id: targetId,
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
      setBusyAction(false);
    }
  };

  const compareHtmlUrl = targetId
    ? prvArtifactUrl(apiBase, targetId, "compare_html")
    : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent text-text-strong">
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Clapperboard className="h-4 w-4 text-text-muted" strokeWidth={1.8} />
          <h2 className="text-[13px] font-medium text-text-strong">PRV 视频与版本管理</h2>
          <span className="rounded-full border border-border bg-surface-card-solid px-2 py-0.5 text-[11px] text-text-muted">
            共 {runs.length} 个版本
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-card-solid px-2.5 text-[12px] text-text-strong transition-colors hover:bg-surface-hover"
            onClick={() => void reload()}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} strokeWidth={1.8} />
            刷新
          </button>
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--ui-btn-primary-bg)] px-3 text-[12px] text-[var(--ui-btn-primary-fg,#fff)] transition-opacity hover:opacity-90"
            onClick={onOpenBrowserToRecord}
          >
            <Video className="h-3.5 w-3.5" strokeWidth={1.8} />
            去浏览器录制
          </button>
        </div>
      </div>

      {/* Filter & search bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <div className="flex items-center gap-1 text-[12px]">
          {(
            [
              ["all", "全部"],
              ["session", "当前会话"],
              ["prv", "仅 PRV 基准"],
              ["acceptance", "仅验收实录"],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className={`h-7 rounded-md px-2.5 transition-colors ${
                filterMode === mode
                  ? "bg-surface-card-strong font-medium text-text-strong"
                  : "text-text-muted hover:bg-surface-hover hover:text-text-strong"
              }`}
              onClick={() => setFilterMode(mode)}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-text-faint" />
          <input
            aria-label="搜索 PRV 版本"
            placeholder="按标题或 ID 搜索…"
            className="h-8 w-48 rounded-md border border-border bg-surface-card-solid pl-8 pr-2.5 text-[12px] text-text-strong outline-none focus:border-[var(--ui-btn-primary-border,#3b82f6)]"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </label>
      </div>

      {/* Compare bar */}
      {runs.length >= 2 ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-card px-4 py-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-2 text-text-muted">
            <span>
              基准：<strong className="text-text-strong">{baselineId || "未选"}</strong>
            </span>
            <span>→</span>
            <span>
              对照：<strong className="text-text-strong">{targetId || "未选"}</strong>
            </span>
          </div>
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-surface-card-solid px-2.5 text-[12px] text-text-strong transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
            disabled={busyAction || !baselineId || !targetId || baselineId === targetId}
            onClick={() => void runVersionCompare()}
          >
            <GitCompare className="h-3.5 w-3.5" strokeWidth={1.8} />
            并排对比所选版本
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="shrink-0 border-b border-border px-4 py-2 text-[12px] text-status-error">
          {error}
        </div>
      ) : null}

      {/* Version series list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {seriesGroups.length === 0 ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-2 text-center text-text-muted">
            <Clapperboard className="h-8 w-8 text-text-faint" strokeWidth={1.4} />
            <div className="text-[13px] text-text-strong">
              {loading ? "正在加载 PRV 版本…" : "暂无 PRV 录制版本"}
            </div>
            <p className="max-w-xs text-[12px] text-text-muted">
              点击右上角「去浏览器录制」，在浏览器右下角展开 PRV 控制条即可录制需求视频与验收实录。
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {seriesGroups.map((group) => (
              <section
                key={group.key}
                className="overflow-hidden rounded-xl border border-border bg-surface-popover shadow-sm"
              >
                <div className="flex items-center justify-between border-b border-border bg-surface-card px-3.5 py-2">
                  <div className="text-[12px] font-medium text-text-strong">{group.title}</div>
                  <div className="text-[11px] text-text-muted">{group.runs.length} 个版本</div>
                </div>
                <ul className="divide-y divide-border">
                  {group.runs.map((item, idx) => {
                    const versionNum = item.version ?? group.runs.length - idx;
                    const isEditing = editingRunId === item.run_id;
                    const isConfirmingDelete = pendingDeleteId === item.run_id;
                    const isBaseline = baselineId === item.run_id;
                    const isTarget = targetId === item.run_id;
                    return (
                      <li
                        key={`${item.session_id}:${item.run_id}`}
                        className="flex flex-col gap-2 px-3.5 py-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="shrink-0 rounded-full border border-border bg-surface-card-solid px-2 py-0.5 font-mono text-[11px] font-semibold text-text-strong">
                              v{versionNum}
                            </span>
                            <span className="shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-[11px] text-text-strong">
                              {item.kind === "prv" ? "PRV 基准" : "验收实录"}
                            </span>
                            {isEditing ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  aria-label="编辑版本标题"
                                  className="h-7 w-44 rounded-md border border-border bg-surface-card-solid px-2 text-[12px] text-text-strong outline-none focus:border-[var(--ui-btn-primary-border,#3b82f6)]"
                                  value={editingTitle}
                                  onChange={(e) => setEditingTitle(e.target.value)}
                                />
                                <button
                                  type="button"
                                  className="h-7 rounded-md border border-border bg-surface-card-solid px-2 text-[11px] text-text-strong hover:bg-surface-hover"
                                  onClick={() => {
                                    setEditingRunId(null);
                                    setEditingTitle("");
                                  }}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  className="h-7 rounded-md bg-[var(--ui-btn-primary-bg)] px-2 text-[11px] text-[var(--ui-btn-primary-fg,#fff)]"
                                  disabled={busyAction}
                                  onClick={() => void commitRename(item)}
                                >
                                  保存
                                </button>
                              </div>
                            ) : (
                              <span className="truncate text-[12px] font-medium text-text-strong">
                                {item.title || item.run_id}
                              </span>
                            )}
                            <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[10px] text-text-muted">
                              {statusLabel(item.status)} · {item.step_count} 步
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-[11px] text-text-faint">
                            {formatTime(item.created_at_ms)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <div className="flex min-w-0 items-center gap-2 text-text-faint">
                            <span className="truncate font-mono">{item.run_id}</span>
                            {item.baseline_run_id ? (
                              <span className="truncate">基线：{item.baseline_run_id}</span>
                            ) : null}
                          </div>

                          {isConfirmingDelete ? (
                            <div className="flex items-center gap-1.5">
                              <span className="text-status-error">确认删除该版本？</span>
                              <button
                                type="button"
                                className="h-7 rounded-md border border-border bg-surface-card-solid px-2 text-[11px] text-text-strong hover:bg-surface-hover"
                                onClick={() => setPendingDeleteId(null)}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                className="h-7 rounded-md bg-status-error px-2 text-[11px] text-white"
                                disabled={busyAction}
                                onClick={() => void confirmDelete(item)}
                              >
                                确认删除
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {item.video_path ? (
                                <button
                                  type="button"
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface-card-solid px-2 text-text-strong hover:bg-surface-hover"
                                  onClick={() => void openLocalFile(item.video_path || "")}
                                >
                                  <Play className="h-3 w-3" />
                                  播放 MP4
                                </button>
                              ) : null}
                              {item.replay_html_path ? (
                                <button
                                  type="button"
                                  className="h-7 rounded-md border border-border bg-surface-card-solid px-2 text-text-strong hover:bg-surface-hover"
                                  onClick={() => void openLocalFile(item.replay_html_path || "")}
                                >
                                  离线回放
                                </button>
                              ) : null}
                              {item.run_dir ? (
                                <button
                                  type="button"
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface-card-solid px-2 text-text-muted hover:bg-surface-hover hover:text-text-strong"
                                  onClick={() =>
                                    void revealLocalFile(
                                      item.video_path || item.replay_html_path || item.run_dir || "",
                                    )
                                  }
                                >
                                  <FolderOpen className="h-3 w-3" />
                                  文件夹
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className={`h-7 rounded-md border px-2 ${
                                  isBaseline
                                    ? "border-[var(--ui-btn-primary-border,#3b82f6)] bg-surface-card-strong font-medium text-text-strong"
                                    : "border-border bg-surface-card-solid text-text-muted hover:bg-surface-hover hover:text-text-strong"
                                }`}
                                onClick={() => setBaselineId(item.run_id)}
                              >
                                {isBaseline ? "已选基准" : "设为基准"}
                              </button>
                              <button
                                type="button"
                                className={`h-7 rounded-md border px-2 ${
                                  isTarget
                                    ? "border-[var(--ui-btn-primary-border,#3b82f6)] bg-surface-card-strong font-medium text-text-strong"
                                    : "border-border bg-surface-card-solid text-text-muted hover:bg-surface-hover hover:text-text-strong"
                                }`}
                                onClick={() => setTargetId(item.run_id)}
                              >
                                {isTarget ? "已选对照" : "设为对照"}
                              </button>
                              <button
                                type="button"
                                aria-label={`重命名 ${item.run_id}`}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface-card-solid px-2 text-text-muted hover:bg-surface-hover hover:text-text-strong"
                                onClick={() => {
                                  setEditingRunId(item.run_id);
                                  setEditingTitle(item.title || item.run_id);
                                }}
                              >
                                <Pencil className="h-3 w-3" />
                                重命名
                              </button>
                              <button
                                type="button"
                                aria-label={`删除 ${item.run_id}`}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface-card-solid px-2 text-text-muted hover:bg-surface-hover hover:text-status-error"
                                onClick={() => setPendingDeleteId(item.run_id)}
                              >
                                <Trash2 className="h-3 w-3" />
                                删除
                              </button>
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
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
