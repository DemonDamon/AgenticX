import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Columns3, Search, Table2, Workflow } from "lucide-react";
import { META_AGENT_DISPLAY_NAME } from "../../constants/branding";
import { useAppStore } from "../../store";
import { workItemStatusLabel, type WorkItem } from "../../utils/work-items";
import {
  actOnGroupWorkItem,
  listGroupWorkItems,
  TEAM_SPACE_ACTOR,
  type Team,
} from "./api";
import { listFlowRuns } from "./flows/api";
import { FLOW_CANVAS_ENTRY_ENABLED } from "./flows/flow-flags";
import type { FlowRun } from "./flows/flow-types";
import { isAdmin } from "./permissions";
import { SMALL_BUTTON_CLASS } from "./styles";

export type GlobalTasksBoardProps = {
  teams: Team[];
  onOpenProject: (teamId: string, tab: "dialogue" | "tasks" | "flows") => void;
};

type ColumnKey = "in_progress" | "review" | "done" | "stopped";
type ViewMode = "board" | "table";

type TaskEntry = {
  team: Team;
  workItem?: WorkItem;
  flowRun?: FlowRun;
};

type UnifiedTaskRow = {
  key: string;
  title: string;
  source: "work_item" | "flow";
  owner: string;
  statusLabel: string;
  column: ColumnKey;
  team: Team;
  workItem?: WorkItem;
  flowRun?: FlowRun;
};

function workItemColumn(item: WorkItem): ColumnKey {
  switch (item.status) {
    case "open":
    case "in_progress":
      return "in_progress";
    case "submitted":
      return "review";
    case "accepted":
      return "done";
    case "paused":
    case "cancelled":
      return "stopped";
    default: {
      const exhaustive: never = item.status;
      return exhaustive;
    }
  }
}

function flowRunColumn(run: FlowRun): ColumnKey {
  switch (run.status) {
    case "running":
      return "in_progress";
    case "waiting_human":
      return "review";
    case "succeeded":
      return "done";
    case "failed":
    case "returned":
    case "cancelled":
      return "stopped";
    default: {
      const exhaustive: never = run.status;
      return exhaustive;
    }
  }
}

function flowRunTitle(run: FlowRun): string {
  const first = run.definition?.nodes?.[0];
  return first?.name?.trim() || run.event_context?.trim() || run.flow_id;
}

const COLUMN_TONES: Record<ColumnKey, string> = {
  in_progress: "bg-sky-500/12 text-sky-400 [html[data-theme=light]_&]:bg-sky-500/10 [html[data-theme=light]_&]:text-sky-700",
  review: "bg-amber-500/12 text-amber-400 [html[data-theme=light]_&]:bg-amber-500/10 [html[data-theme=light]_&]:text-amber-700",
  done: "bg-emerald-500/12 text-emerald-400 [html[data-theme=light]_&]:bg-emerald-500/10 [html[data-theme=light]_&]:text-emerald-700",
  stopped: "bg-rose-500/12 text-rose-400 [html[data-theme=light]_&]:bg-rose-500/10 [html[data-theme=light]_&]:text-rose-700",
};

