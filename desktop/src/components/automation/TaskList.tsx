import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { i18n } from "../../i18n/i18n";
import { Clock, Pencil, Trash2, Play, ChevronDown, FileText } from "lucide-react";
import { useAppStore } from "../../store";
import { errorDetail } from "../teams/api";
import { getFlowRun, type FlowRunRecord } from "./flow-api";
import { flowFailureTextKey, isFlowTask } from "./flow-task";
import type { AutomationTask } from "./types";

interface Props {
  tasks: AutomationTask[];
  onToggle: (taskId: string, enabled: boolean) => void;
  onEdit: (task: AutomationTask) => void;
  onDelete: (taskId: string) => void;
  onRunNow: (task: AutomationTask) => void;
  onOpenRunSession?: (task: AutomationTask) => void;
}

function openAutomationRunSession(task: AutomationTask): void {
  const sid = String(task.sessionId ?? "").trim();
  if (!sid) return;
  const store = useAppStore.getState();
  const avatarId = `automation:${task.id}`;
  const paneTitle = i18n.t("automationPane", {
    ns: "sidebar",
    name: task.name || i18n.t("automationTask", { ns: "sidebar" }),
  });
  const existingByAvatar = store.panes.find((pane) => pane.avatarId === avatarId);
  let paneId: string | null = null;
  if (existingByAvatar) {
    const prevSid = (existingByAvatar.sessionId || "").trim();
    if (prevSid !== sid) {
      store.setPaneMessages(existingByAvatar.id, []);
      store.setPaneSessionId(existingByAvatar.id, sid);
    }
    paneId = existingByAvatar.id;
  } else {
    paneId = store.addPane(avatarId, paneTitle, sid);
    store.setPaneSessionId(paneId, sid);
  }
  if (!paneId) return;
  store.setActivePaneId(paneId);
  store.setActiveAvatarId(null);
  store.setMainView("chat");
  store.closeSettings();
}

