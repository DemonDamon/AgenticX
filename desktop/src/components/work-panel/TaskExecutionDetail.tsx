/**
 * 右侧工作台任务执行详情：全高独立任务 Tab 视图（FR-3）。
 *
 * 真实拉取会话消息、task-bundle（真实工具观测 + 任务空间文件）与图运行，
 * 呈现来源标、指令气泡、可折叠 Agent Loop 步骤、Markdown 正文、右侧「文件」
 * 抽屉与底部直接追问输入框；运行中每 3 秒静默轮询刷新。
 *
 * Author: Damon Li
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CornerUpLeft,
  ExternalLink,
  FileText,
  FolderTree,
  Search,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChatImAvatar } from "../messages/ImBubble";
import {
  extractTaskTranscript,
  formatTaskElapsed,
  formatTaskStatusLabel,
  resolveTaskSenderLabel,
  type TaskBundleFile,
  type TaskDetailRef,
  type TaskDetailStatus,
  type TaskTranscript,
} from "../../utils/task-detail";

export type TaskExecutionDetailProps = {
  taskRef: TaskDetailRef;
  fallbackEvidence: string[];
  artifactPaths: string[];
  apiBase: string;
  apiToken: string;
  onBack?: () => void;
  onClose?: () => void;
  mode?: "tab" | "inline";
  onQuoteTask?: (ref: TaskDetailRef) => void;
  onContinueTaskSession?: (ref: TaskDetailRef) => void;
  onOpenWorkItems?: () => void;
  onOpenArtifact?: (path: string) => void;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ownerDisplayLabel(ref: TaskDetailRef): string {
  const name = (ref.ownerName || "").trim();
  if (name) return name;
  const id = (ref.ownerId || "").trim();
  if (id && !UUID_RE.test(id)) return id;
  return "专家";
}

function statusDotClass(status: TaskDetailStatus): string {
  switch (status) {
    case "in_progress":
      return "bg-sky-500";
    case "review":
      return "bg-amber-500";
    case "done":
      return "bg-emerald-500";
    case "stopped":
      return "bg-rose-500";
    default: {
      const exhaustive: never = status;
      void exhaustive;
      return "bg-text-faint";
    }
  }
}

function formatTime(ts: number | undefined): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return "";
  return new Date(ts).toLocaleString();
}

function artifactFileName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

function formatStepElapsed(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return "";
  if (elapsedMs < 1000) return `${Math.round(elapsedMs)}ms`;
  return `${(elapsedMs / 1000).toFixed(1)}s`;
}

function formatFileSize(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "";
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function messagesFromBody(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) {
    return body.filter(
      (m): m is Record<string, unknown> => !!m && typeof m === "object" && !Array.isArray(m),
    );
  }
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    const list = record.messages ?? record.items ?? record.rows;
    if (Array.isArray(list)) {
      return list.filter(
        (m): m is Record<string, unknown> => !!m && typeof m === "object" && !Array.isArray(m),
      );
    }
  }
  return [];
}

type TaskBundleData = {
  observations: Record<string, unknown>[];
  files: TaskBundleFile[];
  executionState: string;
};

const EMPTY_BUNDLE: TaskBundleData = { observations: [], files: [], executionState: "" };

function strField(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value) return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function numField(record: Record<string, unknown>, keys: string[]): number {
  for (const key of keys) {
    const value = record[key];
    const n = typeof value === "number" ? value : Number(value);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function bundleFromBody(body: unknown): TaskBundleData {
  if (!body || typeof body !== "object" || Array.isArray(body)) return EMPTY_BUNDLE;
  const record = body as Record<string, unknown>;
  const observations = Array.isArray(record.observations)
    ? record.observations.filter(
        (item): item is Record<string, unknown> =>
          !!item && typeof item === "object" && !Array.isArray(item),
      )
    : [];
  const rawFiles = Array.isArray(record.files) ? record.files : [];
  const files: TaskBundleFile[] = [];
  for (const item of rawFiles) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const path = strField(row, ["path", "absolute_path", "absolutePath"]);
    if (!path) continue;
    const name = strField(row, ["name"]) || artifactFileName(path);
    files.push({
      name,
      path,
      relativePath: strField(row, ["relative_path", "relativePath"]) || name,
      size: numField(row, ["size"]),
      modifiedAt: numField(row, ["modified_at", "modifiedAt"]),
      isDir: row.is_dir === true || row.isDir === true,
    });
  }
  return {
    observations,
    files,
    executionState: strField(record, ["execution_state", "executionState"]),
  };
}

/** task-bundle 的 execution_state → 任务状态；idle/未知返回 null（沿用任务引用状态）。 */
function normalizeBundleStatus(executionState: string): TaskDetailStatus | null {
  switch (executionState.trim().toLowerCase()) {
    case "running":
    case "in_progress":
      return "in_progress";
    case "interrupted":
    case "failed":
    case "stopped":
    case "error":
      return "stopped";
    case "completed":
    case "done":
    case "succeeded":
      return "done";
    default:
      return null;
  }
}

