"use client";

import * as React from "react";
import type { MaPublicEventRow } from "../lib/ma-public-dto";
import {
  mapMaPublicRowsToDisplay,
  maStatusLabel,
  maToolStatusLabel,
  type MaTranscriptRow,
} from "../lib/ma-transcript-map";

export type MaSessionPeekProps = {
  sessionId: string;
  onClose?: () => void;
};

function rowLabel(row: MaTranscriptRow): string {
  if (row.kind === "tool") {
    return `${row.name || "工具"} · ${maToolStatusLabel(row.status)}`;
  }
  if (row.kind === "status") {
    return maStatusLabel(row.text);
  }
  return row.text;
}

/**
 * Read-only transcript for an own MA session. Loads detail + all event pages
 * (continuing while the server cursor advances, even over empty public
 * pages). Switching sessionId aborts the previous load; late responses from
 * a superseded request are ignored via the abort signal + request token.
 */
export function MaSessionPeek({ sessionId, onClose }: MaSessionPeekProps) {
  const [rows, setRows] = React.useState<MaTranscriptRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const requestTokenRef = React.useRef(0);

  React.useEffect(() => {
    const token = ++requestTokenRef.current;
    const controller = new AbortController();
    const { signal } = controller;
    setRows([]);
    setError(null);
    setLoading(true);

    void (async () => {
      try {
        const detailRes = await fetch(`/api/ma-sessions/${encodeURIComponent(sessionId)}`, {
          signal,
          cache: "no-store",
        });
        if (signal.aborted || token !== requestTokenRef.current) return;
        if (!detailRes.ok) throw new Error("加载托管任务失败");

        const all: MaPublicEventRow[] = [];
        let afterSeq = 0;
        for (;;) {
          const res = await fetch(
            `/api/ma-sessions/${encodeURIComponent(sessionId)}/events?after_seq=${afterSeq}&limit=500`,
            { signal, cache: "no-store" },
          );
          if (signal.aborted || token !== requestTokenRef.current) return;
          if (!res.ok) throw new Error("加载托管任务记录失败");
          const body = (await res.json()) as {
            data?: { items?: MaPublicEventRow[]; nextAfterSeq?: number | null };
          };
          all.push(...(body.data?.items ?? []));
          const next = body.data?.nextAfterSeq ?? null;
          if (next === null) break;
          if (next <= afterSeq) throw new Error("托管任务记录游标未推进");
          afterSeq = next;
        }
        if (signal.aborted || token !== requestTokenRef.current) return;
        setRows(mapMaPublicRowsToDisplay(all));
        setLoading(false);
      } catch (caught) {
        if (signal.aborted || token !== requestTokenRef.current) return;
        setError(caught instanceof Error ? caught.message : "加载托管任务失败");
        setLoading(false);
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
                  <span className="text-muted-foreground">{rowLabel(row)}</span>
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
