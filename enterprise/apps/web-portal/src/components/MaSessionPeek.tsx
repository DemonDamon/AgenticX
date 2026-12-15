"use client";

import * as React from "react";
import {
  applyMaPublicRow,
  createMaLiveTranscript,
  isMaTerminalState,
  resolveNextMaCursor,
  shouldContinueMaPolling,
  type MaLiveRow,
} from "../../../../features/chat/src/ma-transcript";
import type { MaPublicEventRow } from "../lib/ma-public-dto";
import { maStatusLabel, maToolStatusLabel } from "../lib/ma-transcript-map";

export type MaSessionPeekProps = {
  sessionId: string;
  onClose?: () => void;
};

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Read-only live transcript for an own MA session.
 * Flow: load history pages (raw cursor advances even over empty public
 * pages), then subscribe to the same-origin DTO stream, then fall back to
 * seq-based polling until a terminal status row arrives. Switching
 * sessionId aborts every in-flight request; late responses from a
 * superseded load are dropped by the abort signal + request token.
 */
export function MaSessionPeek({ sessionId, onClose }: MaSessionPeekProps) {
  const [rows, setRows] = React.useState<MaLiveRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [streamNotice, setStreamNotice] = React.useState<string | null>(null);
  const requestTokenRef = React.useRef(0);

  React.useEffect(() => {
    const token = ++requestTokenRef.current;
    const controller = new AbortController();
    const { signal } = controller;
    const alive = () => !signal.aborted && token === requestTokenRef.current;
    setRows([]);
    setError(null);
    setStreamNotice(null);
    setLoading(true);

    void (async () => {
      const transcript = createMaLiveTranscript();
      let rawCursor = 0;
      let historyLoaded = false;
      const terminalSeen = () => isMaTerminalState(transcript.rows);
      const applyRow = (row: MaPublicEventRow) => {
        applyMaPublicRow(transcript, row);
        if (typeof row.seq === "number") rawCursor = Math.max(rawCursor, row.seq);
        if (alive()) setRows([...transcript.rows]);
      };
      const fetchHistoryPages = async (): Promise<void> => {
        for (;;) {
          const before = rawCursor;
          const res = await fetch(
            `/api/ma-sessions/${encodeURIComponent(sessionId)}/events?after_seq=${before}&limit=500`,
            { signal, cache: "no-store" },
          );
          if (!alive()) return;
          if (!res.ok) throw new Error("加载托管任务记录失败");
          const body = (await res.json()) as {
            data?: { items?: MaPublicEventRow[]; nextAfterSeq?: number | null };
          };
          for (const item of body.data?.items ?? []) applyRow(item);
          // Compare against the pre-request cursor: applyRow may already have
          // advanced rawCursor to this page's last public seq (= next on a
          // normal full page), which is progress, not a stall. No terminal
          // break here: history is read to completion first, terminal is
          // judged afterwards from the newest status (old idle followed by
          // new activity must not truncate later pages or block subscribing).
          const resolved = resolveNextMaCursor(before, body.data?.nextAfterSeq ?? null);
          if (resolved.status === "done") return;
          if (resolved.status === "stalled") throw new Error("托管任务记录游标未推进");
          rawCursor = Math.max(rawCursor, resolved.cursor);
        }
      };

      try {
        const detailRes = await fetch(`/api/ma-sessions/${encodeURIComponent(sessionId)}`, {
          signal,
          cache: "no-store",
        });
        if (!alive()) return;
        if (!detailRes.ok) throw new Error("加载托管任务失败");

        await fetchHistoryPages();
        if (!alive()) return;
        historyLoaded = true;
        setLoading(false);
        if (terminalSeen()) return;

        // Live stream phase: same-origin SSE of whitelist DTO rows only.
        try {
          const streamRes = await fetch(
            `/api/ma-sessions/${encodeURIComponent(sessionId)}/events/stream?after_seq=${rawCursor}`,
            { signal, cache: "no-store" },
          );
          if (!alive()) return;
          if (streamRes.ok && streamRes.body) {
            const reader = streamRes.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            for (;;) {
              let result: ReadableStreamReadResult<Uint8Array>;
              try {
                result = await reader.read();
              } catch {
                break;
              }
              if (result.done) break;
              if (result.value) buffer += decoder.decode(result.value, { stream: true });
              const chunks = buffer.split("\n\n");
              buffer = chunks.pop() ?? "";
              for (const chunk of chunks) {
                const dataLines = chunk
                  .split("\n")
                  .filter((line) => line.startsWith("data:"))
                  .map((line) => line.slice("data:".length).trim());
                if (dataLines.length === 0) continue;
                try {
                  applyRow(JSON.parse(dataLines.join("\n")) as MaPublicEventRow);
                } catch {
                  // Ignore malformed frames; the seq cursor remains consistent.
                }
                if (terminalSeen()) {
                  await reader.cancel().catch(() => undefined);
                  return;
                }
              }
              if (!alive()) return;
            }
          }
        } catch {
          if (!alive()) return;
          // Fall through to polling catch-up below.
        }
        if (!alive() || terminalSeen()) return;

        // Polling catch-up until a terminal status row arrives. Transient
        // failures retry on the next tick; only after the consecutive-failure
        // cap do we stop and surface a generic notice (rows stay visible).
        let consecutiveFailures = 0;
        while (
          alive() &&
          shouldContinueMaPolling({
            consecutiveFailures,
            terminal: terminalSeen(),
            aborted: signal.aborted,
          })
        ) {
          await sleepAbortable(2000, signal);
          if (!alive() || terminalSeen()) return;
          try {
            await fetchHistoryPages();
            consecutiveFailures = 0;
            if (alive()) setStreamNotice(null);
          } catch {
            if (!alive()) return;
            consecutiveFailures++;
            if (
              !shouldContinueMaPolling({
                consecutiveFailures,
                terminal: terminalSeen(),
                aborted: signal.aborted,
              })
            ) {
              setStreamNotice("实时更新已停止，请刷新重试");
              return;
            }
          }
        }
      } catch (caught) {
        if (!alive()) return;
        if (!historyLoaded) {
          setError(caught instanceof Error ? caught.message : "加载托管任务失败");
          setLoading(false);
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [sessionId]);

  return (
    <div data-testid="ma-peek" className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="text-sm font-medium">托管任务</div>
        {onClose ? (
          <button
            type="button"
            aria-label="closeMaPeek"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            关闭
          </button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {streamNotice ? (
          <div role="alert" className="mb-2 text-xs text-muted-foreground">
            {streamNotice}
          </div>
        ) : null}
        {loading ? (
          <div className="text-xs text-muted-foreground">加载中…</div>
        ) : error ? (
          <div role="alert" className="text-xs text-destructive">
            {error}
          </div>
        ) : rows.length === 0 ? (
          <div className="text-xs text-muted-foreground">暂无可公开记录</div>
        ) : (
          <div className="space-y-2">
            {rows.map((row) => (
              <div key={`${row.kind}-${row.seq}`} className="text-sm">
                {row.kind === "tool" ? (
                  <span className="text-muted-foreground">
                    {row.name || "工具"} · {maToolStatusLabel(row.status)}
                  </span>
                ) : row.kind === "status" ? (
                  <span className="text-xs text-muted-foreground">{maStatusLabel(row.text)}</span>
                ) : (
                  <span className={row.kind === "user" ? "font-medium" : undefined}>{row.text}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
