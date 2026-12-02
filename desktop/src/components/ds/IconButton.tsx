import { forwardRef, type ButtonHTMLAttributes } from "react";

export type IconButtonVariant = "ghost" | "subtle" | "danger-ghost";
export type IconButtonSize = "xs" | "sm" | "md";

export type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  active?: boolean;
};

const SIZE_CLASS: Record<IconButtonSize, string> = {
  xs: "h-6 w-6 rounded-md",
  sm: "h-7 w-7 rounded-[7px]",
  md: "h-8 w-8 rounded-lg",
};

const VARIANT_CLASS: Record<IconButtonVariant, string> = {
  ghost:
    "border border-transparent bg-transparent text-text-subtle hover:bg-[var(--ds-icon-btn-hover)] hover:text-text-strong active:bg-[var(--ds-icon-btn-active)]",
  subtle:
    "border border-[var(--ds-input-border)] bg-[var(--ds-subtle-btn-bg)] text-text-muted [box-shadow:var(--ds-subtle-btn-shadow)] hover:bg-[var(--ds-subtle-btn-bg-hover)] hover:text-text-strong",
  "danger-ghost":
    "border border-transparent bg-transparent text-text-faint hover:bg-[var(--ds-danger-hover-bg)] hover:text-[var(--ds-danger-fg)]",
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { variant = "ghost", size = "sm", active = false, type = "button", className = "", ...rest },
  ref,
) {
  const activeClass = active
    ? "bg-[var(--ds-icon-btn-active)] text-text-strong"
    : "";

  return (
    <button
      ref={ref}
      type={type}
      className={`inline-flex shrink-0 items-center justify-center transition-colors duration-fast ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--settings-accent-focus)] disabled:pointer-events-none disabled:opacity-35 ${SIZE_CLASS[size]} ${VARIANT_CLASS[variant]} ${activeClass} ${className}`.trim()}
      {...rest}
    />
  );
});
