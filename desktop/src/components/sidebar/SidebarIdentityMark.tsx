import { ChevronDown, ChevronRight, Clock, GitBranch } from "lucide-react";
import {
  BUNDLED_META_AVATAR_IM_ZOOM_CLASS,
  NEAR_CUBE_AVATAR_FIT_CLASS,
  isBundledMetaAvatarUrl,
  resolveBundledMetaAvatarUrl,
} from "../../constants/meta-avatar";
import { isNearCubePortraitUrl } from "../../utils/theme-portrait";
import {
  avatarDotColor,
  groupIconBg,
  resolveAvatarPaletteKey,
} from "../../utils/avatar-color";
import { HoverTip } from "../ds/HoverTip";
import { ThemedAvatarImage } from "../ds/ThemedAvatarImage";

export type SidebarAvatarIdentity = {
  id: string;
  name: string;
  avatarUrl?: string;
  color?: string | null;
};

type Props = {
  avatarId: string | null | undefined;
  label: string;
  avatars: readonly SidebarAvatarIdentity[];
  metaAvatarUrl: string;
  nestedChild?: boolean;
  hasChildren?: boolean;
  expanded?: boolean;
  collapseChildrenLabel?: string;
  expandChildrenLabel?: string;
  onToggleExpanded?: () => void;
};

function firstGlyph(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "A";
  return Array.from(trimmed)[0]?.toUpperCase() ?? "A";
}

/**
 * Compact 18x18 identity badge for sidebar session rows so all session titles
 * align cleanly on a single vertical rail without wide text pills.
 */
export function SidebarIdentityMark({
  avatarId,
  label,
  avatars,
  metaAvatarUrl,
  nestedChild = false,
  hasChildren = false,
  expanded = false,
  collapseChildrenLabel,
  expandChildrenLabel,
  onToggleExpanded,
}: Props) {
  const aid = String(avatarId ?? "").trim();

  let badge: JSX.Element;
  if (nestedChild) {
    badge = (
      <span className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center text-text-faint">
        <GitBranch aria-hidden className="h-3.5 w-3.5" strokeWidth={1.7} />
      </span>
    );
  } else if (!aid) {
    badge = (
      <span className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center overflow-hidden rounded-[5px]">
        <img
          src={metaAvatarUrl}
          alt=""
          className={`h-full w-full origin-center object-cover ${BUNDLED_META_AVATAR_IM_ZOOM_CLASS}`}
        />
      </span>
    );
  } else if (aid.startsWith("group:")) {
    badge = (
      <span
        className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] text-[10px] font-semibold leading-none text-white"
        style={{ backgroundColor: groupIconBg(aid) }}
        aria-hidden
      >
        {firstGlyph(label)}
      </span>
    );
  } else if (aid.startsWith("automation:")) {
    badge = (
      <span
        className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] bg-amber-500/15 text-amber-600 dark:text-amber-400"
        aria-hidden
      >
        <Clock className="h-3 w-3" strokeWidth={1.9} />
      </span>
    );
  } else {
    const avatar = avatars.find((item) => item.id === aid);
    const avatarUrl = String(avatar?.avatarUrl ?? "").trim();
    if (avatarUrl && (isBundledMetaAvatarUrl(avatarUrl) || isNearCubePortraitUrl(avatarUrl))) {
      const bundled = isBundledMetaAvatarUrl(avatarUrl);
      badge = (
        <span
          className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center overflow-hidden rounded-[5px]"
          data-avatar-fit={bundled ? "logo" : "cube"}
        >
          <img
            src={bundled ? resolveBundledMetaAvatarUrl(avatarUrl) : avatarUrl}
            alt=""
            className={`h-full w-full origin-center ${
              bundled
                ? `object-cover ${BUNDLED_META_AVATAR_IM_ZOOM_CLASS}`
                : NEAR_CUBE_AVATAR_FIT_CLASS
            }`}
          />
        </span>
      );
    } else if (avatarUrl) {
      badge = (
        <span className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center overflow-hidden rounded-[5px] bg-surface-card">
          <ThemedAvatarImage
            src={avatarUrl}
            alt=""
            className="h-full w-full object-cover"
          />
        </span>
      );
    } else {
      const paletteKey = resolveAvatarPaletteKey(aid, avatar?.color);
      badge = (
        <span
          className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[10px] font-semibold leading-none text-white"
          style={{ backgroundColor: avatarDotColor(paletteKey) }}
          aria-hidden
        >
          {firstGlyph(label)}
        </span>
      );
    }
  }

  if (hasChildren && onToggleExpanded) {
    return (
      <span
        role="button"
        tabIndex={-1}
        className="relative inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center"
        onClick={(e) => {
          e.stopPropagation();
          onToggleExpanded();
        }}
        aria-label={expanded ? collapseChildrenLabel : expandChildrenLabel}
      >
        <span className="inline-flex h-full w-full items-center justify-center transition-opacity group-hover/row:opacity-0">
          {badge}
        </span>
        <span
          aria-hidden
          className="pointer-events-none absolute -bottom-0.5 -right-0.5 h-[6px] w-[6px] rounded-full border border-surface-sidebar bg-text-faint transition-opacity group-hover/row:opacity-0"
        />
        <span className="absolute inset-0 inline-flex items-center justify-center rounded-[5px] bg-surface-cardStrong text-text-strong opacity-0 transition-opacity group-hover/row:opacity-100">
          {expanded ? (
            <ChevronDown aria-hidden className="h-3 w-3" strokeWidth={2} />
          ) : (
            <ChevronRight aria-hidden className="h-3 w-3" strokeWidth={2} />
          )}
        </span>
      </span>
    );
  }

  if (nestedChild) return badge;

  return (
    <HoverTip label={label} placement="above">
      <span className="inline-flex shrink-0 items-center justify-center">{badge}</span>
    </HoverTip>
  );
}
