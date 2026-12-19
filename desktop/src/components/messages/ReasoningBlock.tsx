import * as React from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown from "react-markdown";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Shimmer } from "../ds/Shimmer";
import { ASSISTANT_ICON_RAIL_CLASS, REACT_RAIL_ICON_CLASS, REACT_RAIL_TITLE_CLASS } from "./im-layout";
import { formatToolElapsedSeconds } from "./tool-elapsed-timer";
import {
  formatReasoningTitle,
  getCachedReasoningDuration,
  measureReasoningSeconds,
  setCachedReasoningDuration,
} from "./reasoning-duration-cache";
import {
  chatMarkdownComponents,
  chatRehypePlugins,
  chatRemarkPlugins,
  chatUrlTransform,
  MarkdownContext,
  normalizeChatMarkdownContent,
} from "./markdown-components";

type Props = {
  text: string;
  streaming?: boolean;
  /** Persisted reasoning duration in seconds; takes priority over the streaming timer. */
  seconds?: number;
  /** Compact single-row timeline item inside ReactWorkCollapse. */
  compact?: boolean;
};

function ThinkingGlyph() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      className={`h-[15px] w-[15px] shrink-0 ${REACT_RAIL_ICON_CLASS}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <ellipse cx="12" cy="12" rx="9.2" ry="5.1" transform="rotate(45 12 12)" />
      <ellipse cx="12" cy="12" rx="9.2" ry="5.1" transform="rotate(-45 12 12)" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

function persistReasoningDuration(content: string, startedAt: number, finishedAt: number): number {
  const seconds = measureReasoningSeconds(startedAt, finishedAt);
  setCachedReasoningDuration(content, seconds);
  return seconds;
}

export function ReasoningBlock({ text, streaming = false, seconds, compact = false }: Props) {
  const { t } = useTranslation("chat");
  const parentMarkdown = React.useContext(MarkdownContext);
  const content = text.trim();
  const [open, setOpen] = React.useState(streaming);
  const [tick, setTick] = React.useState(0);
  const startedAtRef = React.useRef<number | null>(null);
  const finishedAtRef = React.useRef<number | null>(null);

  // Start the clock on the first streaming paint so "思考中 · 1 秒" appears
  // immediately (mirrors tool-group live elapsed), not after the first effect.
  if (streaming && startedAtRef.current === null) {
    startedAtRef.current = Date.now();
  }

  // Auto-expand only when streaming *starts*. Do not depend on ``content`` —
  // every token used to re-run setOpen(true) and undo a user collapse mid-stream.
  React.useEffect(() => {
    if (!streaming) return;
    finishedAtRef.current = null;
    setOpen(true);
  }, [streaming]);

  React.useEffect(() => {
    if (streaming) return;
    if (startedAtRef.current !== null && finishedAtRef.current === null) {
      finishedAtRef.current = Date.now();
      persistReasoningDuration(content, startedAtRef.current, finishedAtRef.current);
      setOpen(false);
    }
  }, [streaming, content]);

  React.useEffect(() => {
    if (!streaming) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [streaming]);

  React.useEffect(() => {
    return () => {
      const startedAt = startedAtRef.current;
      if (startedAt === null || !content) return;
      const finishedAt = finishedAtRef.current ?? Date.now();
      persistReasoningDuration(content, startedAt, finishedAt);
    };
  }, [content]);

  void tick;

  const cachedSeconds = getCachedReasoningDuration(content);
  const startedAt = startedAtRef.current;
  const finishedAt = finishedAtRef.current;

  let elapsedSeconds = 0;
  let hasReliableDuration = false;

  // Persisted duration (from disk / finalize merge) wins for non-streaming
  // rows so a reloaded or just-completed turn shows the same seconds as the
  // original run instead of falling back to the in-memory streaming timer.
  if (!streaming && typeof seconds === "number" && seconds >= 1) {
    elapsedSeconds = seconds;
    hasReliableDuration = true;
  } else if (streaming && startedAt !== null) {
    elapsedSeconds = measureReasoningSeconds(startedAt, Date.now());
    hasReliableDuration = true;
  } else if (cachedSeconds !== undefined) {
    elapsedSeconds = cachedSeconds;
    hasReliableDuration = true;
  } else if (startedAt !== null && finishedAt !== null && finishedAt - startedAt >= 500) {
    elapsedSeconds = measureReasoningSeconds(startedAt, finishedAt);
    hasReliableDuration = true;
  }

  const title = formatReasoningTitle({ streaming, elapsedSeconds, hasReliableDuration, t });
  // Same rail title typography as completed "思考了 N 秒" / tool-group rows.
  const streamingMeta =
    hasReliableDuration && elapsedSeconds >= 1
      ? t("reasoning.thinkingElapsed", { elapsed: formatToolElapsedSeconds(elapsedSeconds) })
      : t("reasoning.thinking");
  const showContent = open && (content.length > 0 || streaming);

  if (compact) {
    return (
      <div className="relative min-w-0 w-full">
        <span
          className={`pointer-events-none absolute left-[7.5px] top-[12px] z-[2] h-[6px] w-[6px] -translate-x-1/2 rounded-full ${
            streaming
              ? "bg-[rgb(var(--theme-color-rgb,59,130,246))] motion-safe:animate-pulse"
              : "bg-zinc-400/75 [html[data-theme=light]_&]:bg-zinc-400/85"
          }`}
          aria-hidden
        />
        <div className="min-w-0 pl-[20px]">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="group/think flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left transition-colors hover:bg-surface-hover"
          >
            <span className="min-w-0 truncate text-[13px] font-normal leading-5 text-text-muted group-hover/think:text-text-strong">
              {streaming ? (
                <Shimmer variant="status" text={streamingMeta} className="text-[13px] font-normal tabular-nums" />
              ) : (
                title
              )}
            </span>
            <span className="shrink-0 text-text-faint transition-colors group-hover/think:text-text-muted" aria-hidden>
              {open ? (
                <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.85} />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.85} />
              )}
            </span>
          </button>
          {showContent ? (
            <div className="mb-1.5 mt-1 rounded-lg border border-border bg-surface-base/60 px-3 py-2 text-[12.5px] leading-[1.7] text-text-muted">
              {content.length > 0 ? (
                <div className="msg-content min-w-0 break-words">
                  <MarkdownContext.Provider value={{ ...parentMarkdown, isStreaming: streaming }}>
                    <ReactMarkdown
                      remarkPlugins={chatRemarkPlugins}
                      rehypePlugins={chatRehypePlugins}
                      components={chatMarkdownComponents}
                      urlTransform={chatUrlTransform}
                    >
                      {normalizeChatMarkdownContent(content, { isStreaming: streaming })}
                    </ReactMarkdown>
                  </MarkdownContext.Provider>
                </div>
              ) : (
                <div className="flex h-5 items-center">
                  <div className="h-4 w-24 animate-pulse rounded bg-surface-hover" key={tick} />
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="bg-transparent text-text-primary">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex max-w-full items-center justify-start gap-2 rounded-lg px-0 py-1 text-left transition-colors hover:text-text-strong"
      >
        <span className={`${ASSISTANT_ICON_RAIL_CLASS}${streaming ? " opacity-70" : ""}`}>
          <ThinkingGlyph />
        </span>
        {streaming ? (
          <Shimmer
            variant="status"
            text={streamingMeta}
            className={`min-w-0 truncate whitespace-nowrap tabular-nums ${REACT_RAIL_TITLE_CLASS}`}
          />
        ) : (
          <span className={`min-w-0 truncate ${REACT_RAIL_TITLE_CLASS}`}>{title}</span>
        )}
        <span className="shrink-0" aria-hidden>
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-text-faint" strokeWidth={1.85} />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-text-faint" strokeWidth={1.85} />
          )}
        </span>
      </button>
      {showContent && (
        <div className="relative mt-1 pb-2">
          <div
            className="pointer-events-none absolute bottom-2 left-[10px] top-0 z-0 w-px bg-border"
            aria-hidden
          />
          <div className="relative z-[1] pl-[26px] text-[13px] leading-[1.7] text-text-muted">
            {content.length > 0 ? (
              <div className="msg-content min-w-0 break-words">
                <MarkdownContext.Provider value={{ ...parentMarkdown, isStreaming: streaming }}>
                  <ReactMarkdown
                    remarkPlugins={chatRemarkPlugins}
                    rehypePlugins={chatRehypePlugins}
                    components={chatMarkdownComponents}
                    urlTransform={chatUrlTransform}
                  >
                    {normalizeChatMarkdownContent(content, { isStreaming: streaming })}
                  </ReactMarkdown>
                </MarkdownContext.Provider>
              </div>
            ) : (
              <div className="flex h-5 items-center">
                <div className="h-4 w-24 animate-pulse rounded bg-surface-hover" key={tick} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
