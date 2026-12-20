import type { ProcessPrimaryKind } from "./react-process-summary";

type IconProps = {
  className?: string;
  size?: number;
};

function baseProps(size: number, className: string) {
  return {
    xmlns: "http://www.w3.org/2000/svg",
    viewBox: "0 0 18 18",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.55,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className: `shrink-0 ${className}`.trim(),
    "aria-hidden": true as const,
  };
}

/** Open chronometer ring with a crisp dial hand and spark node. */
export function TaskTimerIcon({ className = "", size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12.3 3.2A6.5 6.5 0 1 0 15.2 7.2" />
      <path d="M9 5.3v3.8l2.5 1.5" />
      <circle cx="14.1" cy="3.9" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Open squircle ring with an asymmetric completion stroke. */
export function TaskDoneIcon({ className = "", size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M10.4 2.7H6.2a3.5 3.5 0 0 0-3.5 3.5v5.6a3.5 3.5 0 0 0 3.5 3.5h5.6a3.5 3.5 0 0 0 3.5-3.5V9.2" />
      <path d="M6.4 9.1l2.2 2.2 6.1-6.5" />
    </svg>
  );
}

/** Sleek dual-spark glyph for reasoning rows (zero crossing strokes, crisp at 14-15px). */
export function ThinkingOrbitIcon({ className = "", size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M7.6 4.5C7.9 7.5 9.7 9.3 12.7 9.6C9.7 9.9 7.9 11.7 7.6 14.7C7.3 11.7 5.5 9.9 2.5 9.6C5.5 9.3 7.3 7.5 7.6 4.5Z" />
      <path
        d="M13.8 2.2C13.95 3.35 14.55 3.95 15.7 4.1C14.55 4.25 13.95 4.85 13.8 6C13.65 4.85 13.05 4.25 11.9 4.1C13.05 3.95 13.65 3.35 13.8 2.2Z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

/** Precision squircle terminal badge with chevron prompt and baseline cursor. */
export function CommandMarkIcon({ className = "", size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="2.2" y="2.8" width="13.6" height="12.4" rx="3.4" />
      <path d="M5.6 7.1l2.3 1.9-2.3 1.9" />
      <path d="M9.4 10.9h3" />
    </svg>
  );
}

/** Folded-corner document with balanced text rules. */
export function ReadFileIcon({ className = "", size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M10.3 2.4H5.7a2.1 2.1 0 0 0-2.1 2.1v9a2.1 2.1 0 0 0 2.1 2.1h6.6a2.1 2.1 0 0 0 2.1-2.1V6.5l-4.1-4.1Z" />
      <path d="M10.2 2.4v3.2a1 1 0 0 0 1 1h3.2" />
      <path d="M6.4 9.7h5.2" />
      <path d="M6.4 12.5h3.4" />
    </svg>
  );
}

/** Minimal drafting stylus nib with a precision baseline. */
export function EditFileIcon({ className = "", size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M11.6 3.1a1.7 1.7 0 0 1 2.4 2.4L6.8 12.7l-3.4.9.9-3.4 7.3-7.1Z" />
      <path d="M10.4 4.3l2.4 2.4" />
      <path d="M9.8 14.9h4.8" />
    </svg>
  );
}

/** Focus lens with subtle crosshair core. */
export function SearchRadarIcon({ className = "", size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="8.1" cy="8.1" r="4.9" />
      <circle cx="8.1" cy="8.1" r="1" fill="currentColor" stroke="none" />
      <path d="M11.7 11.7l3.4 3.4" />
    </svg>
  );
}

/** Meridian sphere crossed by a light orbital ring. */
export function WebOrbitIcon({ className = "", size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="9" cy="9" r="6.2" />
      <ellipse cx="9" cy="9" rx="2.7" ry="6.2" />
      <path d="M3.1 9h11.8" />
    </svg>
  );
}

/** Modular hex-node icon for general tool invocations. */
export function ToolNodeIcon({ className = "", size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M9 2.4l5.4 3.1v6.2L9 14.8l-5.4-3.1V5.5L9 2.4Z" />
      <circle cx="9" cy="8.6" r="1.7" />
    </svg>
  );
}

/** Clean overlapping rounded-rect stack for copy controls. */
export function CopyGlyphIcon({ className = "", size = 14 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="6.4" y="6.4" width="8.2" height="8.2" rx="2.1" />
      <path d="M4.6 11.4H4.2a1.8 1.8 0 0 1-1.8-1.8V4.2a1.8 1.8 0 0 1 1.8-1.8h5.4a1.8 1.8 0 0 1 1.8 1.8v.4" />
    </svg>
  );
}

/** Minimal two-segment check mark for copied confirmation. */
export function CheckGlyphIcon({ className = "", size = 14 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M4.1 9.3l3.1 3.1 6.7-6.8" />
    </svg>
  );
}

/** Opposing diagonal arrows to expand a clipped output card. */
export function ExpandToggleIcon({ className = "", size = 14 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M10.8 3.6h3.6v3.6" />
      <path d="M14.4 3.6L9.9 8.1" />
      <path d="M7.2 14.4H3.6v-3.6" />
      <path d="M3.6 14.4l4.5-4.5" />
    </svg>
  );
}

/** Inward opposing diagonal arrows to collapse an expanded output card. */
export function CollapseToggleIcon({ className = "", size = 14 }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M13.8 7.6h-3.4V4.2" />
      <path d="M10.4 7.6l4-4" />
      <path d="M4.2 10.4h3.4v3.4" />
      <path d="M7.6 10.4l-4 4" />
    </svg>
  );
}

/** Slim directional chevron with smooth rotation. */
export function ProcessChevronIcon({
  direction,
  className = "",
  size = 13,
}: {
  direction: "right" | "down" | "up";
  className?: string;
  size?: number;
}) {
  const rotation =
    direction === "down" ? "rotate-90" : direction === "up" ? "-rotate-90" : "rotate-0";
  return (
    <svg
      {...baseProps(
        size,
        `transition-transform duration-150 ${rotation} ${className}`.trim(),
      )}
    >
      <path d="M6.8 4.4l4.4 4.6-4.4 4.6" />
    </svg>
  );
}

/** Selects the custom monochrome category icon for a process step or batch. */
export function ProcessCategoryIcon({
  kind,
  className = "",
  size = 15,
}: {
  kind: ProcessPrimaryKind;
  className?: string;
  size?: number;
}) {
  switch (kind) {
    case "command":
      return <CommandMarkIcon className={className} size={size} />;
    case "read":
      return <ReadFileIcon className={className} size={size} />;
    case "edit":
      return <EditFileIcon className={className} size={size} />;
    case "search":
      return <SearchRadarIcon className={className} size={size} />;
    case "web":
      return <WebOrbitIcon className={className} size={size} />;
    default:
      return <ToolNodeIcon className={className} size={size} />;
  }
}
