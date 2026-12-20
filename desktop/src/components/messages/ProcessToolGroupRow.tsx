import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Message } from "../../store";
import { DotMatrixLoader } from "../ds/DotMatrixLoader";
import { Shimmer } from "../ds/Shimmer";
import { ProcessChevronIcon } from "./ProcessIcons";
import {
  formatToolBatchLabel,
  resolveToolBatchStatus,
} from "./process-timeline-groups";
import type { ProcessPrimaryKind } from "./react-process-summary";
import type { SkillPatchPreviewPayload } from "./skill-manage-preview";
import { ToolCallCard } from "./ToolCallCard";

type Props = {
  category: ProcessPrimaryKind;
  messages: Message[];
  highlightTerms?: string[];
  renderExtras?: (message: Message) => ReactNode;
  onSkillManageApply?: (
    message: Message,
    payload: SkillPatchPreviewPayload,
    targetIndex: number | null,
  ) => void;
};

function hasHighlightMatch(messages: Message[], terms?: string[]): boolean {
  if (!terms || terms.length === 0) return false;
  const lowered = terms.map((t) => String(t ?? "").trim().toLocaleLowerCase()).filter((t) => t.length >= 2);
  if (lowered.length === 0) return false;
  return messages.some((msg) => {
    const hay = `${msg.content ?? ""}\n${JSON.stringify(msg.toolArgs ?? {})}`.toLocaleLowerCase();
    return lowered.some((term) => hay.includes(term));
  });
}

/**
 * Layer-2 grouped row inside the expanded task timeline (e.g. "已执行 3 条命令").
 * Collapsed by default; expanding reveals a clean vertical hairline connecting
 * each individual tool step row.
 */
export function ProcessToolGroupRow({
  category,
  messages,
  highlightTerms,
  renderExtras,
  onSkillManageApply,
}: Props) {
  const { t, i18n } = useTranslation("chat");
  const status = useMemo(() => resolveToolBatchStatus(messages), [messages]);
  const failedCount = useMemo(
    () => messages.filter((m) => m.toolStatus === "error").length,
    [messages],
  );
  const mustStayOpen = useMemo(
    () =>
      status === "running" ||
      messages.some((m) => Boolean(m.inlineConfirm)) ||
      hasHighlightMatch(messages, highlightTerms),
    [highlightTerms, messages, status],
  );
  const [expanded, setExpanded] = useState(mustStayOpen);

  useEffect(() => {
    if (mustStayOpen) {
      setExpanded(true);
    }
  }, [mustStayOpen]);

  if (messages.length === 0) return null;

  const label = formatToolBatchLabel(category, messages.length, status, i18n?.language ?? "zh");

  return (
    <div className="min-w-0 w-full">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="group/batch inline-flex max-w-full items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left text-[13px] leading-5 text-text-muted transition-colors hover:text-text-strong"
      >
        {status === "running" ? (
          <DotMatrixLoader size={12} className="mr-0.5" />
        ) : null}
        {status === "running" ? (
          <Shimmer text={label} className="text-[13px] font-normal" />
        ) : (
          <span className="truncate font-normal">{label}</span>
        )}
        {failedCount > 0 ? (
          <span className="shrink-0 text-[12px] text-rose-400">
            {t("tool.failedCount", { count: failedCount })}
          </span>
        ) : null}
        <ProcessChevronIcon
          direction={expanded ? "down" : "right"}
          size={12}
          className="text-text-faint transition-colors group-hover/batch:text-text-muted"
        />
      </button>

      {expanded ? (
        <div className="relative mt-1.5 pl-1">
          <div
            className="pointer-events-none absolute bottom-3 left-[11px] top-3 z-0 w-px bg-border"
            aria-hidden
          />
          <div className="relative z-[1] space-y-1">
            {messages.map((toolMsg) => (
              <ToolCallCard
                key={toolMsg.id}
                message={toolMsg}
                variant="timeline"
                highlightTerms={highlightTerms}
                forceExpand={Boolean(toolMsg.inlineConfirm)}
                action={renderExtras?.(toolMsg)}
                onSkillManageApply={onSkillManageApply}
              />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
