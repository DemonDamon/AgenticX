import type {
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { ChevronDown } from "lucide-react";
import { SETTINGS_INPUT_CLASS } from "./SettingsGroup";

export type InputProps = InputHTMLAttributes<HTMLInputElement> & {
  mono?: boolean;
};

/**
 * Standard single-line text input (fixed h-8, zero outer margin).
 * Uses theme-aware --ds-input-* tokens so sibling inputs, selects and buttons
 * share the exact same 32px height and focus ring.
 */
export function Input({ mono = false, className = "", ...rest }: InputProps) {
  return (
    <input
      className={`${SETTINGS_INPUT_CLASS} disabled:cursor-not-allowed disabled:opacity-55 ${
        mono ? "font-mono text-[12.5px]" : ""
      } ${className}`.trim()}
      {...rest}
    />
  );
}

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  mono?: boolean;
};

/**
 * Standard multi-line textarea matching Input surface, border and focus ring.
 */
export function Textarea({ mono = false, className = "", ...rest }: TextareaProps) {
  return (
    <textarea
      className={`min-h-[84px] w-full rounded-lg border border-[var(--ds-input-border)] bg-[var(--ds-input-bg)] px-3 py-2 text-[13px] leading-relaxed text-text-primary [box-shadow:var(--ds-input-shadow)] transition-[border-color,box-shadow] duration-fast ease-out placeholder:text-text-faint hover:border-[var(--ds-input-border-hover)] focus:border-[var(--settings-accent-border-strong)] focus:outline-none focus:[box-shadow:var(--ds-input-focus-ring)] disabled:cursor-not-allowed disabled:opacity-55 ${
        mono ? "font-mono text-[12.5px]" : ""
      } ${className}`.trim()}
      {...rest}
    />
  );
}

export type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & {
  containerClassName?: string;
};

/**
 * Styled native select (fixed h-8, custom right chevron with proper padding).
 * Keeps native <select> semantics for accessibility, keyboard control and tests.
 */
export function Select({
  containerClassName = "",
  className = "",
  children,
  ...rest
}: SelectProps) {
  return (
    <span className={`relative inline-flex shrink-0 items-center ${containerClassName}`.trim()}>
      <select
        className={`h-8 appearance-none rounded-lg border border-[var(--ds-input-border)] bg-[var(--ds-input-bg)] pl-2.5 pr-8 text-[13px] text-text-primary [box-shadow:var(--ds-input-shadow)] transition-[border-color,box-shadow] duration-fast ease-out hover:border-[var(--ds-input-border-hover)] focus:border-[var(--settings-accent-border-strong)] focus:outline-none focus:[box-shadow:var(--ds-input-focus-ring)] disabled:cursor-not-allowed disabled:opacity-55 ${className}`.trim()}
        {...rest}
      >
        {children}
      </select>
      <ChevronDown
        size={13}
        strokeWidth={1.8}
        aria-hidden
        className="pointer-events-none absolute right-2.5 text-text-faint"
      />
    </span>
  );
}

export type FormRowProps = {
  label: ReactNode;
  description?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  layout?: "inline" | "stack";
  className?: string;
};

/**
 * macOS Settings-style form row for use inside SettingsGroupCard.
 * - "inline": left label/description + right h-8 control cluster.
 * - "stack": top label/description + full-width control below.
 */
export function FormRow({
  label,
  description,
  htmlFor,
  children,
  layout = "inline",
  className = "",
}: FormRowProps) {
  const LabelTag = htmlFor ? "label" : "div";
  if (layout === "stack") {
    return (
      <div className={`space-y-2 px-4 py-3.5 ${className}`.trim()}>
        <div>
          <LabelTag
            {...(htmlFor ? { htmlFor } : {})}
            className="block text-[13px] font-medium text-text-strong"
          >
            {label}
          </LabelTag>
          {description ? (
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-text-faint">{description}</p>
          ) : null}
        </div>
        <div>{children}</div>
      </div>
    );
  }
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 ${className}`.trim()}
    >
      <div className="min-w-0 flex-1">
        <LabelTag
          {...(htmlFor ? { htmlFor } : {})}
          className="block text-[13px] font-medium text-text-strong"
        >
          {label}
        </LabelTag>
        {description ? (
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-text-faint">{description}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}