function SettingsSwitch({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => { if (!disabled) onChange(!checked); }}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--settings-accent-focus,rgba(59,130,246,0.5))] ${
        checked ? "bg-[var(--ui-btn-primary-bg)] shadow-[inset_0_1px_0_rgba(255,255,255,0.15)]" : "bg-surface-hover"
      } ${disabled ? "opacity-50" : ""}`}
    >
      <span
        className={`pointer-events-none absolute left-0.5 top-0.5 h-4 w-4 rounded-full shadow transition-transform ${
          checked ? "bg-[var(--ui-btn-primary-text)]" : "bg-white"
        } ${checked ? "translate-x-4" : ""}`}
      />
    </button>
  );
}

function frequencyLabel(task: AutomationTask): string {
  const f = task.frequency;
  const ns = { ns: "workspace" };
  const daysStr = (days: number[]): string => {
    if (days.length === 7) return i18n.t("automation.everyDay", ns);
    if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return i18n.t("automation.weekdays", ns);
    const join = i18n.t("automation.weekdayJoin", ns);
    return days.map((d) => i18n.t("automation.weekdayPrefix", { ...ns, day: i18n.t(`automation.weekday.${d}`, ns) })).join(join);
  };
  switch (f.type) {
    case "daily":
      return `${daysStr(f.days)} ${f.time}`;
    case "interval":
      return i18n.t("automation.intervalHours", { ...ns, hours: f.hours, days: daysStr(f.days) });
    case "once":
      return i18n.t("automation.onceAt", { ...ns, date: f.date, time: f.time });
  }
}

function relativeTime(iso: string): string {
  const ns = { ns: "workspace" };
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60_000) return i18n.t("automation.justNow", ns);
  if (diff < 3600_000) return i18n.t("automation.minutesAgo", { ...ns, count: Math.floor(diff / 60_000) });
  if (diff < 86400_000) return i18n.t("automation.hoursAgo", { ...ns, count: Math.floor(diff / 3600_000) });
  return i18n.t("automation.daysAgo", { ...ns, count: Math.floor(diff / 86400_000) });
}

/** Same hover as marketplace cards: opaque fill so the lift shadow stays outside the card. */
const TASK_ROW_BASE = "agx-market-card group/task rounded-xl border border-border bg-surface-cardSolid";
const TASK_ROW_IDLE = "border-border";
const TASK_ROW_EXPANDED =
  "border-[rgba(var(--theme-color-rgb,59,130,246),0.5)] ring-1 ring-[rgba(var(--theme-color-rgb,59,130,246),0.22)]";

const DETAIL_BUTTON_CLASS =
  "inline-flex items-center gap-1 rounded-md border border-border bg-surface-panel px-2 py-1 text-[11px] text-text-muted transition hover:border-text-faint hover:text-text-primary";
const FLOW_RUN_STATUSES = ["running", "waiting_human", "succeeded", "failed", "returned", "cancelled"];
const FLOW_NODE_STATUSES = ["running", "succeeded", "rejected", "failed", "cancelled"];

export function TaskList({ tasks, onToggle, onEdit, onDelete, onRunNow, onOpenRunSession }: Props) {
  const { t } = useTranslation("workspace");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [logByTask, setLogByTask] = useState<
    Record<string, { path: string; lines: string[]; empty?: boolean; error?: string }>
  >({});
  // 流程任务的实时运行状态；error 是读取失败的原因文本。
  const [flowRunByTask, setFlowRunByTask] = useState<Record<string, { run?: FlowRunRecord; error?: string }>>({});
  const [runDetailOpen, setRunDetailOpen] = useState<string | null>(null);

  const loadFlowRun = useCallback(async (taskId: string, runId: string) => {
    try {
      const run = await getFlowRun("", runId);
      setFlowRunByTask((prev) => ({ ...prev, [taskId]: { run } }));
    } catch (err) {
      setFlowRunByTask((prev) => ({ ...prev, [taskId]: { error: errorDetail(err) } }));
    }
  }, []);

  const expandedFlowRunId = (() => {
    const task = tasks.find((item) => item.id === expandedId);
    return task && isFlowTask(task) && task.lastFlowRun ? task.lastFlowRun.run_id : "";
  })();

  // 展开带运行记录的流程任务时读取一次实时状态；换了一次运行（如刚点过「立即执行」）会再读一次。
  useEffect(() => {
    if (!expandedId || !expandedFlowRunId) return;
    void loadFlowRun(expandedId, expandedFlowRunId);
  }, [expandedId, expandedFlowRunId, loadFlowRun]);

  // 文案键按状态表驱动；状态不在已知取值里时原样显示，不把文案键显示给用户。
  const runStatusText = (status: string): string =>
    FLOW_RUN_STATUSES.includes(status) ? t(`automation.flow.runStatus.${status}`) : status;
  const nodeStatusText = (status: string): string =>
    FLOW_NODE_STATUSES.includes(status) ? t(`automation.flow.nodeStatus.${status}`) : status;

  const loadLog = useCallback(async (taskId: string) => {
    try {
      const r = await window.agenticxDesktop.readAutomationTaskLog({ taskId, tail: 120 });
      setLogByTask((prev) => ({
        ...prev,
        [taskId]: {
          path: r.path,
          lines: r.lines ?? [],
          empty: r.empty,
          error: r.error,
        },
      }));
    } catch (err) {
      setLogByTask((prev) => ({
        ...prev,
        [taskId]: {
          path: "",
          lines: [],
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  }, []);

  const handleRunNow = (task: AutomationTask) => {
    setRunningId(task.id);
    onRunNow(task);
    setTimeout(() => setRunningId(null), 3000);
  };

  if (tasks.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-border bg-surface-card px-6 py-11 text-center">
        <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-surface-cardSolid text-text-faint">
          <Clock className="h-4 w-4" strokeWidth={1.65} aria-hidden />
        </div>
        <p className="text-[13.5px] font-medium text-text-strong">{t("automation.empty")}</p>
        <p className="text-[12px] text-text-muted">{t("automation.emptyHint")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {tasks.map((task) => {
        const expanded = expandedId === task.id;
        const flow = isFlowTask(task);
        const lastFlowRun = flow ? task.lastFlowRun : undefined;
        const flowEntry = flowRunByTask[task.id];
        // 实时记录只在与任务上记录的运行是同一次时才采用；读不到时退回任务上的状态与启动时间。
        const liveRun = flowEntry?.run && flowEntry.run.run_id === lastFlowRun?.run_id ? flowEntry.run : undefined;
        return (
          <div
            key={task.id}
            className={`${TASK_ROW_BASE} ${expanded ? TASK_ROW_EXPANDED : TASK_ROW_IDLE}`}
          >
            <div className="flex items-center gap-3 px-4 py-3">
              <button
                type="button"
                className="shrink-0 text-text-faint transition hover:text-text-strong"
                onClick={() => setExpandedId(expanded ? null : task.id)}
              >
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? "" : "-rotate-90"}`} />
              </button>
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  task.enabled
                    ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.45)]"
                    : "bg-text-faint/40"
                }`}
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13.5px] font-medium tracking-[-0.01em] text-text-strong">{task.name}</div>
                <div className="mt-0.5 text-[12px] tabular-nums text-text-faint">{frequencyLabel(task)}</div>
                {task.autoPausedReason ? (
                  <div className="mt-1 text-[11px] leading-snug text-rose-400" title={task.autoPausedReason}>
                    {task.autoPausedReason}
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <div className="flex items-center gap-0.5 opacity-60 transition-opacity group-hover/task:opacity-100 focus-within:opacity-100">
                  <button
                    type="button"
                    title={task.lastRunStatus === "interrupted" ? t("automation.rerunAfterReview") : t("automation.runNow")}
                    disabled={runningId === task.id}
                    className="rounded-lg p-1.5 text-text-muted transition hover:bg-surface-hover hover:text-text-strong disabled:opacity-40"
                    onClick={() => handleRunNow(task)}
                  >
                    <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    title={t("edit", { ns: "common" })}
                    className="rounded-lg p-1.5 text-text-muted transition hover:bg-surface-hover hover:text-text-strong"
                    onClick={() => onEdit(task)}
                  >
                    <Pencil className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    title={t("delete", { ns: "common" })}
                    className="rounded-lg p-1.5 text-text-muted transition hover:bg-surface-hover hover:text-rose-400"
                    onClick={() => onDelete(task.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </button>
                </div>
                <div className="pl-2">
                  <SettingsSwitch
                    checked={task.enabled}
                    onChange={(next) => onToggle(task.id, next)}
                  />
                </div>
              </div>
            </div>
            {expanded && (
              <div className="border-t border-border px-3 py-2 text-xs text-text-muted space-y-1">
                {flow ? (
                  <div className="line-clamp-3">
                    <span className="text-text-faint">
                      {t("automation.flow.target", { name: task.action.flow_name || task.action.flow_id })}
                    </span>
                  </div>
                ) : (
                  <div className="line-clamp-3">
                    <span className="text-text-faint">{t("automation.promptLabel")}</span>{task.prompt}
                  </div>
                )}
                {!flow && task.workspace && (
                  <div><span className="text-text-faint">{t("automation.workspaceLabel")}</span>{task.workspace}</div>
                )}
                {!flow && task.provider && task.model ? (
                  <div>
                    <span className="text-text-faint">{t("automation.modelLabel")}</span>
                    {task.provider}/{task.model}
                  </div>
                ) : null}
                {task.lastRunAt && (
                  <div>
                    <span className="text-text-faint">{t("automation.lastRun")}</span>
                    {relativeTime(task.lastRunAt)}
                    {task.lastRunStatus && (
                      <span className={`ml-1 ${
                        task.lastRunStatus === "success"
                          ? "text-emerald-400"
                          : task.lastRunStatus === "interrupted"
                            ? "text-amber-400"
                            : "text-rose-400"
                      }`}>
                        ({task.lastRunStatus === "success"
                          ? t("automation.success")
                          : task.lastRunStatus === "interrupted"
                            ? t("automation.interrupted")
                            : t("automation.failed")})
                      </span>
                    )}
                    {(task.lastRunStatus === "error" || task.lastRunStatus === "interrupted") && task.lastRunError ? (
                      <div
                        className={`mt-1 line-clamp-3 break-words text-[11px] leading-snug ${
                          task.lastRunStatus === "interrupted" ? "text-amber-300/95" : "text-rose-300/95"
                        }`}
                        title={task.lastRunError}
                      >
                        {task.lastRunError}
                      </div>
                    ) : null}
                    {task.lastRunStatus === "interrupted" && task.sessionId ? (
                      <button
                        type="button"
                        className="mt-1 inline-flex items-center rounded-md border border-border bg-surface-panel px-2 py-0.5 text-[11px] text-text-muted transition hover:border-text-faint hover:text-text-primary"
                        onClick={() => {
                          if (onOpenRunSession) onOpenRunSession(task);
                          else openAutomationRunSession(task);
                        }}
                      >
                        {t("automation.openRunSession")}
                      </button>
                    ) : null}
                  </div>
                )}
                {flow && (
                  <>
                    {task.lastFlowFailure ? (
                      <div className="break-words text-rose-400">
                        {t("automation.flow.triggerFailed")}
                        {t(flowFailureTextKey(task.lastFlowFailure.code))}
                      </div>
                    ) : null}
                    {lastFlowRun ? (
                      <div>
                        <span className="text-text-faint">{t("automation.flow.lastRun")}</span>
                        {runStatusText(liveRun?.status ?? lastFlowRun.status)}
                        <span className="ml-1">{relativeTime(liveRun?.updated_at ?? lastFlowRun.started_at)}</span>
                        <span className="ml-1 text-text-faint">{t("automation.flow.runId", { id: lastFlowRun.run_id })}</span>
                        {flowEntry?.error ? (
                          <span className="ml-1 text-rose-400">
                            {t("automation.flow.runLoadFailed", { error: flowEntry.error })}
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <div>{t("automation.flow.neverStarted")}</div>
                    )}
                    {lastFlowRun ? (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          className={DETAIL_BUTTON_CLASS}
                          onClick={() => void loadFlowRun(task.id, lastFlowRun.run_id)}
                        >
                          {t("automation.flow.refreshRun")}
                        </button>
                        {liveRun ? (
                          <button
                            type="button"
                            className={DETAIL_BUTTON_CLASS}
                            onClick={() => setRunDetailOpen(runDetailOpen === task.id ? null : task.id)}
                          >
                            {runDetailOpen === task.id ? t("automation.flow.hideRun") : t("automation.flow.viewRun")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    {runDetailOpen === task.id && liveRun ? (
                      <div className="space-y-1 rounded-md border border-border bg-surface-panel/60 p-2">
                        <div className="text-text-faint">{t("automation.flow.nodes")}</div>
                        {Object.entries(liveRun.node_runs).map(([nodeId, node]) => (
                          <div key={nodeId} className="break-words">
                            <span className="text-text-faint">{nodeId}</span>
                            <span className="ml-1">{nodeStatusText(node.status)}</span>
                            {node.output_summary ? (
                              <span className="ml-1 text-text-faint">{node.output_summary.slice(0, 200)}</span>
                            ) : null}
                          </div>
                        ))}
                        {liveRun.error ? (
                          <div className="text-rose-400">
                            {t("automation.flow.runError", { code: liveRun.error.code, message: liveRun.error.message })}
                          </div>
                        ) : null}
                        {liveRun.artifact_refs.length > 0 ? (
                          <div className="text-text-faint">
                            {t("automation.flow.artifacts", { n: liveRun.artifact_refs.length })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                )}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-panel px-2 py-1 text-[11px] text-text-muted transition hover:border-text-faint hover:text-text-primary"
                    onClick={() => void loadLog(task.id)}
                  >
                    <FileText className="h-3 w-3" />
                    {t("automation.viewLogs")}
                  </button>
                  {logByTask[task.id]?.path ? (
                    <span className="truncate text-[10px] text-text-faint" title={logByTask[task.id].path}>
                      {logByTask[task.id].path}
                    </span>
                  ) : null}
                </div>
                {logByTask[task.id] ? (
                  <div className="mt-1 max-h-52 overflow-y-auto rounded-md border border-border bg-surface-panel/60 p-2 font-mono text-[11px] leading-snug text-text-muted">
                    {logByTask[task.id].error ? (
                      <div className="text-rose-400">{t("automation.logReadFailed", { error: logByTask[task.id].error })}</div>
                    ) : logByTask[task.id].empty || logByTask[task.id].lines.length === 0 ? (
                      <div className="text-text-faint">{t("automation.noLogs")}</div>
                    ) : (
                      logByTask[task.id].lines.map((ln, i) => (
                        <div key={i} className="whitespace-pre-wrap break-all">
                          {ln}
                        </div>
                      ))
                    )}
                  </div>
                ) : null}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
