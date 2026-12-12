import { useEffect, useRef, useState, useCallback } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useAppStore, type PaneTerminalTab, type ThemeMode } from "../store";
import {
  SelectionQuotePopover,
  computePopupAnchorFromRect,
  type SelectionPopupAnchor,
} from "./workspace/selection-quote-popover";
import {
  computeTerminalSelectionAnchor,
  normalizeTerminalQuoteText,
  readXtermSelectionOverlayRects,
} from "./workspace/terminal-selection-quote";

type Props = {
  tabId: string;
  cwd: string;
  shellOnly?: boolean;
  ccBridgePty?: PaneTerminalTab["ccBridgePty"];
  /** Selected terminal text → quote chip in the current chat composer. */
  onQuoteSelection?: (text: string) => void;
  onOpenScratchSelection?: (text: string) => void;
};

type TerminalQuotePopup = {
  text: string;
  anchor: SelectionPopupAnchor;
};

/** Read the computed background color of the nearest ancestor with a solid bg. */
function samplePanelBg(el: HTMLElement): string {
  const style = getComputedStyle(el);
  const bg = style.backgroundColor;
  if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
    return bg;
  }
  if (el.parentElement) {
    return samplePanelBg(el.parentElement);
  }
  return "#0a0e14";
}

/** Convert any CSS color string to a #rrggbb hex. */
function toHex(cssColor: string): string {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return cssColor;
  ctx.fillStyle = cssColor;
  return ctx.fillStyle;
}

function getTerminalAnsi(theme: ThemeMode) {
  if (theme === "light") {
    return {
      foreground: "#1e293b",
      cursor: "#334155",
      cursorAccent: "#f8fafc",
      selectionBackground: "rgba(30, 41, 59, 0.22)",
      black: "#1e293b",
      red: "#dc2626",
      green: "#16a34a",
      yellow: "#ca8a04",
      blue: "#2563eb",
      magenta: "#9333ea",
      cyan: "#0891b2",
      white: "#e2e8f0",
      brightBlack: "#64748b",
      brightRed: "#ef4444",
      brightGreen: "#22c55e",
      brightYellow: "#eab308",
      brightBlue: "#3b82f6",
      brightMagenta: "#a855f7",
      brightCyan: "#06b6d4",
      brightWhite: "#0f172a",
    };
  }
  if (theme === "dim") {
    return {
      foreground: "#d9dce1",
      cursor: "#b8c0cc",
      cursorAccent: "#12161f",
      selectionBackground: "rgba(217, 220, 225, 0.18)",
      black: "#0b0f16",
      red: "#f87171",
      green: "#4ade80",
      yellow: "#fbbf24",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#22d3ee",
      white: "#cbd5e1",
      brightBlack: "#64748b",
      brightRed: "#fb7185",
      brightGreen: "#86efac",
      brightYellow: "#fcd34d",
      brightBlue: "#93c5fd",
      brightMagenta: "#d8b4fe",
      brightCyan: "#67e8f9",
      brightWhite: "#f8fafc",
    };
  }
  return {
    foreground: "#e4e4e7",
    cursor: "#a1a1aa",
    cursorAccent: "#0a0e14",
    selectionBackground: "rgba(228, 228, 231, 0.16)",
    black: "#0a0b0f",
    red: "#f87171",
    green: "#4ade80",
    yellow: "#fbbf24",
    blue: "#60a5fa",
    magenta: "#c084fc",
    cyan: "#22d3ee",
    white: "#d4d4d8",
    brightBlack: "#71717a",
    brightRed: "#fb7185",
    brightGreen: "#86efac",
    brightYellow: "#fcd34d",
    brightBlue: "#93c5fd",
    brightMagenta: "#d8b4fe",
    brightCyan: "#67e8f9",
    brightWhite: "#fafafa",
  };
}

function newPtySessionId(tabId: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    try {
      return `${tabId}:${crypto.randomUUID()}`;
    } catch {
      // fall through
    }
  }
  if (typeof crypto !== "undefined") {
    try {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      const suffix = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
      return `${tabId}:${suffix}`;
    } catch {
      // fall through
    }
  }
  return `${tabId}:${Date.now().toString(36)}-${(globalThis.performance?.now() ?? 0).toString(36)}`;
}

