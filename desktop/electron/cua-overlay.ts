/**
 * Full-screen transparent click-through annotation overlay for Near CUA.
 *
 * Author: Damon Li
 */

import { BrowserWindow, screen } from "electron";

export type OverlayAnnotationKind = "ring" | "box" | "callout";

export type OverlayBBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type OverlayAnnotation = {
  id?: string;
  kind: OverlayAnnotationKind;
  bbox: OverlayBBox;
  stepIndex?: number;
  label: string;
  color?: string;
  durationMs?: number;
};

export type OverlayWindowLike = {
  setIgnoreMouseEvents: (ignore: boolean, options?: { forward?: boolean }) => void;
  loadURL?: (url: string) => Promise<void> | void;
  show?: () => void;
  showInactive?: () => void;
  hide?: () => void;
  close?: () => void;
  destroy?: () => void;
  isDestroyed?: () => boolean;
};

export type CuaOverlayManagerOptions = {
  createWindow?: () => OverlayWindowLike;
};

const DEFAULT_OVERLAY_COLOR = "#22d3ee";
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const NAMED_COLORS = new Set([
  "black",
  "white",
  "red",
  "green",
  "blue",
  "yellow",
  "orange",
  "purple",
  "cyan",
  "magenta",
  "gray",
  "grey",
]);

