export const PRV_OVERLAY_ATTR = "data-near-prv-overlay";

export type PrvBBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type PrvHighlightOptions = {
  index?: number;
  bbox?: PrvBBox;
  stepIndex: number;
  label: string;
  color?: string;
  durationMs?: number;
};

export type PrvHighlightResult = {
  ok: boolean;
  error?: string;
  bbox?: PrvBBox;
  removed?: number;
};

const DEFAULT_HIGHLIGHT_COLOR = "#FF3B30";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseBBox(raw: unknown): PrvBBox | undefined {
  if (!isRecord(raw)) return undefined;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return undefined;
  return { x, y, width, height };
}

export function parsePrvHighlightResult(raw: unknown): PrvHighlightResult {
  let value: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return { ok: false, error: "empty_result" };
    try {
      value = JSON.parse(text);
    } catch {
      return { ok: false, error: "invalid_json" };
    }
  }
  if (!isRecord(value)) return { ok: false, error: "invalid_result" };
  const bbox = parseBBox(value.bbox);
  const removed = typeof value.removed === "number" ? value.removed : undefined;
  return {
    ok: value.ok === true,
    error: value.error != null ? String(value.error) : undefined,
    bbox,
    removed,
  };
}

export function browserPrvHighlightJs(options: PrvHighlightOptions): string {
  const payload = {
    index: options.index,
    bbox: options.bbox,
    stepIndex: options.stepIndex,
    label: options.label,
    color: options.color ?? DEFAULT_HIGHLIGHT_COLOR,
    durationMs: options.durationMs,
    attr: PRV_OVERLAY_ATTR,
  };
  return `(() => {
    const opts = ${JSON.stringify(payload)};
    const attr = opts.attr;
    const existing = document.querySelectorAll("[" + attr + '="1"]');
    for (let i = 0; i < existing.length; i += 1) {
      const node = existing[i];
      if (node && node.parentNode) node.parentNode.removeChild(node);
    }
    const roundBox = (box) => ({
      x: Math.round(Number(box.x) || 0),
      y: Math.round(Number(box.y) || 0),
      width: Math.round(Number(box.width) || 0),
      height: Math.round(Number(box.height) || 0),
    });
    let bbox = null;
    if (typeof opts.index === "number") {
      const el = document.querySelector('[data-near-agent-idx="' + opts.index + '"]');
      if (el && typeof el.getBoundingClientRect === "function") {
        const rect = el.getBoundingClientRect();
        bbox = roundBox({
          x: rect.left != null ? rect.left : rect.x,
          y: rect.top != null ? rect.top : rect.y,
          width: rect.width,
          height: rect.height,
        });
      }
    }
    if (!bbox && opts.bbox) {
      bbox = roundBox(opts.bbox);
    }
    if (!bbox) {
      return JSON.stringify({ ok: false, error: "target_not_found" });
    }
    const color = opts.color || "#FF3B30";
    const root = document.createElement("div");
    root.setAttribute(attr, "1");
    root.style.position = "fixed";
    root.style.left = "0";
    root.style.top = "0";
    root.style.width = "100%";
    root.style.height = "100%";
    root.style.pointerEvents = "none";
    root.style.zIndex = "2147483646";
    root.style.margin = "0";
    root.style.padding = "0";
    root.style.border = "none";
    root.style.background = "transparent";
    const ring = document.createElement("div");
    ring.setAttribute(attr, "ring");
    ring.style.position = "fixed";
    ring.style.left = bbox.x + "px";
    ring.style.top = bbox.y + "px";
    ring.style.width = bbox.width + "px";
    ring.style.height = bbox.height + "px";
    ring.style.boxSizing = "border-box";
    ring.style.border = "3px solid " + color;
    ring.style.borderRadius = "10px";
    ring.style.boxShadow = "0 0 0 2px rgba(255,255,255,0.92), 0 0 16px " + color;
    ring.style.pointerEvents = "none";
    ring.style.background = "transparent";
    const badge = document.createElement("div");
    badge.setAttribute(attr, "badge");
    badge.style.position = "fixed";
    badge.style.left = bbox.x + "px";
    badge.style.top = Math.max(0, bbox.y - 28) + "px";
    badge.style.pointerEvents = "none";
    badge.style.display = "inline-flex";
    badge.style.alignItems = "center";
    badge.style.gap = "6px";
    badge.style.padding = "2px 10px";
    badge.style.borderRadius = "999px";
    badge.style.background = color;
    badge.style.color = "#ffffff";
    badge.style.font = "600 12px/20px -apple-system, BlinkMacSystemFont, sans-serif";
    badge.style.boxShadow = "0 1px 4px rgba(0,0,0,0.35)";
    badge.style.whiteSpace = "nowrap";
    badge.textContent = String(opts.stepIndex) + " · " + String(opts.label || "");
    root.appendChild(ring);
    root.appendChild(badge);
    document.documentElement.appendChild(root);
    if (typeof opts.durationMs === "number" && opts.durationMs > 0) {
      setTimeout(function () {
        const nodes = document.querySelectorAll("[" + attr + '="1"]');
        for (let i = 0; i < nodes.length; i += 1) {
          const node = nodes[i];
          if (node && node.parentNode) node.parentNode.removeChild(node);
        }
      }, opts.durationMs);
    }
    return JSON.stringify({ ok: true, bbox: bbox });
  })()`;
}

export function browserPrvClearHighlightJs(): string {
  return `(() => {
    const attr = ${JSON.stringify(PRV_OVERLAY_ATTR)};
    const nodes = document.querySelectorAll("[" + attr + '="1"]');
    let removed = 0;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node && node.parentNode) {
        node.parentNode.removeChild(node);
        removed += 1;
      }
    }
    return JSON.stringify({ ok: true, removed: removed });
  })()`;
}
