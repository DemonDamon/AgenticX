import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Columns3, Plus, Search, Table2, Workflow } from "lucide-react";
import { META_AGENT_DISPLAY_NAME } from "../../constants/branding";
import { useAppStore } from "../../store";
import { workItemStatusLabel, type WorkItem } from "../../utils/work-items";
import {
  actOnGroupWorkItem,
  createGroupWorkItem,
  errorDetail,
  listGroupWorkItems,
  type Team,
} from "./api";
import { listFlowRuns } from "./flows/api";
import { FLOW_CANVAS_ENTRY_ENABLED } from "./flows/flow-flags";
import type { FlowRun } from "./flows/flow-types";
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

type UnifiedTaskRow = {
  key: string;
  title: string;
  source: "work_item" | "flow";
  owner: string;
  statusLabel: string;
  column: ColumnKey;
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

export function ProjectTasksBoard({ team, canEdit, onOpenFlows, onNotice }: Props) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const avatars = useAppStore((s) => s.avatars);

  const [viewMode, setViewMode] = useState<ViewMode>("board");
  const [query, setQuery] = useState("");
  const [workItems, setWorkItems] = useState<WorkItem[]>([]);
  const [flowRuns, setFlowRuns] = useState<FlowRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [itemsRes, runsRes] = await Promise.all([
        team.group_id
          ? listGroupWorkItems(apiToken, team.group_id).catch(() => [] as WorkItem[])
          : Promise.resolve([] as WorkItem[]),
        FLOW_CANVAS_ENTRY_ENABLED
          ? listFlowRuns(apiToken, team.id).catch(() => [] as FlowRun[])
          : Promise.resolve([] as FlowRun[]),
      ]);
      setWorkItems(itemsRes);
      setFlowRuns(runsRes);
    } finally {
      setLoading(false);
    }
  }, [apiToken, team.group_id, team.id]);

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
    const wiRows: UnifiedTaskRow[] = workItems.map((item) => ({
      key: `wi:${item.id}`,
      title: item.title,
      source: "work_item",
      owner: ownerName(item),
      statusLabel: workItemStatusLabel(item.status),
      column: workItemColumn(item),
      workItem: item,
    }));
    const runRows: UnifiedTaskRow[] = flowRuns.map((run) => ({
      key: `run:${run.run_id}`,
      title: flowRunTitle(run),
      source: "flow",
      owner: META_AGENT_DISPLAY_NAME,
      statusLabel: t(`teams.flows.run.statusNames.${run.status}`, { defaultValue: run.status }),
      column: flowRunColumn(run),
      flowRun: run,
    }));
    const all = [...wiRows, ...runRows];
    const needle = query.trim().toLowerCase();
    if (!needle) return all;
    return all.filter(
      (row) =>
        row.title.toLowerCase().includes(needle) ||
        row.owner.toLowerCase().includes(needle) ||
        row.statusLabel.toLowerCase().includes(needle),
    );
  }, [workItems, flowRuns, ownerName, query, t]);

  const handleAction = async (item: WorkItem, action: "accept" | "pause" | "resume") => {
    if (!team.group_id || busyId) return;
    setBusyId(item.id);
    try {
      const updated = await actOnGroupWorkItem(apiToken, team.group_id, item.id, action, item.version);
      setWorkItems((prev) => prev.map((row) => (row.id === updated.id ? updated : row)));
    } catch (err) {
      onNotice({ kind: "error", text: errorDetail(err) });
      void load();
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateItem = async () => {
    const trimmed = newTitle.trim();
    if (!team.group_id || !trimmed || creating) return;
    setCreating(true);
    try {
      const created = await createGroupWorkItem(apiToken, team.group_id, {
        title: trimmed,
        owner_kind: "meta",
        owner_id: "",
      });
      setWorkItems((prev) => [created, ...prev]);
      setNewTitle("");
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

  const renderActions = (row: UnifiedTaskRow) => {
    if (row.source === "flow") {
      return FLOW_CANVAS_ENTRY_ENABLED ? (
        <button type="button" className={SMALL_BUTTON_CLASS} onClick={onOpenFlows}>
          {t("teams.projectSpace.tasks.openFlow")}
        </button>
      ) : null;
    }
    const item = row.workItem;
    if (!item || !canEdit) return null;
    const disabled = busyId === item.id;
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {item.status === "submitted" ? (
          <button
            type="button"
            disabled={disabled}
            className={SMALL_BUTTON_CLASS}
            onClick={() => void handleAction(item, "accept")}
          >
            {t("teams.projectSpace.tasks.accept")}
          </button>
        ) : null}
        {item.status === "open" || item.status === "in_progress" || item.status === "submitted" ? (
          <button
            type="button"
            disabled={disabled}
            className={SMALL_BUTTON_CLASS}
            onClick={() => void handleAction(item, "pause")}
          >
            {t("teams.projectSpace.tasks.pause")}
          </button>
        ) : null}
        {item.status === "paused" ? (
          <button
            type="button"
            disabled={disabled}
            className={SMALL_BUTTON_CLASS}
            onClick={() => void handleAction(item, "resume")}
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

      {loading ? (
        <p className="py-12 text-center text-xs text-text-faint">{tCommon("loading")}</p>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-border bg-surface-card px-6 py-12 text-center text-xs text-text-muted">
          {t("teams.projectSpace.tasks.emptyAll")}
        </div>
      ) : viewMode === "board" ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {columns.map((col) => {
            const colRows = rows.filter((row) => row.column === col.key);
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
                    {colRows.map((row) => (
                      <div
                        key={row.key}
                        className="rounded-xl border border-border bg-surface-cardSolid p-3 space-y-2"
                      >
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
                <th className="w-28">{t("teams.projectSpace.tasks.colSource")}</th>
                <th className="w-28">{t("teams.projectSpace.tasks.colOwner")}</th>
                <th className="w-24">{t("teams.projectSpace.tasks.colStatus")}</th>
                <th className="w-40">{t("teams.projectSpace.tasks.colAction")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border [&_td]:px-3 [&_td]:py-2.5">
              {rows.map((row) => (
                <tr key={row.key} className="hover:bg-surface-hover">
                  <td className="truncate font-medium text-text-strong">{row.title}</td>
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
