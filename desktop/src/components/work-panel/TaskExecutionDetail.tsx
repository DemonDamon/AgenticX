/**
 * 右侧工作台任务执行详情：真实拉取会话消息与图运行，呈现任务指令卡、
 * 默认折叠的执行过程/耗时条与 Markdown 产出正文（FR-3）。
 *
 * Author: Damon Li
 */

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronDown, ChevronRight, FileText } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChatImAvatar } from "../messages/ImBubble";
import {
  extractTaskTranscript,
  formatTaskElapsed,
  formatTaskStatusLabel,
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
  onBack: () => void;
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

export function TaskExecutionDetail({
  taskRef,
  fallbackEvidence,
  artifactPaths,
  apiBase,
  apiToken,
  onBack,
  onQuoteTask,
  onContinueTaskSession,
  onOpenWorkItems,
  onOpenArtifact,
}: TaskExecutionDetailProps) {
  const { t } = useTranslation("workspace");
  const [transcript, setTranscript] = useState<TaskTranscript | null>(null);
  const [loading, setLoading] = useState(false);
  const [instructionExpanded, setInstructionExpanded] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);

  const sessionId = taskRef.sessionId;
  const refId = taskRef.id;
  const refSource = taskRef.source;
  const refTitle = taskRef.title;
  const refOwnerId = taskRef.ownerId;
  const refOwnerName = taskRef.ownerName;

  useEffect(() => {
    setInstructionExpanded(false);
    setStepsOpen(false);
    setTranscript(null);
  }, [refId, sessionId, refSource]);

  useEffect(() => {
    if (!sessionId || !apiBase) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    const refForFetch: TaskDetailRef = {
      ...taskRef,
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
    void Promise.all([messagesPromise, graphPromise])
      .then(([messages, graphRun]) => {
        if (signal.aborted) return;
        setTranscript(
          extractTaskTranscript({
            messages,
            ref: refForFetch,
            graphRun,
            fallbackEvidence,
          }),
        );
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // fallbackEvidence / apiToken intentionally read at fetch time; refetch keyed by task identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase, refId, refOwnerId, refOwnerName, refSource, refTitle, sessionId]);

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
  const statusLabel = formatTaskStatusLabel(taskRef.status);
  const elapsedLabel = formatTaskElapsed(shown.elapsedMs);
  const instructionTime = formatTime(shown.instructionAt);
  const instructionTooLong =
    shown.instruction.length > 160 || shown.instruction.split("\n").length > 4;
  const showStepsBar = shown.elapsedMs > 0 || shown.steps.length > 0;

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1 text-[11px] text-text-faint transition hover:text-text-subtle"
      >
        <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
        {t("work.panelTaskBack", { defaultValue: "返回任务列表" })}
      </button>

      <div className="flex items-start gap-2">
        <span
          data-testid="task-status-dot"
          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${statusDotClass(taskRef.status)}`}
          aria-hidden
        />
        <ChatImAvatar size="sm" avatarId={taskRef.ownerId} label={ownerLabel} />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] text-text-subtle">
            <span className="font-medium text-text-strong">{ownerLabel}</span>
            <span aria-hidden> · </span>
            <span>{statusLabel}</span>
          </p>
          <p className="mt-0.5 break-words text-[13px] font-medium leading-relaxed text-text-strong">
            {taskRef.title}
          </p>
        </div>
      </div>

      {loading && !transcript ? (
        <p className="text-[11px] text-text-faint">
          {t("work.panelTaskLoadingTranscript", { defaultValue: "加载执行内容…" })}
        </p>
      ) : null}

      {shown.instruction ? (
        <section className="rounded-xl border border-border bg-surface-card px-3 py-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-[11px] font-medium text-text-subtle">
              {`${taskRef.initiatorName || t("work.panelTaskMe", { defaultValue: "我" })} → ${ownerLabel}`}
            </p>
            {instructionTime ? (
              <span className="shrink-0 text-[11px] tabular-nums text-text-faint">
                {instructionTime}
              </span>
            ) : null}
          </div>
          <p
            className={`mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-text-primary ${
              instructionExpanded || !instructionTooLong ? "" : "line-clamp-4"
            }`}
          >
            {shown.instruction}
          </p>
          {instructionTooLong ? (
            <button
              type="button"
              onClick={() => setInstructionExpanded((v) => !v)}
              aria-expanded={instructionExpanded}
              className="mt-1 text-[11px] text-text-faint transition hover:text-text-subtle"
            >
              {instructionExpanded
                ? t("work.panelTaskCollapse", { defaultValue: "收起" })
                : t("work.panelTaskExpandMore", { defaultValue: "展示更多" })}
            </button>
          ) : null}
        </section>
      ) : null}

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
                ...(shown.steps.length > 0
                  ? [
                      `${t("work.panelTaskSteps", { defaultValue: "执行过程" })} · ${shown.steps.length} 步`,
                    ]
                  : []),
              ].join(" · ")}
            </span>
          </button>
          {stepsOpen && shown.steps.length > 0 ? (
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

      <section className="min-w-0">
        {shown.deliverable ? (
          <div className="max-w-none break-words text-[13px] leading-relaxed text-text-primary [&_blockquote]:border-l-2 [&_blockquote]:border-border-strong [&_blockquote]:pl-3 [&_blockquote]:text-text-muted [&_code]:rounded [&_code]:bg-surface-card [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[12px] [&_h1]:mb-2 [&_h1]:text-[16px] [&_h1]:font-semibold [&_h1]:text-text-strong [&_h2]:mb-2 [&_h2]:mt-3 [&_h2]:text-[15px] [&_h2]:font-semibold [&_h2]:text-text-strong [&_h3]:mb-1.5 [&_h3]:mt-3 [&_h3]:text-[14px] [&_h3]:font-semibold [&_h3]:text-text-strong [&_li]:my-0.5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-surface-card [&_pre]:px-3 [&_pre]:py-2 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5">
            <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={(url) => url}>
              {shown.deliverable}
            </ReactMarkdown>
          </div>
        ) : loading && !transcript ? null : taskRef.status === "in_progress" ? (
          <p className="text-[12px] leading-relaxed text-text-faint">
            {t("work.panelTaskInProgressHint", {
              defaultValue: "专家正在执行中，产出将实时更新…",
            })}
          </p>
        ) : (
          <p className="text-[12px] leading-relaxed text-text-faint">
            {t("work.panelTaskNoDeliverable", { defaultValue: "暂无文本产出" })}
          </p>
        )}
      </section>

      {artifactPaths.length > 0 ? (
        <div>
          <p className="text-[11px] font-medium text-text-subtle">
            {t("work.panelTaskArtifacts", { defaultValue: "产物" })}
          </p>
          <ul className="mt-1.5 space-y-1">
            {artifactPaths.map((path) => (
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

      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        <button
          type="button"
          disabled={!onQuoteTask}
          onClick={() => onQuoteTask?.(taskRef)}
          className="rounded-md bg-surface-card px-2 py-1 text-[11px] text-text-strong transition hover:bg-surface-hover/40 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t("work.panelTaskAddToChat", { defaultValue: "添加到当前对话" })}
        </button>
        <button
          type="button"
          disabled={!onContinueTaskSession || !taskRef.sessionId}
          onClick={() => onContinueTaskSession?.(taskRef)}
          className="rounded-md bg-surface-card px-2 py-1 text-[11px] text-text-strong transition hover:bg-surface-hover/40 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t("work.panelTaskContinueSession", { defaultValue: "在所属会话继续" })}
        </button>
        {taskRef.source === "work_item" ? (
          <button
            type="button"
            onClick={() => onOpenWorkItems?.()}
            className="rounded-md bg-surface-card px-2 py-1 text-[11px] text-text-strong transition hover:bg-surface-hover/40"
          >
            {t("work.panelTaskOpenWorkItems", { defaultValue: "在事项区处理" })}
          </button>
        ) : null}
      </div>
    </div>
  );
}
