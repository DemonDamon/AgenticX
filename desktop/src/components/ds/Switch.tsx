import type { ReactNode } from "react";

export type SwitchProps = {
  checked: boolean;
  onChange: () => void;
  ariaLabel: string;
  label?: ReactNode;
  labelPosition?: "left" | "right";
  disabled?: boolean;
  className?: string;
};

/**
 * macOS-proportioned toggle switch (32x18 track, 14x14 crisp white thumb).
 * Inline label keeps horizontal baseline alignment across toolbars and headers.
 */
export function Switch({
  checked,
  onChange,
  ariaLabel,
  label,
  labelPosition = "left",
  disabled = false,
  className = "",
}: SwitchProps) {
  const control = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onChange}
      className={`relative inline-flex h-[18px] w-[32px] shrink-0 cursor-pointer items-center rounded-full p-[2px] transition-colors duration-normal ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--settings-accent-focus)] focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-45 ${
        checked ? "bg-btnPrimary" : "bg-[var(--ui-switch-track-off)]"
      }`}
    >
      <span
        aria-hidden
        className={`pointer-events-none block h-[14px] w-[14px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.22)] transition-transform duration-normal ease-out ${
          checked ? "translate-x-[14px]" : "translate-x-0"
        }`}
      />
    </button>
  );

  if (!label) {
    return <span className={`inline-flex items-center ${className}`.trim()}>{control}</span>;
  }

  return (
    <label
      className={`inline-flex cursor-pointer select-none items-center gap-2 text-[12px] font-medium text-text-muted ${
        disabled ? "cursor-not-allowed opacity-50" : ""
      } ${className}`.trim()}
    >
      {labelPosition === "left" ? <span>{label}</span> : null}
      {control}
      {labelPosition === "right" ? <span>{label}</span> : null}
    </label>
  );
}
