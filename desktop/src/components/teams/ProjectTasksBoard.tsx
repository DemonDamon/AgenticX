import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Columns3, Plus, Search, Table2 } from "lucide-react";
import { useAppStore } from "../../store";
import {
  actOnGroupWorkItem,
  createGroupWorkItem,
  errorDetail,
  getTeamOverview,
  type Team,
  type UnifiedTaskRow,
} from "./api";
import { usePaneNavigation } from "../../hooks/usePaneNavigation";
import { taskRefFromRow } from "../../utils/task-detail";
import { ChatImAvatar } from "../messages/ImBubble";
import { FIELD_CLASS, PRIMARY_BUTTON_CLASS, SMALL_BUTTON_CLASS } from "./styles";
import type { TeamNotice } from "./TeamMembersPanel";

type Props = {
  team: Team;
  canEdit: boolean;
  onOpenFlows: () => void;
  onNotice: (notice: TeamNotice) => void;
};

type ColumnKey = "in_progress" | "review" | "done" | "stopped";
type ViewMode = "board" | "table";

function taskKey(task: UnifiedTaskRow): string {
  return `${task.source}:${task.id}`;
}

function taskStatusDotClass(status: UnifiedTaskRow["status"]): string {
  switch (status) {
    case "in_progress":
      return "bg-sky-500";
    case "review":
      return "bg-amber-500";
    case "done":
      return "bg-emerald-500";
    case "stopped":
      return "bg-rose-500";
    default: {
      const exhaustive: never = status;
      void exhaustive;
      return "bg-text-faint";
    }
  }
}

function taskOwnerLabel(task: UnifiedTaskRow): string {
  const name = (task.owner_name || "").trim();
  if (name) return name;
  const id = (task.owner_id || "").trim();
  if (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return id;
  }
  return "";
}

const COLUMN_TONES: Record<ColumnKey, string> = {
  in_progress: "bg-sky-500/12 text-sky-400 [html[data-theme=light]_&]:bg-sky-500/10 [html[data-theme=light]_&]:text-sky-700",
  review: "bg-amber-500/12 text-amber-400 [html[data-theme=light]_&]:bg-amber-500/10 [html[data-theme=light]_&]:text-amber-700",
  done: "bg-emerald-500/12 text-emerald-400 [html[data-theme=light]_&]:bg-emerald-500/10 [html[data-theme=light]_&]:text-emerald-700",
  stopped: "bg-rose-500/12 text-rose-400 [html[data-theme=light]_&]:bg-rose-500/10 [html[data-theme=light]_&]:text-rose-700",
};

