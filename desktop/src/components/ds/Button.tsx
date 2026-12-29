import type { ButtonHTMLAttributes } from "react";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
};

const SIZE_CLASS: Record<Size, string> = {
  sm: "h-7 px-2.5 text-[12px]",
  md: "h-8 px-3 text-[13px]",
};

const VARIANT_CLASS: Record<Variant, string> = {
  primary:
    "bg-[var(--ui-btn-primary-bg)] text-[var(--ui-btn-primary-text)] shadow-[0_1px_2px_rgba(0,0,0,0.12)] hover:bg-[var(--ui-btn-primary-bg-hover)]",
  secondary:
    "border border-[var(--ds-input-border)] bg-[var(--ds-input-bg)] text-text-primary [box-shadow:var(--ds-input-shadow)] hover:border-[var(--ds-input-border-hover)] hover:bg-surface-hover",
  ghost:
    "border border-border bg-transparent text-text-muted hover:border-border-strong hover:bg-surface-hover hover:text-text-strong",
  danger: "bg-rose-600 text-white hover:bg-rose-500",
};

export function Button({
  className = "",
  variant = "ghost",
  size = "md",
  type = "button",
  ...rest
}: Props) {
  return (
    <button
      type={type}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg font-medium outline-none transition-[background-color,border-color,color,box-shadow] duration-150 focus-visible:[box-shadow:var(--ds-input-focus-ring)] disabled:cursor-not-allowed disabled:opacity-40 ${SIZE_CLASS[size]} ${VARIANT_CLASS[variant]} ${className}`.trim()}
      {...rest}
    />
  );
}
