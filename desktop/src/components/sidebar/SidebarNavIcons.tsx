import type { SVGProps } from "react";

export type SidebarNavIconId =
  | "new-task"
  | "avatars"
  | "collab"
  | "teams"
  | "automation"
  | "wiki"
  | "market";

type IconProps = SVGProps<SVGSVGElement> & {
  /** Emphasize the secondary geometric fill layer when the nav item is active. */
  active?: boolean;
};

const BASE_SVG_PROPS = {
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.45,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

/**
 * Custom 16x16 optical-grid duotone icon set for Near Desktop sidebar navigation.
 * Uses currentColor + subtle fill-opacity layers so every glyph adapts cleanly
 * across dark, dim, and light themes without extra dependencies.
 */
export function SidebarNavIcon({
  id,
  active = false,
  className = "h-[15px] w-[15px] shrink-0",
  ...rest
}: IconProps & { id: SidebarNavIconId }) {
  const fillOpacity = active ? "var(--agx-nav-icon-fill-active, 0.24)" : "var(--agx-nav-icon-fill, 0.11)";

  switch (id) {
    case "new-task":
      // Soft rounded square + centered plus in the same 1.45px duotone family as the rest of the sidebar.
      return (
        <svg {...BASE_SVG_PROPS} className={className} {...rest}>
          <rect
            x="2.2"
            y="2.2"
            width="11.6"
            height="11.6"
            rx="3.4"
            fill="currentColor"
            style={{ fillOpacity }}
          />
          <path d="M8 5.25v5.5M5.25 8h5.5" />
        </svg>
      );
    case "avatars":
      // Isometric hexagonal prism + inner core echoing Near's cube mark (replaces generic sparkles).
      return (
        <svg {...BASE_SVG_PROPS} className={className} {...rest}>
          <polygon
            points="8,1.85 13.35,4.92 13.35,11.08 8,14.15 2.65,11.08 2.65,4.92"
            fill="currentColor"
            style={{ fillOpacity }}
          />
          <path d="M8 1.85v3.25M13.35 4.92 10.6 6.5M2.65 4.92 5.4 6.5" strokeOpacity={0.42} strokeWidth={1.15} />
          <circle
            cx="8"
            cy="8.05"
            r="1.95"
            fill="currentColor"
            fillOpacity={active ? 0.9 : 0.22}
          />
        </svg>
      );
    case "collab":
      // Structured project folder with two aligned plan lines.
      return (
        <svg {...BASE_SVG_PROPS} className={className} {...rest}>
          <path
            d="M2.1 4.55c0-.88.72-1.6 1.6-1.6h2.25l1.35 1.45h5c.88 0 1.6.72 1.6 1.6v5.75c0 .88-.72 1.6-1.6 1.6H3.7c-.88 0-1.6-.72-1.6-1.6V4.55Z"
            fill="currentColor"
            style={{ fillOpacity }}
          />
          <path d="M5.1 8.15h5.8" strokeOpacity={0.92} />
          <path d="M5.1 10.65h3.35" strokeOpacity={0.62} />
        </svg>
      );
    case "teams":
      // Overlapping twin collaboration rings + shared base arc (stays crisp at 16px).
      return (
        <svg {...BASE_SVG_PROPS} className={className} {...rest}>
          <circle cx="5.95" cy="6.15" r="2.9" fill="currentColor" style={{ fillOpacity }} />
          <circle cx="10.05" cy="6.15" r="2.9" fill="currentColor" style={{ fillOpacity }} />
          <path d="M2.9 13.05c.85-1.5 2.75-2.3 5.1-2.3s4.25.8 5.1 2.3" />
        </svg>
      );
    case "automation":
      // Compact dial + outer cycle advance arc to distinguish scheduled execution from a plain clock.
      return (
        <svg {...BASE_SVG_PROPS} className={className} {...rest}>
          <circle cx="7.75" cy="8.25" r="4.85" fill="currentColor" style={{ fillOpacity }} />
          <path d="M7.75 5.45v2.85l2.05 1.1" />
          <path d="M11.65 2.75a6.25 6.25 0 0 1 2.3 4.25" strokeOpacity={0.85} />
          <path d="M12.35 6.8l1.6.5.5-1.6" strokeOpacity={0.85} />
        </svg>
      );
    case "wiki":
      // Dual-page knowledge folio with right-page index strokes.
      return (
        <svg {...BASE_SVG_PROPS} className={className} {...rest}>
          <path
            d="M2.2 3.15h4.1c.94 0 1.7.76 1.7 1.7v8.25c-.4-.46-1.05-.72-1.7-.72H2.2V3.15Z"
            fill="currentColor"
            style={{ fillOpacity }}
          />
          <path d="M13.8 3.15H9.7c-.94 0-1.7.76-1.7 1.7v8.25c.4-.46 1.05-.72 1.7-.72h4.1V3.15Z" />
          <path d="M10.1 6.3h1.85M10.1 8.65h1.85" strokeOpacity={0.68} strokeWidth={1.25} />
        </svg>
      );
    case "market":
      // 2x2 modular grid with the top-right tile canted 14deg to express pluggable extensions.
      return (
        <svg {...BASE_SVG_PROPS} className={className} {...rest}>
          <rect x="2.3" y="8.65" width="4.65" height="4.65" rx="1.2" fill="currentColor" style={{ fillOpacity }} />
          <rect x="8.85" y="8.65" width="4.65" height="4.65" rx="1.2" fill="currentColor" style={{ fillOpacity }} />
          <rect x="2.3" y="2.7" width="4.65" height="4.65" rx="1.2" fill="currentColor" style={{ fillOpacity }} />
          <g transform="rotate(14 11.2 4.85)">
            <rect
              x="9.1"
              y="2.75"
              width="4.2"
              height="4.2"
              rx="1.1"
              fill="currentColor"
              fillOpacity={active ? 0.34 : 0.14}
            />
          </g>
        </svg>
      );
    default: {
      const _exhaustive: never = id;
      return _exhaustive;
    }
  }
}

export function SidebarMoreIcon({ className = "h-[15px] w-[15px] shrink-0", ...rest }: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden className={className} {...rest}>
      <circle cx="3.75" cy="8" r="1.05" />
      <circle cx="8" cy="8" r="1.05" />
      <circle cx="12.25" cy="8" r="1.05" />
    </svg>
  );
}

export function SidebarPinIcon({
  pinned = false,
  className = "h-3 w-3 shrink-0",
  ...rest
}: SVGProps<SVGSVGElement> & { pinned?: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill={pinned ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.45}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
      {...rest}
    >
      <path d="M9.6 2.4 13.6 6.4 12.1 7.9 9.5 7.2 6.9 9.8 7.4 12.2 6.1 13.5 3.4 10.8 2 14 3.4 12.6 0.7 9.9 2 8.6 4.4 9.1 7 6.5 6.3 3.9 7.8 2.4Z" />
    </svg>
  );
}