const iconBtnClass =
  "rounded-md p-1.5 text-text-subtle transition hover:bg-surface-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-50";

export function TaskExecutionDetail({
  taskRef,
  fallbackEvidence,
  artifactPaths,
  apiBase,
  apiToken,
  onBack,
  onClose,
  mode = "tab",
  onQuoteTask,
  onContinueTaskSession,
  onOpenWorkItems,
  onOpenArtifact,
}: TaskExecutionDetailProps) {
  const { t } = useTranslation("workspace");
  const [transcript, setTranscript] = useState<TaskTranscript | null>(null);
  const [bundleFiles, setBundleFiles] = useState<TaskBundleFile[]>([]);
  const [bundleStatus, setBundleStatus] = useState<TaskDetailStatus | null>(null);
  const [forcedInProgress, setForcedInProgress] = useState(false);
  const [loading, setLoading] = useState(false);
  const [instructionExpanded, setInstructionExpanded] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [fileQuery, setFileQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [refreshNonce, setRefreshNonce] = useState(0);

  const taskRefRef = useRef(taskRef);
  taskRefRef.current = taskRef;
  const fallbackEvidenceRef = useRef(fallbackEvidence);
  fallbackEvidenceRef.current = fallbackEvidence;
  const forcedInProgressRef = useRef(false);
  forcedInProgressRef.current = forcedInProgress;

  const sessionId = taskRef.sessionId;
  const refId = taskRef.id;
  const refSource = taskRef.source;
  const refTitle = taskRef.title;
  const refOwnerId = taskRef.ownerId;
  const refOwnerName = taskRef.ownerName;

  const effectiveStatus: TaskDetailStatus = forcedInProgress
    ? "in_progress"
    : (bundleStatus ?? taskRef.status);

  useEffect(() => {
    setInstructionExpanded(false);
    setStepsOpen(false);
    setFilesOpen(false);
    setFileQuery("");
    setDraft("");
    setSendError("");
    setTranscript(null);
    setBundleFiles([]);
    setBundleStatus(null);
    setForcedInProgress(false);
  }, [refId, sessionId, refSource]);

  const loadTaskData = useCallback(
    async (signal: AbortSignal) => {
      if (!sessionId || !apiBase) return;
      const refForFetch: TaskDetailRef = {
        ...taskRefRef.current,
        id: refId,
        source: refSource,
        title: refTitle,
        ownerId: refOwnerId,
        ownerName: refOwnerName,
        sessionId,
      };
      const headers: Record<string, string> = {};
      if (apiToken) headers["x-agx-desktop-token"] = apiToken;
      const messagesPromise = fetch(
        `${apiBase}/api/session/messages?session_id=${encodeURIComponent(sessionId)}`,
        { headers, signal },
      )
        .then(async (resp) => (resp.ok ? messagesFromBody(await resp.json()) : []))
        .catch(() => [] as Record<string, unknown>[]);
      const bundlePromise = fetch(
        `${apiBase}/api/sessions/${encodeURIComponent(sessionId)}/task-bundle`,
        { headers, signal },
      )
        .then(async (resp) => (resp.ok ? bundleFromBody(await resp.json()) : EMPTY_BUNDLE))
        .catch(() => EMPTY_BUNDLE);
      const graphPromise =
        refSource === "graph_run" && refId
          ? fetch(`${apiBase}/api/graph/runs/${encodeURIComponent(refId)}`, { headers, signal })
              .then(async (resp) => {
                if (!resp.ok) return null;
                const body: unknown = await resp.json();
                return body && typeof body === "object" && !Array.isArray(body)
                  ? (body as Record<string, unknown>)
                  : null;
              })
              .catch(() => null)
          : Promise.resolve(null);
      const [messages, graphRun, bundle] = await Promise.all([
        messagesPromise,
        graphPromise,
        bundlePromise,
      ]);
      if (signal.aborted) return;
      const nextTranscript = extractTaskTranscript({
        messages,
        ref: refForFetch,
        graphRun,
        fallbackEvidence: fallbackEvidenceRef.current,
        observations: bundle.observations,
      });
      setTranscript(nextTranscript);
      setBundleFiles(bundle.files);
      let nextStatus = normalizeBundleStatus(bundle.executionState);
      if (!nextStatus && forcedInProgressRef.current && nextTranscript.deliverable) {
        // 追问后会话回到 idle 且已有产出：视为本轮已完成，停止轮询。
        nextStatus = "done";
      }
      setBundleStatus(nextStatus);
      if (nextStatus === "done" || nextStatus === "stopped") {
        setForcedInProgress(false);
      }
    },
    [apiBase, apiToken, refId, refOwnerId, refOwnerName, refSource, refTitle, sessionId],
  );

  useEffect(() => {
    if (!sessionId || !apiBase) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    void loadTaskData(signal).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [apiBase, loadTaskData, refreshNonce, sessionId]);

  // 运行中每 3 秒静默刷新消息与 task-bundle，让 Agent Loop 实时推进可见。
  useEffect(() => {
    if (effectiveStatus !== "in_progress" || !sessionId || !apiBase) return;
    const timer = window.setInterval(() => {
      const controller = new AbortController();
      void loadTaskData(controller.signal);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [apiBase, effectiveStatus, loadTaskData, sessionId]);

  const snapshot = useMemo(
    () =>
      extractTaskTranscript({
        messages: [],
        ref: taskRef,
        graphRun: null,
        fallbackEvidence,
      }),
    [taskRef, fallbackEvidence],
  );
  const shown = transcript ?? snapshot;
  const ownerLabel = ownerDisplayLabel(taskRef);
  const sender = resolveTaskSenderLabel(taskRef);
  const statusLabel = formatTaskStatusLabel(effectiveStatus);
  const elapsedLabel = formatTaskElapsed(shown.elapsedMs);
  const instructionTime = formatTime(shown.instructionAt);
  const instructionTooLong =
    shown.instruction.length > 160 || shown.instruction.split("\n").length > 4;
  const stepsCount =
    shown.observationSteps.length > 0 ? shown.observationSteps.length : shown.steps.length;
  const showStepsBar = shown.elapsedMs > 0 || stepsCount > 0;

  const mergedFiles = useMemo<TaskBundleFile[]>(() => {
    const byPath = new Map<string, TaskBundleFile>();
    for (const file of bundleFiles) {
      if (file.path && !byPath.has(file.path)) byPath.set(file.path, file);
    }
    for (const path of [...artifactPaths, ...taskRef.artifactPaths]) {
      if (path && !byPath.has(path)) {
        byPath.set(path, {
          name: artifactFileName(path),
          path,
          relativePath: path,
          size: 0,
          modifiedAt: 0,
          isDir: false,
        });
      }
    }
    return [...byPath.values()];
  }, [artifactPaths, bundleFiles, taskRef.artifactPaths]);

  const filteredFiles = useMemo(() => {
    const query = fileQuery.trim().toLowerCase();
    if (!query) return mergedFiles;
    return mergedFiles.filter(
      (file) =>
        file.name.toLowerCase().includes(query) ||
        file.relativePath.toLowerCase().includes(query) ||
        file.path.toLowerCase().includes(query),
    );
  }, [fileQuery, mergedFiles]);

  const chipPaths = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const path of [...artifactPaths, ...taskRef.artifactPaths]) {
      if (!path || seen.has(path)) continue;
      seen.add(path);
      out.push(path);
    }
    return out;
  }, [artifactPaths, taskRef.artifactPaths]);

  const handleSendFollowUp = async () => {
    const text = draft.trim();
    if (!text || sending || !sessionId || !apiBase) return;
    setSending(true);
    setSendError("");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (apiToken) headers["x-agx-desktop-token"] = apiToken;
      const body: Record<string, unknown> = {
        session_id: sessionId,
        user_input: text,
      };
      if (taskRef.groupId) {
        body.group_id = taskRef.groupId;
        body.async_dispatch = true;
      }
      const resp = await fetch(`${apiBase}/api/chat`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    } catch {
      setSendError(
        t("work.panelTaskSendFailed", { defaultValue: "发送失败，请重试" }),
      );
      setSending(false);
      return;
    }
    setSending(false);
    setDraft("");
    setForcedInProgress(true);
    setRefreshNonce((nonce) => nonce + 1);
  };

  const stoppedHint = `任务在完成前已中断${
    shown.observationSteps.length > 0
      ? `（已执行 ${shown.observationSteps.length} 步工具调用）`
      : ""
  }，可在下方直接继续`;

  return (
    <div
      className={
        mode === "tab"
          ? "flex h-full min-h-0 flex-col bg-surface-base text-text-primary"
          : "flex min-h-0 flex-col text-text-primary"
      }
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {mode === "inline" && onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label={t("work.panelTaskBack", { defaultValue: "返回任务列表" })}
              title={t("work.panelTaskBack", { defaultValue: "返回任务列表" })}
              className={iconBtnClass}
            >
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
            </button>
          ) : null}
          <span
            data-testid="task-status-dot"
            className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(effectiveStatus)}`}
            aria-hidden
          />
          <p
            className="min-w-0 flex-1 truncate text-[13px] font-medium text-text-strong"
            title={taskRef.title}
          >
            {taskRef.title || "任务"}
          </p>
          <span className="shrink-0 text-[11px] text-text-subtle">{statusLabel}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={!onQuoteTask}
            onClick={() => onQuoteTask?.(taskRef)}
            aria-label={t("work.panelTaskQuoteToChat", { defaultValue: "引用到对话" })}
            title={t("work.panelTaskQuoteToChat", { defaultValue: "引用到对话" })}
            className={iconBtnClass}
          >
            <CornerUpLeft className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
          </button>
          <button
            type="button"
            disabled={!onContinueTaskSession || !sessionId}
            onClick={() => onContinueTaskSession?.(taskRef)}
            aria-label={t("work.panelTaskOpenSession", { defaultValue: "在所属会话打开" })}
            title={t("work.panelTaskOpenSession", { defaultValue: "在所属会话打开" })}
            className={iconBtnClass}
          >
            <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setFilesOpen((v) => !v)}
            aria-pressed={filesOpen}
            data-action="toggle-task-files"
            aria-label={t("work.panelTaskFiles", { defaultValue: "文件" })}
            title={t("work.panelTaskFiles", { defaultValue: "文件" })}
            className={`${iconBtnClass} relative`}
          >
            <FolderTree className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
            {mergedFiles.length > 0 ? (
              <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-surface-card-strong px-0.5 text-[9px] leading-none text-text-strong">
                {mergedFiles.length}
              </span>
            ) : null}
          </button>
          {mode === "inline" && onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label={t("work.panelTaskClose", { defaultValue: "关闭任务" })}
              title={t("work.panelTaskClose", { defaultValue: "关闭任务" })}
              className={iconBtnClass}
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="min-w-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {loading && !transcript ? (
            <p className="text-[11px] text-text-faint">
              {t("work.panelTaskLoadingTranscript", { defaultValue: "加载执行内容…" })}
            </p>
          ) : null}

          <div className="flex items-center justify-end text-[11px] text-text-subtle">
            <span className="flex items-center gap-1.5">
              <ChatImAvatar size="sm" label={sender.label} />
              {`${sender.label} → `}
              <ChatImAvatar size="sm" avatarId={taskRef.ownerId} label={ownerLabel} />
              {ownerLabel}
            </span>
          </div>

          {shown.instruction ? (
            <section className="rounded-2xl border border-border bg-surface-card px-3.5 py-3">
              <p
                className={`whitespace-pre-wrap break-words text-[13px] leading-relaxed text-text-primary ${
                  instructionExpanded || !instructionTooLong ? "" : "line-clamp-4"
                }`}
              >
                {shown.instruction}
              </p>
              <div className="mt-1.5 flex items-center justify-between gap-2">
                {instructionTooLong ? (
                  <button
                    type="button"
                    onClick={() => setInstructionExpanded((v) => !v)}
                    aria-expanded={instructionExpanded}
                    className="text-[11px] text-text-faint transition hover:text-text-subtle"
                  >
                    {instructionExpanded
                      ? t("work.panelTaskCollapse", { defaultValue: "收起" })
                      : t("work.panelTaskExpandMore", { defaultValue: "展示更多" })}
                  </button>
                ) : (
                  <span />
                )}
                {instructionTime ? (
                  <span className="shrink-0 text-[11px] tabular-nums text-text-faint">
                    {instructionTime}
                  </span>
                ) : null}
              </div>
            </section>
          ) : null}

          <section className="min-w-0 space-y-2">
            <div className="flex items-center gap-2">
              <ChatImAvatar size="sm" avatarId={taskRef.ownerId} label={ownerLabel} />
              <span className="text-[12px] font-medium text-text-strong">{ownerLabel}</span>
            </div>

            {showStepsBar ? (
              <div className="rounded-lg border border-border bg-surface-card">
                <button
                  type="button"
                  onClick={() => setStepsOpen((v) => !v)}
                  aria-expanded={stepsOpen}
                  className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-[11px] text-text-subtle transition hover:text-text-strong"
                >
                  {stepsOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {[
                      ...(elapsedLabel
                        ? [`${t("work.panelTaskElapsed", { defaultValue: "任务耗时" })} ${elapsedLabel}`]
                        : []),
                      ...(stepsCount > 0 ? [`${stepsCount} 次工具调用`] : []),
                    ].join(" · ")}
                  </span>
                </button>
                {stepsOpen && shown.observationSteps.length > 0 ? (
                  <ol className="list-none space-y-1.5 border-t border-border px-3 py-2">
                    {shown.observationSteps.map((step, index) => {
                      const stepElapsed = formatStepElapsed(step.elapsedMs);
                      return (
                        <li
                          key={`${index}:${step.toolName}:${step.timestamp ?? ""}`}
                          className="flex items-baseline gap-2 text-[11px] leading-relaxed"
                        >
                          <span
                            className={`mt-1 h-2 w-2 shrink-0 self-center rounded-full ${
                              step.success ? "bg-emerald-500" : "bg-rose-500"
                            }`}
                            aria-hidden
                          />
                          <span className="shrink-0 font-mono text-[11px] text-text-strong">
                            {step.toolName}
                          </span>
                          {stepElapsed ? (
                            <span className="shrink-0 tabular-nums text-text-faint">
                              {stepElapsed}
                            </span>
                          ) : null}
                          {step.summary ? (
                            <span className="min-w-0 break-words text-text-subtle">
                              {step.summary}
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ol>
                ) : stepsOpen && shown.steps.length > 0 ? (
                  <ol className="list-none space-y-1 border-t border-border px-3 py-2">
                    {shown.steps.map((step, index) => (
                      <li
                        key={`${index}:${step}`}
                        className="break-words text-[11px] leading-relaxed text-text-muted"
                      >
                        {step}
                      </li>
                    ))}
                  </ol>
                ) : null}
              </div>
            ) : null}

            {shown.deliverable ? (
              <div className="max-w-none break-words text-[13px] leading-relaxed text-text-primary [&_blockquote]:border-l-2 [&_blockquote]:border-border-strong [&_blockquote]:pl-3 [&_blockquote]:text-text-muted [&_code]:rounded [&_code]:bg-surface-card [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[12px] [&_h1]:mb-2 [&_h1]:text-[16px] [&_h1]:font-semibold [&_h1]:text-text-strong [&_h2]:mb-2 [&_h2]:mt-3 [&_h2]:text-[15px] [&_h2]:font-semibold [&_h2]:text-text-strong [&_h3]:mb-1.5 [&_h3]:mt-3 [&_h3]:text-[14px] [&_h3]:font-semibold [&_h3]:text-text-strong [&_li]:my-0.5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-surface-card [&_pre]:px-3 [&_pre]:py-2 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5">
                <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={(url) => url}>
                  {shown.deliverable}
                </ReactMarkdown>
              </div>
            ) : loading && !transcript ? null : effectiveStatus === "in_progress" ? (
              <p className="text-[12px] leading-relaxed text-text-faint">
                {t("work.panelTaskInProgressHint", {
                  defaultValue: "专家正在执行中，将自动刷新…",
                })}
              </p>
            ) : effectiveStatus === "stopped" ? (
              <p className="text-[12px] leading-relaxed text-text-faint">{stoppedHint}</p>
            ) : (
              <p className="text-[12px] leading-relaxed text-text-faint">
                {t("work.panelTaskNoDeliverable", { defaultValue: "暂无文本产出" })}
              </p>
            )}
          </section>

          {!filesOpen && chipPaths.length > 0 ? (
            <div>
              <p className="text-[11px] font-medium text-text-subtle">
                {t("work.panelTaskArtifacts", { defaultValue: "产物" })}
              </p>
              <ul className="mt-1.5 space-y-1">
                {chipPaths.map((path) => (
                  <li key={path}>
                    <button
                      type="button"
                      onClick={() => onOpenArtifact?.(path)}
                      className="flex w-full items-center gap-1.5 rounded-lg border border-border bg-surface-card px-2.5 py-1.5 text-left text-[11px] text-text-strong transition hover:bg-surface-hover/40"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-text-faint" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{artifactFileName(path)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {taskRef.source === "work_item" ? (
            <button
              type="button"
              onClick={() => onOpenWorkItems?.()}
              className="rounded-md bg-surface-card px-2 py-1 text-[11px] text-text-strong transition hover:bg-surface-hover/40"
            >
              {t("work.panelTaskOpenWorkItems", { defaultValue: "在事项区处理" })}
            </button>
          ) : null}
        </main>

        {filesOpen ? (
          <aside
            aria-label={t("work.panelTaskFiles", { defaultValue: "文件" })}
            className="flex w-[240px] shrink-0 flex-col border-l border-border bg-surface-base"
          >
            <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
              <p className="shrink-0 text-[12px] font-medium text-text-strong">
                {t("work.panelTaskFiles", { defaultValue: "文件" })}
              </p>
              <span className="shrink-0 text-[11px] tabular-nums text-text-faint">
                {mergedFiles.length}
              </span>
              <div className="relative min-w-0 flex-1">
                <Search
                  className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-faint"
                  strokeWidth={1.8}
                  aria-hidden
                />
                <input
                  type="text"
                  value={fileQuery}
                  onChange={(event) => setFileQuery(event.target.value)}
                  placeholder={t("work.panelTaskFilesSearch", {
                    defaultValue: "搜索文件…",
                  })}
                  aria-label={t("work.panelTaskFilesSearch", {
                    defaultValue: "搜索文件…",
                  })}
                  className="w-full rounded-md border border-border bg-surface-card py-1 pl-7 pr-2 text-[12px] text-text-strong placeholder:text-text-faint focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setFilesOpen(false)}
                aria-label={t("work.panelTaskFilesClose", { defaultValue: "关闭文件栏" })}
                title={t("work.panelTaskFilesClose", { defaultValue: "关闭文件栏" })}
                className={iconBtnClass}
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {filteredFiles.length === 0 ? (
                <p className="px-2 py-6 text-center text-[12px] leading-relaxed text-text-faint">
                  {mergedFiles.length === 0
                    ? t("work.panelTaskFilesEmpty", { defaultValue: "该任务暂未生成文件" })
                    : t("work.panelTaskFilesNoMatch", { defaultValue: "无匹配文件" })}
                </p>
              ) : (
                <ul className="space-y-1">
                  {filteredFiles.map((file) => {
                    const sizeLabel = formatFileSize(file.size);
                    return (
                      <li key={file.path}>
                        <button
                          type="button"
                          onClick={() => onOpenArtifact?.(file.path)}
                          className="flex w-full items-center gap-1.5 rounded-lg border border-border bg-surface-card px-2.5 py-1.5 text-left transition hover:bg-surface-hover/40"
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-text-faint" aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[11px] font-medium text-text-strong">
                              {file.name}
                            </span>
                            <span className="block truncate text-[10px] text-text-faint">
                              {file.relativePath}
                              {sizeLabel ? ` · ${sizeLabel}` : ""}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </aside>
        ) : null}
      </div>

      <div className="shrink-0 border-t border-border px-3 py-2.5">
        {sendError ? (
          <p role="alert" className="mb-2 text-[11px] leading-relaxed text-rose-400">
            {sendError}
          </p>
        ) : null}
        <div className="flex items-center gap-2 rounded-full border border-border bg-surface-card px-3 py-1.5">
          <input
            type="text"
            value={draft}
            disabled={!sessionId || !apiBase}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void handleSendFollowUp();
              }
            }}
            placeholder={`继续给 ${ownerLabel} 补充指令…`}
            aria-label={`继续给 ${ownerLabel} 补充指令…`}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-text-strong placeholder:text-text-faint focus:outline-none disabled:opacity-50"
          />
          <button
            type="button"
            disabled={!draft.trim() || sending || !sessionId || !apiBase}
            onClick={() => void handleSendFollowUp()}
            aria-label={t("work.panelTaskSend", { defaultValue: "发送" })}
            title={t("work.panelTaskSend", { defaultValue: "发送" })}
            className="shrink-0 rounded-full bg-surface-card-strong p-1.5 text-text-strong transition hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}