export function GlobalTasksBoard({ teams, onOpenProject }: GlobalTasksBoardProps) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const avatars = useAppStore((s) => s.avatars);

  const [viewMode, setViewMode] = useState<ViewMode>("board");
  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState("all");
  const [entries, setEntries] = useState<TaskEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const perTeam = await Promise.all(
        teams.map(async (team): Promise<TaskEntry[]> => {
          const [items, runs] = await Promise.all([
            team.group_id
              ? listGroupWorkItems(apiToken, team.group_id).catch(() => [] as WorkItem[])
              : Promise.resolve([] as WorkItem[]),
            FLOW_CANVAS_ENTRY_ENABLED
              ? listFlowRuns(apiToken, team.id).catch(() => [] as FlowRun[])
              : Promise.resolve([] as FlowRun[]),
          ]);
          return [
            ...items.map((workItem): TaskEntry => ({ team, workItem })),
            ...runs.map((flowRun): TaskEntry => ({ team, flowRun })),
          ];
        }),
      );
      if (requestSeqRef.current !== seq) return;
      setEntries(perTeam.flat());
    } catch {
      if (requestSeqRef.current === seq) setEntries([]);
    } finally {
      if (requestSeqRef.current === seq) setLoading(false);
    }
  }, [apiToken, teams]);

  useEffect(() => {
    void load();
  }, [load]);

  const ownerName = useCallback(
    (item: WorkItem): string => {
      if (item.owner_kind === "human") return t("work.human");
      if (item.owner_kind === "meta") return META_AGENT_DISPLAY_NAME;
      return avatars.find((a) => a.id === item.owner_id)?.name || item.owner_id || t("work.avatar");
    },
    [avatars, t],
  );

  const rows = useMemo<UnifiedTaskRow[]>(() => {
    const all: UnifiedTaskRow[] = entries.flatMap((entry): UnifiedTaskRow[] => {
      if (entry.workItem) {
        const item = entry.workItem;
        return [
          {
            key: `wi:${entry.team.id}:${item.id}`,
            title: item.title,
            source: "work_item" as const,
            owner: ownerName(item),
            statusLabel: workItemStatusLabel(item.status),
            column: workItemColumn(item),
            team: entry.team,
            workItem: item,
          },
        ];
      }
      if (entry.flowRun) {
        const run = entry.flowRun;
        return [
          {
            key: `run:${entry.team.id}:${run.run_id}`,
            title: flowRunTitle(run),
            source: "flow" as const,
            owner: META_AGENT_DISPLAY_NAME,
            statusLabel: t(`teams.flows.run.statusNames.${run.status}`, { defaultValue: run.status }),
            column: flowRunColumn(run),
            team: entry.team,
            flowRun: run,
          },
        ];
      }
      return [];
    });

    const needle = query.trim().toLowerCase();
    return all.filter((row) => {
      if (projectFilter !== "all" && row.team.id !== projectFilter) return false;
      if (!needle) return true;
      return (
        row.title.toLowerCase().includes(needle) ||
        row.team.name.toLowerCase().includes(needle) ||
        row.owner.toLowerCase().includes(needle) ||
        row.statusLabel.toLowerCase().includes(needle)
      );
    });
  }, [entries, ownerName, projectFilter, query, t]);

  const handleAction = async (row: UnifiedTaskRow, action: "accept" | "pause" | "resume") => {
    const item = row.workItem;
    const groupId = row.team.group_id;
    if (!item || !groupId) return;
    const key = `${row.team.id}:${item.id}`;
    if (busyKey === key) return;
    setBusyKey(key);
    try {
      const updated = await actOnGroupWorkItem(apiToken, groupId, item.id, action, item.version);
      setEntries((prev) =>
        prev.map((entry) =>
          entry.team.id === row.team.id && entry.workItem?.id === updated.id
            ? { ...entry, workItem: updated }
            : entry,
        ),
      );
    } catch {
      // Keep the row unchanged on failure; the busy state is cleared below.
    } finally {
      setBusyKey(null);
    }
  };

  const columns: Array<{ key: ColumnKey; label: string }> = [
    { key: "in_progress", label: t("teams.projectSpace.tasks.colInProgress") },
    { key: "review", label: t("teams.projectSpace.tasks.colReview") },
    { key: "done", label: t("teams.projectSpace.tasks.colDone") },
    { key: "stopped", label: t("teams.projectSpace.tasks.colStopped") },
  ];

  const renderActions = (row: UnifiedTaskRow) => {
    const item = row.workItem;
    const busy = item ? busyKey === `${row.team.id}:${item.id}` : false;
    const canEdit = row.source === "work_item" && isAdmin(row.team, TEAM_SPACE_ACTOR);
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {canEdit && item && item.status === "submitted" ? (
          <button
            type="button"
            disabled={busy}
            className={SMALL_BUTTON_CLASS}
            onClick={() => void handleAction(row, "accept")}
          >
            {t("teams.projectSpace.tasks.accept")}
          </button>
        ) : null}
        {canEdit && item && (item.status === "open" || item.status === "in_progress" || item.status === "submitted") ? (
          <button
            type="button"
            disabled={busy}
            className={SMALL_BUTTON_CLASS}
            onClick={() => void handleAction(row, "pause")}
          >
            {t("teams.projectSpace.tasks.pause")}
          </button>
        ) : null}
        {canEdit && item && item.status === "paused" ? (
          <button
            type="button"
            disabled={busy}
            className={SMALL_BUTTON_CLASS}
            onClick={() => void handleAction(row, "resume")}
          >
            {t("teams.projectSpace.tasks.resume")}
          </button>
        ) : null}
        <button
          type="button"
          className={SMALL_BUTTON_CLASS}
          onClick={() => onOpenProject(row.team.id, row.source === "flow" ? "flows" : "tasks")}
        >
          {t("teams.projectSpace.globalBoard.openProject")}
        </button>
      </div>
    );
  };

  return (
    <section className="min-w-0 space-y-4 text-[13px] text-text-primary">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-text-strong">
              {t("teams.projectSpace.globalBoard.title")}
            </h2>
            <p className="mt-0.5 text-xs text-text-muted">{t("teams.projectSpace.globalBoard.subtitle")}</p>
          </div>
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

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t("teams.projectSpace.globalBoard.filterProject")}
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="h-8 rounded-lg border border-border bg-surface-card px-2 text-xs text-text-primary outline-none transition focus:border-border-strong"
          >
            <option value="all">{t("teams.projectSpace.globalBoard.allProjects")}</option>
            {teams.map((team) => (
              <option key={team.id} value={team.id}>
                {team.name}
              </option>
            ))}
          </select>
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
      </div>

      {loading ? (
        <p className="py-12 text-center text-xs text-text-faint">{tCommon("loading")}</p>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-border bg-surface-card px-6 py-12 text-center text-xs text-text-muted">
          {t("teams.projectSpace.globalBoard.empty")}
        </div>
      ) : viewMode === "board" ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {columns.map((col) => {
            const colRows = rows.filter((row) => row.column === col.key);
            return (
              <div
                key={col.key}
                data-column-key={col.key}
                className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-border bg-surface-card p-3"
              >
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
                    {colRows.map((row) => (
                      <div
                        key={row.key}
                        data-task-key={row.key}
                        className="space-y-2 rounded-xl border border-border bg-surface-cardSolid p-3"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="max-w-full truncate rounded-md border border-border bg-surface-card px-1.5 py-0.5 text-[11px] text-text-muted">
                            {row.team.name}
                          </span>
                        </div>
                        <div className="flex items-start justify-between gap-2">
                          <span className="min-w-0 break-words text-[13px] font-medium text-text-strong">
                            {row.title}
                          </span>
                          {row.source === "flow" ? (
                            <Workflow size={14} className="mt-0.5 shrink-0 text-text-faint" aria-hidden />
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-text-muted">
                          <span>{row.owner}</span>
                          <span>{row.statusLabel}</span>
                        </div>
                        {renderActions(row)}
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
                <th className="w-32">{t("teams.projectSpace.globalBoard.colProject")}</th>
                <th className="w-28">{t("teams.projectSpace.tasks.colSource")}</th>
                <th className="w-28">{t("teams.projectSpace.tasks.colOwner")}</th>
                <th className="w-24">{t("teams.projectSpace.tasks.colStatus")}</th>
                <th className="w-44">{t("teams.projectSpace.tasks.colAction")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border [&_td]:px-3 [&_td]:py-2.5">
              {rows.map((row) => (
                <tr key={row.key} className="hover:bg-surface-hover">
                  <td className="truncate font-medium text-text-strong">{row.title}</td>
                  <td className="truncate">{row.team.name}</td>
                  <td>
                    {row.source === "flow"
                      ? t("teams.projectSpace.tasks.sourceFlow")
                      : t("teams.projectSpace.tasks.sourceWorkItem")}
                  </td>
                  <td className="truncate">{row.owner}</td>
                  <td>{row.statusLabel}</td>
                  <td>{renderActions(row)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
