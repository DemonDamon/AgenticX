import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Placement = "above" | "below";

/** Flip when the preferred side would clip into the window chrome / viewport edge. */
export function pickHoverTipPlacement(
  preferred: Placement,
  anchor: { top: number; bottom: number },
  viewportHeight: number,
  tipHeight = 40,
  gap = 8,
  edgePad = 8,
): Placement {
  const need = tipHeight + gap + edgePad;
  if (preferred === "above" && anchor.top < need) return "below";
  if (preferred === "below" && viewportHeight - anchor.bottom < need) return "above";
  return preferred;
}

/** Keep a fixed tip inside the viewport horizontally (pane overflow-x-hidden otherwise clips it). */
export function clampHoverTipLeft(
  x: number,
  viewportWidth: number,
  tipWidth = 120,
  edgePad = 12,
): number {
  const half = tipWidth / 2;
  const min = edgePad + half;
  const max = Math.max(min, viewportWidth - edgePad - half);
  return Math.min(max, Math.max(min, x));
}

type Props = {
  label: string;
  /** Show delay; native `title` is often ~500–1000ms and cannot be tuned. */
  delayMs?: number;
  /** Keep wrapper inline for @file chips inside message text. */
  inline?: boolean;
  /** Tooltip horizontal anchor; `end` keeps the bubble inside narrow right-aligned rows. */
  tooltipAlign?: "center" | "end";
  /** Default sits above the target; `below` is for composer chips. */
  placement?: Placement;
  /** Extra classes on the hover target wrapper (e.g. `w-full min-w-0` for block text). */
  className?: string;
  /** `dark` renders the black bubble used over colored canvas controls. */
  tone?: "surface" | "dark";
  children: ReactNode;
};

export function HoverTip({
  label,
  delayMs = 280,
  inline = false,
  tooltipAlign = "center",
  placement = "above",
  className,
  tone = "surface",
  children,
}: Props) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ x: number; y: number; placement: Placement } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);

  const clearTimer = () => {
    if (timerRef.current != null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const updateCoords = () => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const resolved = pickHoverTipPlacement(placement, rect, window.innerHeight);
    const y = resolved === "below" ? rect.bottom : rect.top;
    if (tooltipAlign === "end") {
      setCoords({ x: rect.right, y, placement: resolved });
    } else {
      setCoords({
        x: clampHoverTipLeft(rect.left + rect.width / 2, window.innerWidth),
        y,
        placement: resolved,
      });
    }
  };

  useEffect(() => () => clearTimer(), []);

  useEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    updateCoords();
    const reposition = () => updateCoords();
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open]);

  const tooltip =
    open && coords && label.trim()
      ? createPortal(
          <div
            role="tooltip"
            className={`pointer-events-none fixed w-max max-w-[min(360px,calc(100vw-24px))] break-all rounded-md px-2 py-1 text-left text-[11px] font-medium leading-tight tracking-[0.005em] ${
              tone === "dark"
                ? "z-[140] border border-white/10 bg-neutral-900/95 text-white shadow-[0_4px_12px_rgba(0,0,0,0.22)]"
                : "z-[100] border border-[var(--ds-tooltip-border)] bg-[var(--ds-tooltip-bg)] text-[var(--ds-tooltip-text)] [box-shadow:var(--ds-tooltip-shadow)] backdrop-blur-md"
            }`}
            style={{
              left: coords.x,
              top: coords.y,
              transform:
                tooltipAlign === "end"
                  ? coords.placement === "below"
                    ? "translate(-100%, 6px)"
                    : "translate(-100%, calc(-100% - 6px))"
                  : coords.placement === "below"
                    ? "translate(-50%, 6px)"
                    : "translate(-50%, calc(-100% - 6px))",
            }}
          >
            {label}
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <div
        ref={anchorRef}
        className={
          inline
            ? `relative inline align-baseline${className ? ` ${className}` : ""}`
            : `relative flex shrink-0 overflow-visible${className ? ` ${className}` : ""}`
        }
        onPointerEnter={() => {
          clearTimer();
          timerRef.current = setTimeout(() => {
            updateCoords();
            setOpen(true);
          }, delayMs);
        }}
        onPointerLeave={() => {
          clearTimer();
          setOpen(false);
        }}
      >
        {children}
      </div>
      {tooltip}
    </>
  );
}
