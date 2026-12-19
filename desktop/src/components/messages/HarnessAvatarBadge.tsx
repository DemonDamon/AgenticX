import { useTranslation } from "react-i18next";

import { HarnessMark } from "../harness/HarnessMark";
import {
  harnessBadgeFallbackLabel,
  harnessBadgeI18nKey,
  resolveMessageHarnessId,
  canonicalizeHarnessId,
} from "../../utils/harness-display";
import { BUILTIN_HARNESS_ID } from "../../utils/preferred-harness";

type Props = {
  harnessId?: string | null;
  metadata?: Record<string, unknown> | null;
  className?: string;
};

/** 24px chip → 12px radius; nest cutout uses radius+gap in CSS. */
export const HARNESS_CHIP_PX = 24;

/**
 * Grok-style harness mark nested in a concave cutout on the user-bubble
 * top-right. Chip center sits on the corner; mounted as a sibling of the masked
 * orange fill (.agx-im-user-bubble--harness-nest) so the cutout cannot
 * clip it. ~1/4 of the chip nests in the missing corner with a small gap.
 */
export function HarnessAvatarBadge({
  harnessId,
  metadata,
  className = "",
}: Props) {
  const { t } = useTranslation("chat");
  const resolved =
    (harnessId && String(harnessId).trim()) ||
    resolveMessageHarnessId(metadata ?? undefined);
  if (!resolved) return null;

  const id = canonicalizeHarnessId(resolved) || BUILTIN_HARNESS_ID;
  const label = t(harnessBadgeI18nKey(id), {
    name: harnessBadgeFallbackLabel(id),
    defaultValue: harnessBadgeFallbackLabel(id),
  });

  return (
    <span
      data-harness-avatar-badge={id}
      data-harness-badge-corner=""
      title={label}
      aria-label={label}
      className={`pointer-events-auto absolute -right-3 -top-3 z-[3] inline-flex h-6 w-6 items-center justify-center overflow-hidden rounded-full border border-border bg-[var(--shell-canvas,var(--surface-base))] p-[3px] text-text-strong shadow-[0_1px_2px_rgba(0,0,0,0.14)] ${className}`}
    >
      <HarnessMark
        harnessId={id}
        size={18}
        className={`h-[18px] w-[18px]${id === BUILTIN_HARNESS_ID ? " agx-brand-mark" : ""}`}
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}
