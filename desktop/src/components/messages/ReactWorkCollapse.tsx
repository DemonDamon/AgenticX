import * as React from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert } from "lucide-react";
import { DotMatrixLoader } from "../ds/DotMatrixLoader";
import { Shimmer } from "../ds/Shimmer";
import { ASSISTANT_ICON_RAIL_CLASS, REACT_RAIL_ICON_CLASS } from "./im-layout";
import {
  ProcessChevronIcon,
  TaskDoneIcon,
  TaskTimerIcon,
} from "./ProcessIcons";
import type { ProcessPrimaryKind } from "./react-process-summary";
import { formatToolElapsedSeconds } from "./tool-elapsed-timer";

type Props = {
  /** 该过程段内工具调用总数（用于阈值判定与默认文案） */
  toolCount: number;
  /** 该 block 是否正处于流式执行中（true 时展开展示实时进度，结束后自动收起） */
  active: boolean;
  /** 折叠阈值，默认 1（单 Agent 过程流统一走渐进式收折外壳） */
  threshold?: number;
  /** 进行中或自定义回退文案（完成态统一优先显示「任务耗时 X」或「已完成」） */
  summary?: string;
  /** 保留向后兼容字段 */
  primaryKind?: ProcessPrimaryKind;
  /** 执行中时正在进行的动作标题 */
  activeLabel?: string;
  /** 已知累计耗时（秒）；> 0 时完成态显示「任务耗时 X」，否则显示「已完成」 */
  durationSeconds?: number;
  failedCount?: number;
  cancelled?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
};

/**
 * 单智能体执行过程容器（三层渐进式折叠）：
 * - 执行中自动展开并显示 3×3 点阵脉冲与实时耗时；
 * - 完成瞬间自动收起为极简一行「任务耗时 X」或「已完成」（保留失败/取消提示）；
 * - 点开后以清爽的分割线时间线呈现思考、过渡叙述与同类工具分组，逐层按需展开。
 */
export function ReactWorkCollapse({
  toolCount,
  active,
  threshold = 1,
  summary,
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

  const durationText = durationSeconds > 0 ? formatToolElapsedSeconds(durationSeconds) : "";
  const completedHeadline = durationText
    ? t("reactWork.elapsed", { duration: durationText })
    : t("reactWork.completed");
  const activeHeadline = (summary ?? "").trim() || t("reactWork.working");
  const showActiveInHeader = Boolean(collapsed && active && activeLabel);
  const showActiveDuration = active && durationSeconds > 0 && (collapsed || toolCount > 1);

  const leadingIcon = active ? (
    <DotMatrixLoader size={14} />
  ) : failedCount > 0 ? (
    <CircleAlert
      className="h-[14px] w-[14px] shrink-0 text-rose-400"
      strokeWidth={1.7}
      aria-hidden
    />
  ) : durationText ? (
    <TaskTimerIcon size={15} className={REACT_RAIL_ICON_CLASS} />
  ) : (
    <TaskDoneIcon size={15} className={REACT_RAIL_ICON_CLASS} />
  );

  const headerInner = (
    <>
      <span className={ASSISTANT_ICON_RAIL_CLASS} aria-hidden>
        {leadingIcon}
      </span>
      <span className="min-w-0 truncate text-[13px] font-normal leading-5 text-text-muted transition-colors group-hover/react-head:text-text-strong">
        {active ? (
          showActiveInHeader ? (
            <Shimmer text={activeLabel!} className="text-[13px] font-normal" />
          ) : (
            activeHeadline
          )
        ) : (
          completedHeadline
        )}
      </span>
      <span className="flex shrink-0 items-center gap-2 text-[12px] tabular-nums">
        {failedCount > 0 ? (
          <span className="text-rose-400">{t("tool.failedCount", { count: failedCount })}</span>
        ) : null}
        {cancelled ? <span className="text-text-faint">{t("tool.cancelled")}</span> : null}
        {showActiveDuration ? <span className="text-text-faint">{durationText}</span> : null}
        <ProcessChevronIcon
          direction={collapsed ? "right" : "down"}
          size={12}
          className="text-text-faint transition-colors group-hover/react-head:text-text-muted"
        />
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
          className="group/react-head inline-flex max-w-full items-center gap-1.5 rounded-lg py-1 text-left transition-colors"
        >
          {headerInner}
        </button>
      </div>
    );
  }

  return (
    <div className="my-1.5 min-w-0 px-3">
      <button
        type="button"
        aria-expanded={true}
        onClick={() => setCollapsed(true)}
        className="group/react-head inline-flex w-full items-center gap-1.5 border-b border-border/70 pb-2 pt-1 text-left transition-colors"
      >
        {headerInner}
      </button>
      <div className="space-y-2.5 pb-2 pt-3">{children}</div>
    </div>
  );
}
