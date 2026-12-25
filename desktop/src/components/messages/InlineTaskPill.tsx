/**
 * 行内任务胶囊：主对话流中的紧凑任务入口（专家头像 + 专家名：任务标题 + 状态点）。
 * 点击后由调用方接管打开右侧独立任务详情（ChatPane 的 openTaskDetail 通道）。
 *
 * Author: Damon Li
 */

import { useTranslation } from "react-i18next";
import type { TaskDetailRef, TaskDetailStatus } from "../../utils/task-detail";
import { ChatImAvatar } from "./ImBubble";

export type InlineTaskPillProps = {
  taskRef: TaskDetailRef;
  metaLabel?: string;
  onOpenTask: (ref: TaskDetailRef) => void;
  className?: string;
};

function statusDotClass(status: TaskDetailStatus): string {
  switch (status) {
    case "in_progress":
      return "animate-pulse bg-sky-400";
    case "review":
      return "bg-amber-400";
    case "done":
      return "bg-emerald-400";
    case "stopped":
      return "bg-rose-400";
    default: {
      const exhaustive: never = status;
      void exhaustive;
      return "bg-text-faint";
    }
  }
}

export function InlineTaskPill({ taskRef, metaLabel, onOpenTask, className }: InlineTaskPillProps) {
  const { t } = useTranslation("workspace");
  const ownerName =
    taskRef.ownerName.trim() ||
    taskRef.ownerId.trim() ||
    t("taskPill.fallbackExpert", { defaultValue: "专家" });
  const meta = metaLabel?.trim() ?? "";
  const pillClass = className
    ? `inline-flex max-w-[min(100%,460px)] min-w-0 items-center gap-2 overflow-hidden rounded-full border border-border bg-surface-card px-3 py-1.5 text-[12.5px] transition hover:border-border-strong hover:bg-surface-hover ${className}`
    : "inline-flex max-w-[min(100%,460px)] min-w-0 items-center gap-2 overflow-hidden rounded-full border border-border bg-surface-card px-3 py-1.5 text-[12.5px] transition hover:border-border-strong hover:bg-surface-hover";
  return (
    <button
      type="button"
      data-component="inline-task-pill"
      className={pillClass}
      title={taskRef.title}
      onClick={() => onOpenTask(taskRef)}
    >
      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-full">
        <span className="scale-[0.72]">
          <ChatImAvatar size="sm" variant="circle" avatarId={taskRef.ownerId} label={ownerName} />
        </span>
      </span>
      <span className="min-w-0 flex-1 truncate text-left text-text-strong">
        <span className="font-medium">{ownerName}：</span>
        <span>{taskRef.title}</span>
      </span>
      <span
        aria-hidden
        className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(taskRef.status)}`}
      />
      {meta ? (
        <span data-testid="inline-task-pill-meta" className="shrink-0 text-text-faint">
          {meta}
        </span>
      ) : null}
    </button>
  );
}
