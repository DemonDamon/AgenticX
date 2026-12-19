/** 团队空间各组件共用的按钮与输入框样式，统一工作台微高光质感。 */
export const PRIMARY_BUTTON_CLASS =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-[var(--ui-btn-primary-bg)] px-3.5 text-[13px] font-medium text-[var(--ui-btn-primary-text)] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_1px_2px_rgba(0,0,0,0.18)] transition hover:bg-[var(--ui-btn-primary-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40";

export const SECONDARY_BUTTON_CLASS =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-cardSolid px-3 text-[13px] font-medium text-text-primary transition hover:border-border-strong hover:bg-surface-cardSolidHover disabled:opacity-40";

export const DANGER_BUTTON_CLASS =
  "inline-flex h-8 items-center justify-center rounded-lg bg-rose-600 px-3.5 text-[13px] font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.16)] transition hover:bg-rose-500 disabled:opacity-40";

export const SMALL_BUTTON_CLASS =
  "inline-flex h-7 items-center justify-center rounded-lg border border-border bg-surface-card px-2.5 text-[12px] text-text-muted transition hover:border-border-strong hover:bg-surface-hover hover:text-text-strong disabled:opacity-40";

export const FIELD_CLASS =
  "mt-1.5 w-full rounded-lg border border-border bg-surface-card px-3 py-2 text-[13px] text-text-primary outline-none transition placeholder:text-text-faint focus:border-border-strong focus:bg-surface-cardSolid disabled:text-text-muted";

export const MODAL_PANEL_CLASS = "w-full max-w-[min(92vw,560px)] bg-[var(--surface-popover)]";
