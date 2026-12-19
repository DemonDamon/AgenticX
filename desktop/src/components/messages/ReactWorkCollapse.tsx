import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FileText,
  Globe,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import { DotMatrixLoader } from "../ds/DotMatrixLoader";
import { Shimmer } from "../ds/Shimmer";
import { ASSISTANT_ICON_RAIL_CLASS, REACT_RAIL_ICON_CLASS } from "./im-layout";
import type { ProcessPrimaryKind } from "./react-process-summary";
import { formatToolElapsedSeconds } from "./tool-elapsed-timer";

type Props = {
  /** 该过程段内工具调用总数（用于阈值判定与默认文案） */
  toolCount: number;
  /** 该 block 是否正处于流式执行中（true 时展开展示实时进度，结束后自动收起） */
  active: boolean;
  /** 折叠阈值，默认 1（单 Agent 过程流统一走渐进式收折外壳） */
  threshold?: number;
  /** 人类可读语义摘要，如「执行了 3 条命令，搜索了 1 次」 */
  summary?: string;
  /** 本轮主导工具类型，用于渲染简洁的单色语义图标 */
  primaryKind?: ProcessPrimaryKind;
  /** 执行中时正在进行的动作标题 */
  activeLabel?: string;
  /** 已知累计耗时（秒） */
  durationSeconds?: number;
  failedCount?: number;
  cancelled?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
};

function PrimaryKindIcon({ kind }: { kind: ProcessPrimaryKind }) {
  const cls = `h-[14px] w-[14px] shrink-0 ${REACT_RAIL_ICON_CLASS}`;
  switch (kind) {
    case "command":
      return <Terminal className={cls} strokeWidth={1.85} aria-hidden />;
    case "web":
      return <Globe className={cls} strokeWidth={1.85} aria-hidden />;
    case "search":
      return <Search className={cls} strokeWidth={1.85} aria-hidden />;
    case "read":
    case "edit":
      return <FileText className={cls} strokeWidth={1.85} aria-hidden />;
    default:
      return <Wrench className={cls} strokeWidth={1.85} aria-hidden />;
  }
}

/**
 * 单 Agent ReAct 执行过程容器：
 * - 执行中自动展开并显示 3×3 点阵脉冲与当前动作；
 * - 完成后自动收成极简一行语义摘要（单色语义图标 + 摘要 + 耗时与异常提示），严格对齐消息左轴；
 * - 点开后以单层极细实线时间轴呈现思考与工具步，每一层各自默认折叠、按需展开。
 */
export function ReactWorkCollapse({
  toolCount,
  active,
  threshold = 1,
  summary,
  primaryKind = "other",
  activeLabel,
  durationSeconds = 0,
  failedCount = 0,
  cancelled,
  disabled,
  children,
}: Props) {
  const { t } = useTranslation("chat");
  const [collapsed, setCollapsed] = React.useState(!active);

  React.useEffect(() => {
    if (active) {
      setCollapsed(false);
      return;
    }
    setCollapsed(true);
  }, [active]);

  if (disabled || toolCount < threshold) {
    return <>{children}</>;
  }

  const headline = (summary ?? "").trim() || t("reactWork.title", { count: toolCount });
  // When expanded, the active step is already visible inside the timeline with its own
  // live clock — keep the panel header as the concise category summary so it doesn't
  // duplicate the exact same text and timer twice. Show the active step in the header
  // only when the user collapses a running turn.
  const showActiveInHeader = Boolean(collapsed && active && activeLabel);
  const showDurationInHeader =
    durationSeconds > 0 && (!active || collapsed || toolCount > 1);
  const durationText = showDurationInHeader ? formatToolElapsedSeconds(durationSeconds) : "";

  const leadingIcon = active ? (
    <DotMatrixLoader size={14} />
  ) : failedCount > 0 ? (
    <CircleAlert className="h-[14px] w-[14px] shrink-0 text-rose-400" strokeWidth={1.85} aria-hidden />
  ) : (
    <PrimaryKindIcon kind={primaryKind} />
  );

  const headerInner = (
    <>
      <span className={ASSISTANT_ICON_RAIL_CLASS} aria-hidden>
        {leadingIcon}
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px] font-normal leading-5 text-text-muted transition-colors group-hover/react-head:text-text-strong">
        {showActiveInHeader ? (
          <Shimmer text={activeLabel!} className="text-[13px] font-normal" />
        ) : (
          headline
        )}
      </span>
      <span className="flex shrink-0 items-center gap-2 text-[12px] tabular-nums">
        {failedCount > 0 ? (
          <span className="text-rose-400">{t("tool.failedCount", { count: failedCount })}</span>
        ) : null}
        {cancelled ? <span className="text-text-faint">{t("tool.cancelled")}</span> : null}
        {durationText ? <span className="text-text-faint">{durationText}</span> : null}
        {collapsed ? (
          <ChevronRight
            className="h-3.5 w-3.5 shrink-0 text-text-faint transition-colors group-hover/react-head:text-text-muted"
            strokeWidth={1.85}
            aria-hidden
          />
        ) : (
          <ChevronDown
            className="h-3.5 w-3.5 shrink-0 text-text-faint transition-colors group-hover/react-head:text-text-muted"
            strokeWidth={1.85}
            aria-hidden
          />
        )}
      </span>
    </>
  );

  if (collapsed) {
    return (
      <div className="min-w-0 px-3">
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setCollapsed(false)}
          className="group/react-head inline-flex max-w-full items-center gap-2 rounded-lg py-1 text-left transition-colors"
        >
          {headerInner}
        </button>
      </div>
    );
  }

  return (
    <div className="my-1.5 min-w-0 overflow-hidden rounded-xl border border-border bg-surface-card">
      <button
        type="button"
        aria-expanded={true}
        onClick={() => setCollapsed(true)}
        className="group/react-head flex w-full items-center gap-2 border-b border-border px-3 py-2.5 text-left transition-colors hover:bg-surface-hover/50"
      >
        {headerInner}
      </button>
      <div className="relative px-3.5 py-2">
        <div
          className="pointer-events-none absolute bottom-3.5 left-[21px] top-3.5 z-0 w-px bg-border"
          aria-hidden
        />
        <div className="relative z-[1] space-y-0.5">{children}</div>
      </div>
    </div>
  );
}
