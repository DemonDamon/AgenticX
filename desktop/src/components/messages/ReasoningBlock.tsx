import * as React from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown from "react-markdown";
import { Shimmer } from "../ds/Shimmer";
import { ASSISTANT_ICON_RAIL_CLASS, REACT_RAIL_ICON_CLASS, REACT_RAIL_TITLE_CLASS } from "./im-layout";
import { ProcessChevronIcon, ThinkingOrbitIcon } from "./ProcessIcons";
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
  return <ThinkingOrbitIcon size={15} className={REACT_RAIL_ICON_CLASS} />;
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
      <div className="min-w-0 w-full">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="group/think inline-flex max-w-full items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left transition-colors hover:text-text-strong"
        >
          <ThinkingOrbitIcon
            size={14}
            className={`${REACT_RAIL_ICON_CLASS} transition-colors group-hover/think:text-text-muted`}
          />
          <span className="min-w-0 truncate text-[13px] font-normal leading-5 text-text-muted group-hover/think:text-text-strong">
            {streaming ? (
              <Shimmer variant="status" text={streamingMeta} className="text-[13px] font-normal tabular-nums" />
            ) : (
              title
            )}
          </span>
          <ProcessChevronIcon
            direction={open ? "down" : "right"}
            size={12}
            className="text-text-faint transition-colors group-hover/think:text-text-muted"
          />
        </button>
        {showContent ? (
          <div className="relative mt-1.5 pb-1">
            <div
              className="pointer-events-none absolute bottom-1 left-[7px] top-0 z-0 w-px bg-border"
              aria-hidden
            />
            <div className="relative z-[1] pl-5 text-[12.5px] leading-[1.7] text-text-muted">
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
        ) : null}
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
          <ProcessChevronIcon
            direction={open ? "down" : "right"}
            size={12}
            className="text-text-faint"
          />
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