export function TerminalEmbed({
  tabId,
  cwd,
  shellOnly = false,
  ccBridgePty,
  onQuoteSelection,
  onOpenScratchSelection,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const onQuoteSelectionRef = useRef(onQuoteSelection);
  onQuoteSelectionRef.current = onQuoteSelection;
  const onOpenScratchSelectionRef = useRef(onOpenScratchSelection);
  onOpenScratchSelectionRef.current = onOpenScratchSelection;
  const themeMode = useAppStore((s) => s.theme);
  const [exited, setExited] = useState(false);
  const [spawnError, setSpawnError] = useState<string | null>(null);
  const [quotePopup, setQuotePopup] = useState<TerminalQuotePopup | null>(null);
  // Increment to force re-spawn
  const [spawnGen, setSpawnGen] = useState(0);
  // Track whether spawn has completed successfully at least once this mount
  const spawnedRef = useRef(false);
  // Timer for debouncing exit signal
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const restart = useCallback(() => {
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    setExited(false);
    setSpawnError(null);
    spawnedRef.current = false;
    setSpawnGen((g) => g + 1);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    // Unique id per effect run so kill/exit from a previous session never matches
    // this listener (fixes Strict Mode + parent re-render races).
    const useBridge = Boolean(ccBridgePty) && !shellOnly;
    const ptySessionId = useBridge
      ? `${tabId}:bridge:${ccBridgePty!.sessionId.trim()}`
      : newPtySessionId(tabId);

    setExited(false);
    setSpawnError(null);
    spawnedRef.current = false;

    const panelBg = toHex(samplePanelBg(el));
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      theme: { background: panelBg, ...getTerminalAnsi(themeMode) },
    });
    termRef.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);

    let disposed = false;
    const scheduleFit = () => {
      try { fit.fit(); } catch { /* ignore */ }
    };
    scheduleFit();

    const lastPointerRef = { x: 0, y: 0, has: false };
    const syncQuotePopup = () => {
      if (!onQuoteSelectionRef.current && !onOpenScratchSelectionRef.current) {
        setQuotePopup(null);
        return;
      }
      const text = normalizeTerminalQuoteText(term.getSelection());
      if (!text) {
        setQuotePopup(null);
        return;
      }
      const overlayAnchor = computeTerminalSelectionAnchor(readXtermSelectionOverlayRects(el));
      const fallbackAnchor = lastPointerRef.has
        ? computePopupAnchorFromRect({
            x: lastPointerRef.x,
            y: lastPointerRef.y,
            left: lastPointerRef.x,
            top: lastPointerRef.y,
            width: 1,
            height: 1,
            right: lastPointerRef.x + 1,
            bottom: lastPointerRef.y + 1,
            toJSON: () => ({}),
          } as DOMRect)
        : null;
      const anchor = overlayAnchor ?? fallbackAnchor;
      if (!anchor) {
        setQuotePopup(null);
        return;
      }
      setQuotePopup({ text, anchor });
    };

    const selSub = term.onSelectionChange(() => {
      requestAnimationFrame(syncQuotePopup);
    });
    const onMouseUp = (event: MouseEvent) => {
      lastPointerRef.x = event.clientX;
      lastPointerRef.y = event.clientY;
      lastPointerRef.has = true;
      requestAnimationFrame(syncQuotePopup);
    };
    el.addEventListener("mouseup", onMouseUp);
    const viewport = el.querySelector(".xterm-viewport");
    const onViewportScroll = () => requestAnimationFrame(syncQuotePopup);
    viewport?.addEventListener("scroll", onViewportScroll, { passive: true });

    const ro = new ResizeObserver(() => {
      scheduleFit();
      requestAnimationFrame(syncQuotePopup);
      void window.agenticxDesktop.terminalResize({
        id: ptySessionId,
        cols: term.cols,
        rows: term.rows,
      });
    });
    ro.observe(el);

    const offData = window.agenticxDesktop.onTerminalData((payload) => {
      if (payload.id !== ptySessionId) return;
      term.write(payload.data);
    });

    const offExit = window.agenticxDesktop.onTerminalExit((payload) => {
      if (payload.id !== ptySessionId) return;
      if (disposed) return;
      // Only show the exit overlay if spawn had already succeeded.
      // This prevents a stale exit event (from a previous session being killed)
      // from immediately showing the overlay right after mount.
      if (!spawnedRef.current) return;
      // Debounce: ignore spurious exit events fired within 300ms
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
      exitTimerRef.current = setTimeout(() => {
        if (!disposed) setExited(true);
      }, 300);
    });

    const dSub = term.onData((data) => {
      void window.agenticxDesktop.terminalWrite({ id: ptySessionId, data });
    });

    void (async () => {
      scheduleFit();
      if (useBridge && ccBridgePty) {
        const res = await window.agenticxDesktop.terminalBridgeAttach({
          id: ptySessionId,
          sessionId: ccBridgePty.sessionId.trim(),
          baseUrl: ccBridgePty.baseUrl.trim().replace(/\/$/, ""),
          token: ccBridgePty.token,
          cols: term.cols,
          rows: term.rows,
        });
        if (disposed) return;
        if (!res.ok) {
          setSpawnError(res.error ?? "无法连接到 cc-bridge PTY 流");
          return;
        }
        spawnedRef.current = true;
        scheduleFit();
        void window.agenticxDesktop.terminalResize({
          id: ptySessionId,
          cols: term.cols,
          rows: term.rows,
        });
        return;
      }
      const res = await window.agenticxDesktop.terminalSpawn({
        id: ptySessionId,
        cwd,
        cols: term.cols,
        rows: term.rows,
        tabId,
        shellOnly,
      });
      if (disposed) return;
      if (!res.ok) {
        setSpawnError(res.error ?? "unknown error");
        return;
      }
      spawnedRef.current = true;
      scheduleFit();
      void window.agenticxDesktop.terminalResize({
        id: ptySessionId,
        cols: term.cols,
        rows: term.rows,
      });
    })();

    return () => {
      disposed = true;
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
      ro.disconnect();
      offData();
      offExit();
      dSub.dispose();
      selSub.dispose();
      el.removeEventListener("mouseup", onMouseUp);
      viewport?.removeEventListener("scroll", onViewportScroll);
      setQuotePopup(null);
      void window.agenticxDesktop.terminalKill(ptySessionId);
      term.dispose();
      termRef.current = null;
    };
  // spawnGen drives re-mount / re-spawn when user clicks restart
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, cwd, shellOnly, spawnGen, ccBridgePty?.sessionId, ccBridgePty?.baseUrl, ccBridgePty?.token]);

  useEffect(() => {
    if (!termRef.current || !containerRef.current) return;
    const panelBg = toHex(samplePanelBg(containerRef.current));
    termRef.current.options.theme = { background: panelBg, ...getTerminalAnsi(themeMode) };
  }, [themeMode]);

  const focusTerminal = useCallback(() => {
    try {
      termRef.current?.focus();
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (exited || spawnError) setQuotePopup(null);
  }, [exited, spawnError]);

  useEffect(() => {
    if (!quotePopup) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (containerRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(".agx-selection-quote-btn")) return;
      setQuotePopup(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [quotePopup]);

  const dismissQuotePopup = useCallback(() => {
    setQuotePopup(null);
    try {
      termRef.current?.clearSelection();
    } catch {
      /* ignore */
    }
  }, []);

  const commitQuote = useCallback(() => {
    if (!quotePopup || !onQuoteSelection) return;
    onQuoteSelection(quotePopup.text);
    dismissQuotePopup();
  }, [dismissQuotePopup, onQuoteSelection, quotePopup]);

  const commitScratch = useCallback(() => {
    if (!quotePopup || !onOpenScratchSelection) return;
    onOpenScratchSelection(quotePopup.text);
    dismissQuotePopup();
  }, [dismissQuotePopup, onOpenScratchSelection, quotePopup]);

  return (
    <div
      className="relative h-full min-h-0 w-full overflow-hidden outline-none"
      tabIndex={-1}
      onPointerDownCapture={(e) => {
        if (exited || spawnError) return;
        if (e.button !== 0) return;
        focusTerminal();
      }}
    >
      <div ref={containerRef} className="h-full min-h-0 w-full cursor-text overflow-hidden px-1 py-1" />
      {quotePopup && (onQuoteSelection || onOpenScratchSelection) ? (
        <SelectionQuotePopover
          anchor={quotePopup.anchor}
          onQuote={commitQuote}
          onOpenScratch={onOpenScratchSelection ? commitScratch : undefined}
        />
      ) : null}
      {(exited || spawnError) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface-card backdrop-blur-sm">
          <span className="text-xs text-status-warning">
            {spawnError ? `无法启动终端：${spawnError}` : "终端已退出"}
          </span>
          <button
            type="button"
            onClick={restart}
            className="rounded border border-border px-3 py-1 text-xs text-text-subtle hover:border-text-subtle hover:text-text-primary"
          >
            重新启动
          </button>
        </div>
      )}
    </div>
  );
}
