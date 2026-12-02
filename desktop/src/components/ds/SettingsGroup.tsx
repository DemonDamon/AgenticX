import type { ReactNode } from "react";

export type SettingsGroupCardProps = {
  children: ReactNode;
  padded?: boolean;
  divided?: boolean;
  className?: string;
};

/**
 * macOS Settings-style grouped surface card with refined hairline border and soft elevation.
 */
export function SettingsGroupCard({
  children,
  padded = true,
  divided = false,
  className = "",
}: SettingsGroupCardProps) {
  return (
    <div
      className={`rounded-xl border border-[var(--ds-group-border)] bg-[var(--ds-group-bg)] [box-shadow:var(--ds-group-shadow)] ${
        padded ? "p-4" : ""
      } ${divided ? "divide-y divide-border-muted overflow-hidden" : ""} ${className}`.trim()}
    >
      {children}
    </div>
  );
}

export type SettingsInputClassOptions = {
  extraPaddingRight?: string;
};

export const SETTINGS_INPUT_CLASS =
  "h-8 w-full rounded-lg border border-[var(--ds-input-border)] bg-[var(--ds-input-bg)] px-2.5 text-[13px] text-text-primary [box-shadow:var(--ds-input-shadow)] transition-[border-color,box-shadow] duration-fast ease-out placeholder:text-text-faint hover:border-[var(--ds-input-border-hover)] focus:border-[var(--settings-accent-border-strong)] focus:outline-none focus:[box-shadow:var(--ds-input-focus-ring)]";