export function escapeOverlayHtml(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeOverlayColor(color: string | undefined): string {
  const raw = String(color ?? "").trim();
  if (!raw) return DEFAULT_OVERLAY_COLOR;
  if (HEX_COLOR_RE.test(raw)) return raw;
  const named = raw.toLowerCase();
  if (NAMED_COLORS.has(named)) return named;
  return DEFAULT_OVERLAY_COLOR;
}

function annotationKindClass(kind: OverlayAnnotationKind): string {
  switch (kind) {
    case "ring":
      return "cua-overlay-ring";
    case "box":
      return "cua-overlay-box";
    case "callout":
      return "cua-overlay-callout";
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function renderAnnotationMarkup(annotation: OverlayAnnotation): string {
  const kindClass = annotationKindClass(annotation.kind);
  const color = sanitizeOverlayColor(annotation.color);
  const label = escapeOverlayHtml(annotation.label);
  const x = Number.isFinite(annotation.bbox.x) ? annotation.bbox.x : 0;
  const y = Number.isFinite(annotation.bbox.y) ? annotation.bbox.y : 0;
  const width = Number.isFinite(annotation.bbox.width) ? annotation.bbox.width : 0;
  const height = Number.isFinite(annotation.bbox.height) ? annotation.bbox.height : 0;
  const step =
    typeof annotation.stepIndex === "number" && Number.isFinite(annotation.stepIndex)
      ? `<span class="cua-overlay-step">${escapeOverlayHtml(String(annotation.stepIndex))}</span>`
      : "";
  const idAttr = annotation.id ? ` data-annotation-id="${escapeOverlayHtml(annotation.id)}"` : "";
  return (
    `<div class="cua-overlay-item ${kindClass}"${idAttr} data-kind="${kindClass}" ` +
    `style="left:${x}px;top:${y}px;width:${width}px;height:${height}px;--cua-overlay-color:${color}">` +
    `<div class="cua-overlay-shape ${kindClass}-shape"></div>` +
    `<div class="cua-overlay-label">${step}${label}</div>` +
    `</div>`
  );
}

export function buildOverlayHtml(annotations: OverlayAnnotation[]): string {
  const items = annotations.map((annotation) => renderAnnotationMarkup(annotation)).join("");
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: transparent; overflow: hidden; }
  .cua-overlay-root { position: fixed; inset: 0; pointer-events: none; }
  .cua-overlay-item { position: absolute; box-sizing: border-box; pointer-events: none; }
  .cua-overlay-shape { position: absolute; inset: 0; box-sizing: border-box; }
  .cua-overlay-ring .cua-overlay-ring-shape {
    border: 3px solid var(--cua-overlay-color);
    border-radius: 999px;
    box-shadow: 0 0 0 4px rgba(34, 211, 238, 0.25);
  }
  .cua-overlay-box .cua-overlay-box-shape {
    border: 3px solid var(--cua-overlay-color);
    border-radius: 6px;
  }
  .cua-overlay-callout .cua-overlay-callout-shape {
    border: 2px dashed var(--cua-overlay-color);
    border-radius: 8px;
  }
  .cua-overlay-label {
    position: absolute;
    left: 0;
    top: -28px;
    max-width: 280px;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.88);
    color: #f8fafc;
    font: 12px/20px ui-sans-serif, system-ui, sans-serif;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cua-overlay-step {
    display: inline-block;
    margin-right: 6px;
    font-weight: 700;
  }
</style>
</head>
<body>
  <div class="cua-overlay-root">${items}</div>
</body>
</html>`;
}

function createDefaultOverlayWindow(): OverlayWindowLike {
  const bounds = screen.getPrimaryDisplay().bounds;
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    fullscreenable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    backgroundColor: "#00000000",
  });
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setAlwaysOnTop(true, "screen-saver");
  return win;
}

function annotationKey(annotation: OverlayAnnotation, fallbackIndex: number): string {
  if (annotation.id && annotation.id.trim()) return annotation.id.trim();
  return `anon-${fallbackIndex}-${annotation.kind}-${annotation.bbox.x}-${annotation.bbox.y}`;
}

export class CuaOverlayManager {
  private readonly createWindow: () => OverlayWindowLike;
  private window: OverlayWindowLike | null = null;
  private readonly annotations = new Map<string, OverlayAnnotation>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private nextAnon = 0;

  constructor(options: CuaOverlayManagerOptions = {}) {
    this.createWindow = options.createWindow ?? createDefaultOverlayWindow;
  }

  showAnnotation(annotation: OverlayAnnotation): void {
    const win = this.ensureWindow();
    const key = annotationKey(annotation, this.nextAnon++);
    const stored: OverlayAnnotation = { ...annotation, id: annotation.id ?? key };
    this.annotations.set(key, stored);
    this.armAutoClear(key, stored.durationMs);
    this.render(win);
    if (typeof win.showInactive === "function") {
      win.showInactive();
    } else if (typeof win.show === "function") {
      win.show();
    }
  }

  clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.annotations.clear();
    if (this.window && !(this.window.isDestroyed?.() ?? false)) {
      this.render(this.window);
      this.window.hide?.();
    }
  }

  destroy(): void {
    this.clearAll();
    if (this.window && !(this.window.isDestroyed?.() ?? false)) {
      if (typeof this.window.destroy === "function") {
        this.window.destroy();
      } else {
        this.window.close?.();
      }
    }
    this.window = null;
  }

  getActiveAnnotations(): OverlayAnnotation[] {
    return Array.from(this.annotations.values());
  }

  private ensureWindow(): OverlayWindowLike {
    if (this.window && !(this.window.isDestroyed?.() ?? false)) {
      return this.window;
    }
    const win = this.createWindow();
    win.setIgnoreMouseEvents(true, { forward: true });
    this.window = win;
    return win;
  }

  private armAutoClear(key: string, durationMs: number | undefined): void {
    const existing = this.timers.get(key);
    if (existing) clearTimeout(existing);
    this.timers.delete(key);
    if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      this.timers.delete(key);
      this.annotations.delete(key);
      if (this.window && !(this.window.isDestroyed?.() ?? false)) {
        this.render(this.window);
        if (this.annotations.size === 0) this.window.hide?.();
      }
    }, durationMs);
    this.timers.set(key, timer);
  }

  private render(win: OverlayWindowLike): void {
    const html = buildOverlayHtml(this.getActiveAnnotations());
    const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    void win.loadURL?.(url);
  }
}
