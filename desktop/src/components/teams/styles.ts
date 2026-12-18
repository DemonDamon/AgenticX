/** 团队空间各组件共用的按钮与输入框样式，与设置页凭据面板保持一致。 */
export const PRIMARY_BUTTON_CLASS =
  "inline-flex items-center justify-center rounded-md bg-[var(--ui-btn-primary-bg)] px-3 py-1.5 text-xs font-medium text-[var(--ui-btn-primary-text)] transition hover:bg-[var(--ui-btn-primary-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40";

export const SECONDARY_BUTTON_CLASS =
  "rounded-md border border-border px-3 py-1.5 text-xs text-text-subtle transition hover:bg-surface-hover hover:text-text-strong disabled:opacity-40";

export const DANGER_BUTTON_CLASS =
  "rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-rose-500 disabled:opacity-40";

export const SMALL_BUTTON_CLASS =
  "rounded-md border border-border px-2 py-1 text-[11px] text-text-subtle transition hover:bg-surface-hover hover:text-text-primary disabled:opacity-40";

export const FIELD_CLASS =
  "mt-1 w-full rounded-md border border-border bg-surface-card-strong px-2 py-1.5 text-sm text-text-primary outline-none placeholder:text-text-faint disabled:text-text-muted";

export const MODAL_PANEL_CLASS = "w-full max-w-[min(92vw,560px)] bg-[var(--surface-base-fallback)]";