export function ProjectTasksBoard({ team, canEdit, onNotice }: Props) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const openTaskDetail = useAppStore((s) => s.openTaskDetail);
  const groups = useAppStore((s) => s.groups);
  const { openGroupPane } = usePaneNavigation();

  const [viewMode, setViewMode] = useState<ViewMode>("board");
  const [query, setQuery] = useState("");
  const [tasks, setTasks] = useState<UnifiedTaskRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const overview = await getTeamOverview(apiToken, team.id, 100);
      setTasks(overview.tasks);
      setLoadError("");
    } catch (err) {
      setLoadError(errorDetail(err));
    } finally {
      setLoading(false);
    }
  }, [apiToken, team.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const statusLabel = useCallback(
    (status: ColumnKey): string => {
      switch (status) {
        case "in_progress":
          return t("teams.projectSpace.tasks.colInProgress");
        case "review":
          return t("teams.projectSpace.tasks.colReview");
        case "done":
          return t("teams.projectSpace.tasks.colDone");
        case "stopped":
          return t("teams.projectSpace.tasks.colStopped");
        default: {
          const exhaustive: never = status;
          return exhaustive;
        }
      }
    },
    [t],
  );

  const rows = useMemo<UnifiedTaskRow[]>(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return tasks;
    return tasks.filter(
      (task) =>
        task.title.toLowerCase().includes(needle) ||
        (task.owner_name ?? "").toLowerCase().includes(needle) ||
        statusLabel(task.status).toLowerCase().includes(needle),
    );
  }, [tasks, query, statusLabel]);

  const openTaskDetailAndGroup = useCallback(
    (task: UnifiedTaskRow) => {
      openTaskDetail(taskRefFromRow(task));
      if (!task.group_id) return;
      const group = groups.find((item) => item.id === task.group_id);
      if (group) openGroupPane(group);
    },
    [groups, openGroupPane, openTaskDetail],
  );

  const handleAction = async (task: UnifiedTaskRow, action: "accept" | "pause" | "resume") => {
    if (task.source !== "work_item" || !task.group_id || busyKey) return;
    const key = taskKey(task);
    setBusyKey(key);
    try {
      let version = task.version;
      if (version == null) {
        const overview = await getTeamOverview(apiToken, team.id, 100);
        setTasks(overview.tasks);
        version = overview.tasks.find(
          (row) => row.source === "work_item" && row.id === task.id,
        )?.version;
        if (version == null) {
          throw new Error("work item version unavailable");
        }
      }
      await actOnGroupWorkItem(apiToken, task.group_id, task.id, action, version);
      await load();
    } catch (err) {
      onNotice({ kind: "error", text: errorDetail(err) });
      void load();
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateItem = async () => {
    const trimmed = newTitle.trim();
    if (!team.group_id || !trimmed || creating) return;
    setCreating(true);
    try {
      await createGroupWorkItem(apiToken, team.group_id, {
        title: trimmed,
        owner_kind: "meta",
        owner_id: "",
      });
      setNewTitle("");
      void load();
    } catch (err) {
      onNotice({ kind: "error", text: errorDetail(err) });
    } finally {
      setCreating(false);
    }
  };

  const columns: Array<{ key: ColumnKey; label: string }> = [
    { key: "in_progress", label: t("teams.projectSpace.tasks.colInProgress") },
    { key: "review", label: t("teams.projectSpace.tasks.colReview") },
    { key: "done", label: t("teams.projectSpace.tasks.colDone") },
    { key: "stopped", label: t("teams.projectSpace.tasks.colStopped") },
  ];

  const renderActions = (task: UnifiedTaskRow) => {
    if (task.source !== "work_item" || !canEdit || !task.group_id) return null;
    const disabled = busyKey === taskKey(task);
    const raw = task.raw_status;
    const showAccept = raw === "submitted" || (raw === "" && task.status === "review");
    const showPause =
      raw === "open" || raw === "in_progress" || raw === "submitted";
    const showResume = raw === "paused";
    if (!showAccept && !showPause && !showResume) return null;
    return (
      <div
        className="flex flex-wrap items-center gap-1.5"
        onClick={(event) => event.stopPropagation()}
      >
        {showAccept ? (
          <button
            type="button"
            disabled={disabled}
            className={SMALL_BUTTON_CLASS}
            onClick={() => void handleAction(task, "accept")}
          >
            {t("teams.projectSpace.tasks.accept")}
          </button>
        ) : null}
        {showPause ? (
          <button
            type="button"
            disabled={disabled}
            className={SMALL_BUTTON_CLASS}
            onClick={() => void handleAction(task, "pause")}
          >
            {t("teams.projectSpace.tasks.pause")}
          </button>
        ) : null}
        {showResume ? (
          <button
            type="button"
            disabled={disabled}
            className={SMALL_BUTTON_CLASS}
            onClick={() => void handleAction(task, "resume")}
          >
            {t("teams.projectSpace.tasks.resume")}
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <section className="min-w-0 space-y-4 text-[13px] text-text-primary">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-text-strong">
            {t("teams.projectSpace.tasks.title")}
          </h2>
          <div className="inline-flex rounded-lg border border-border bg-surface-card p-0.5">
            <button
              type="button"
              aria-pressed={viewMode === "board"}
              onClick={() => setViewMode("board")}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs text-text-muted hover:text-text-strong aria-pressed:bg-surface-cardSolid aria-pressed:font-medium aria-pressed:text-text-strong"
            >
              <Columns3 size={13} aria-hidden />
              {t("teams.projectSpace.tasks.board")}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "table"}
              onClick={() => setViewMode("table")}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs text-text-muted hover:text-text-strong aria-pressed:bg-surface-cardSolid aria-pressed:font-medium aria-pressed:text-text-strong"
            >
              <Table2 size={13} aria-hidden />
              {t("teams.projectSpace.tasks.table")}
            </button>
          </div>
        </div>

        <label className="flex h-8 items-center gap-2 rounded-lg border border-border bg-surface-card px-2.5 text-text-muted focus-within:border-border-strong">
          <Search size={14} aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("teams.projectSpace.tasks.search")}
            aria-label={t("teams.projectSpace.tasks.search")}
            className="w-44 bg-transparent text-xs text-text-primary outline-none placeholder:text-text-faint"
          />
        </label>
      </div>

      {team.group_id && canEdit ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreateItem();
          }}
        >
          <input
            className={`${FIELD_CLASS} mt-0 min-w-[220px] flex-1`}
            value={newTitle}
            disabled={creating}
            placeholder={t("teams.projectSpace.tasks.itemTitlePlaceholder")}
            aria-label={t("teams.projectSpace.tasks.newItem")}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <button
            type="submit"
            disabled={!newTitle.trim() || creating}
            className={PRIMARY_BUTTON_CLASS}
          >
            <Plus size={14} aria-hidden />
            {t("teams.projectSpace.tasks.createItem")}
          </button>
        </form>
      ) : !team.group_id ? (
        <p className="rounded-xl border border-border bg-surface-card px-3.5 py-2.5 text-xs text-text-muted">
          {t("teams.projectSpace.tasks.bindGroupHint")}
        </p>
      ) : null}

      {loadError ? (
        <div className="space-y-3 rounded-2xl border border-rose-500/25 bg-rose-500/[0.06] p-6">
          <p className="text-[13px] text-rose-400">{loadError}</p>
          <button
            type="button"
            className={SMALL_BUTTON_CLASS}
            onClick={() => void load()}
          >
            {tCommon("retry")}
          </button>
        </div>
      ) : loading ? (
        <p className="py-12 text-center text-xs text-text-faint">{tCommon("loading")}</p>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-border bg-surface-card px-6 py-12 text-center text-xs text-text-muted">
          {t("teams.projectSpace.tasks.emptyAll")}
        </div>
      ) : viewMode === "board" ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {columns.map((col) => {
            const colRows = rows.filter((row) => row.status === col.key);
            return (
              <div key={col.key} className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-border bg-surface-card p-3">
                <div className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium ${COLUMN_TONES[col.key]}`}>
                  <span>{col.label}</span>
                  <span className="tabular-nums opacity-80">{colRows.length}</span>
                </div>
                {colRows.length === 0 ? (
                  <p className="py-8 text-center text-xs text-text-faint">
                    {t("teams.projectSpace.tasks.emptyColumn")}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {colRows.map((task) => (
                      <div
                        key={taskKey(task)}
                        role="button"
                        tabIndex={0}
                        onClick={() => openTaskDetailAndGroup(task)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            openTaskDetailAndGroup(task);
                          }
                        }}
                        className="cursor-pointer rounded-xl border border-border bg-surface-cardSolid p-3 space-y-2"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            data-testid="task-status-dot"
                            className={`h-2 w-2 shrink-0 rounded-full ${taskStatusDotClass(task.status)}`}
                            aria-hidden
                          />
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full">
                            <span className="flex scale-[0.85] items-center justify-center">
                              <ChatImAvatar
                                size="sm"
                                variant="circle"
                                avatarId={task.owner_id}
                                label={taskOwnerLabel(task) || "专家"}
                              />
                            </span>
                          </span>
                          {taskOwnerLabel(task) ? (
                            <span className="min-w-0 truncate text-[12px] font-medium text-text-subtle">
                              {taskOwnerLabel(task)}
                            </span>
                          ) : null}
                        </div>
                        <span className="block min-w-0 break-words text-[13px] font-medium text-text-strong">
                          {task.title}
                        </span>
                        {task.group_name ? (
                          <div className="text-[11px] text-text-faint">{task.group_name}</div>
                        ) : null}
                        {renderActions(task)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface-cardSolid">
          <table className="w-full table-fixed text-left text-xs text-text-muted">
            <thead className="border-b border-border bg-surface-card [&_th]:px-3 [&_th]:py-2.5 [&_th]:font-medium">
              <tr>
                <th>{t("teams.projectSpace.tasks.colName")}</th>
                <th className="w-40">{t("teams.projectSpace.tasks.colOwner")}</th>
                <th className="w-24">{t("teams.projectSpace.tasks.colStatus")}</th>
                <th className="w-40">{t("teams.projectSpace.tasks.colAction")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border [&_td]:px-3 [&_td]:py-2.5">
              {rows.map((task) => (
                <tr
                  key={taskKey(task)}
                  className="cursor-pointer hover:bg-surface-hover"
                  onClick={() => openTaskDetailAndGroup(task)}
                >
                  <td className="truncate font-medium text-text-strong">{task.title}</td>
                  <td>
                    <span className="flex items-center gap-1.5">
                      <span
                        data-testid="task-status-dot"
                        className={`h-2 w-2 shrink-0 rounded-full ${taskStatusDotClass(task.status)}`}
                        aria-hidden
                      />
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full">
                        <span className="flex scale-[0.85] items-center justify-center">
                          <ChatImAvatar
                            size="sm"
                            variant="circle"
                            avatarId={task.owner_id}
                            label={taskOwnerLabel(task) || "专家"}
                          />
                        </span>
                      </span>
                      <span className="min-w-0 truncate">{taskOwnerLabel(task)}</span>
                    </span>
                  </td>
                  <td>{statusLabel(task.status)}</td>
                  <td>{renderActions(task)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
