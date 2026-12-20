import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { HoverTip } from "../ds/HoverTip";
import {
  CheckGlyphIcon,
  CollapseToggleIcon,
  CopyGlyphIcon,
  ExpandToggleIcon,
  ProcessChevronIcon,
} from "./ProcessIcons";
import { shouldAutoCollapseOutput } from "./process-timeline-groups";

type Props = {
  command?: string;
  outputText?: string;
  hasOutput: boolean;
  forceExpand?: boolean;
  children?: ReactNode;
};

const CLIP_MASK_STYLE = {
  maskImage: "linear-gradient(to bottom, #000 58%, transparent 100%)",
  WebkitMaskImage: "linear-gradient(to bottom, #000 58%, transparent 100%)",
} as const;

/**
 * Rounded bordered card for timeline command execution and tool output.
 * Long outputs fold by default behind a bottom fade mask with a full-width
 * chevron toggle bar; copy and expand actions reveal cleanly on hover/focus.
 */
export function CommandOutputCard({
  command = "",
  outputText = "",
  hasOutput,
  forceExpand = false,
  children,
}: Props) {
  const { t } = useTranslation("chat");
  const cleanCommand = command.trim();
  const collapsible = hasOutput && shouldAutoCollapseOutput(outputText);
  const [expanded, setExpanded] = useState(forceExpand);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (forceExpand) {
      setExpanded(true);
    }
  }, [forceExpand]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyPayload = cleanCommand || outputText;
  const handleCopy = () => {
    if (!copyPayload) return;
    void Promise.resolve(navigator.clipboard?.writeText?.(copyPayload)).then(() => {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    });
  };

  const clipped = collapsible && !expanded;

  return (
    <div className="group/cmd relative mb-2 mt-1.5 overflow-hidden rounded-xl border border-border bg-surface-card text-[12px] leading-[1.65] text-text-muted">
      {(copyPayload || collapsible) ? (
        <div className="absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-lg border border-border/70 bg-surface-popover/90 p-0.5 opacity-0 backdrop-blur-sm transition-opacity duration-150 group-hover/cmd:opacity-100 focus-within:opacity-100">
          {copyPayload ? (
            <HoverTip
              label={copied ? t("tool.copied") : t("tool.copyCommand")}
              tone="dark"
              tooltipAlign="end"
              delayMs={180}
            >
              <button
                type="button"
                data-testid="command-copy-button"
                aria-label={copied ? t("tool.copied") : t("tool.copyCommand")}
                onClick={handleCopy}
                className="flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong"
              >
                {copied ? (
                  <CheckGlyphIcon size={13} className="text-emerald-400" />
                ) : (
                  <CopyGlyphIcon size={13} />
                )}
              </button>
            </HoverTip>
          ) : null}
          {collapsible ? (
            <HoverTip
              label={expanded ? t("tool.collapseOutput") : t("tool.expandOutput")}
              tone="dark"
              tooltipAlign="end"
              delayMs={180}
            >
              <button
                type="button"
                data-testid="command-expand-button"
                aria-label={expanded ? t("tool.collapseOutput") : t("tool.expandOutput")}
                aria-expanded={expanded}
                onClick={() => setExpanded((prev) => !prev)}
                className="flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong"
              >
                {expanded ? (
                  <CollapseToggleIcon size={13} />
                ) : (
                  <ExpandToggleIcon size={13} />
                )}
              </button>
            </HoverTip>
          ) : null}
        </div>
      ) : null}

      {cleanCommand ? (
        <div
          className={`break-all px-3.5 py-2.5 font-mono text-[12px] text-text-primary ${
            copyPayload || collapsible ? "pr-16" : ""
          } ${hasOutput ? "border-b border-border/60" : ""}`}
        >
          <span className="mr-1.5 select-none text-amber-500/90 dark:text-amber-400/90">$</span>
          {cleanCommand}
        </div>
      ) : null}

      {hasOutput ? (
        <div
          className={`px-3.5 py-2.5 font-mono text-[12px] text-text-muted ${
            !cleanCommand && (copyPayload || collapsible) ? "pr-16" : ""
          } ${clipped ? "max-h-[144px] overflow-hidden" : ""}`}
          style={clipped ? CLIP_MASK_STYLE : undefined}
        >
          {children}
        </div>
      ) : null}

      {collapsible ? (
        <button
          type="button"
          data-testid="command-output-fold-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? t("tool.collapseOutput") : t("tool.expandOutput")}
          onClick={() => setExpanded((prev) => !prev)}
          className="flex w-full items-center justify-center border-t border-border/60 py-1.5 text-text-faint transition-colors hover:bg-surface-hover/60 hover:text-text-muted"
        >
          <ProcessChevronIcon direction={expanded ? "up" : "down"} size={12} />
        </button>
      ) : null}
    </div>
  );
}
