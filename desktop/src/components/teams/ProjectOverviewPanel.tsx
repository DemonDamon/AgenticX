import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../store";
import {
  errorDetail,
  getTeamOverview,
  type OverviewGroup,
  type Team,
  type TeamMember,
  type TeamOverview,
  type UnifiedTaskRow,
} from "./api";
import { taskRefFromRow } from "../../utils/task-detail";
import { ChatImAvatar } from "../messages/ImBubble";
import { SECONDARY_BUTTON_CLASS, SMALL_BUTTON_CLASS } from "./styles";
import type { TeamNotice } from "./TeamMembersPanel";

type Props = {
  team: Team;
  members: TeamMember[];
  onOpenGroup: (group: { id: string; name: string; avatarIds?: string[] }) => void;
  onOpenTasks: () => void;
  onOpenArtifacts: () => void;
  onNotice: (notice: TeamNotice) => void;
};

type TaskFilter = "mine" | "all";

function formatTs(ts: number): string {
  if (!ts) return "";
  return new Date(ts * 1000).toLocaleString();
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

const SECTION_TITLE_CLASS = "text-[14px] font-semibold text-text-strong";
const CARD_CLASS = "rounded-2xl border border-border bg-surface-card p-5";

export function ProjectOverviewPanel({
  team,
  members,
  onOpenGroup,
  onOpenTasks,
  onOpenArtifacts,
}: Props) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const storeGroups = useAppStore((s) => s.groups) ?? [];
  const openTaskDetail = useAppStore((s) => s.openTaskDetail);

  const [overview, setOverview] = useState<TeamOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("all");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await getTeamOverview(apiToken, team.id, 30);
      setOverview(result);
      setError("");
    } catch (err) {
      setError(errorDetail(err));
    } finally {
      setLoading(false);
    }
  }, [apiToken, team.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const degradedParts = useMemo(
    () =>
      (overview?.degraded ?? []).map((part) =>
        t(`teams.projectSpace.overview.degraded.${part}`, { defaultValue: part }),
      ),
    [overview, t],
  );

  const runningTasks = useMemo<UnifiedTaskRow[]>(() => {
    if (!overview) return [];
    if (Array.isArray(overview.running_tasks) && overview.running_tasks.length > 0) {
      return overview.running_tasks;
    }
    return overview.tasks.filter((task) => task.status === "in_progress");
  }, [overview]);

  const filteredTasks = useMemo<UnifiedTaskRow[]>(() => {
    if (!overview) return [];
    if (taskFilter === "mine") {
      return overview.tasks.filter((task) => task.initiator_kind === "human");
    }
    return overview.tasks;
  }, [overview, taskFilter]);

  const enterOverviewGroup = useCallback(
    (group: OverviewGroup) => {
      const found = storeGroups.find((item) => item.id === group.group_id);
      if (found) {
        onOpenGroup(found);
        return;
      }
      onOpenGroup({ id: group.group_id, name: group.name, avatarIds: group.avatar_ids });
    },
    [onOpenGroup, storeGroups],
  );

  const overviewGroupForTask = useCallback(
    (task: UnifiedTaskRow): OverviewGroup | null => {
      if (!overview || !task.group_id) return null;
      return overview.groups.find((group) => group.group_id === task.group_id) ?? null;
    },
    [overview],
  );

  const canOpenTask = useCallback(
    (task: UnifiedTaskRow): boolean => {
      if (!task.session_id) return false;
      return (
        overviewGroupForTask(task) !== null ||
        storeGroups.some((group) => group.id === task.group_id)
      );
    },
    [overviewGroupForTask, storeGroups],
  );

  const openTaskGroup = useCallback(
    (task: UnifiedTaskRow) => {
      const overviewGroup = overviewGroupForTask(task);
      if (overviewGroup) {
        enterOverviewGroup(overviewGroup);
        return;
      }
      const found = storeGroups.find((group) => group.id === task.group_id);
      if (found) {
        onOpenGroup(found);
        return;
      }
      onOpenGroup({ id: task.group_id, name: task.group_name, avatarIds: [] });
    },
    [enterOverviewGroup, onOpenGroup, overviewGroupForTask, storeGroups],
  );

  const memberNamesForGroup = useCallback(
    (group: OverviewGroup): string[] =>
      group.avatar_ids.map((avatarId) => {
        const member = members.find((item) => item.avatar_id === avatarId);
        return member?.role_name?.trim() || avatarId;
      }),
    [members],
  );

  if (loading && !overview) {
    return (
      <p className="py-12 text-center text-xs text-text-faint">{tCommon("loading")}</p>
    );
  }

  if (error && !overview) {
    return (
      <div className="space-y-3 rounded-2xl border border-rose-500/25 bg-rose-500/[0.06] p-6">
        <p className="text-[13px] font-medium text-text-strong">
          {t("teams.projectSpace.overview.loadFailed")}
        </p>
        <p className="text-[13px] text-rose-400">{error}</p>
        <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => void load()}>
          {tCommon("retry")}
        </button>
      </div>
    );
  }

  if (!overview) return null;

  const stats = overview.stats;
  const statItems = [
    { label: t("teams.projectSpace.overview.statsMembers"), value: stats.member_count ?? members.length },
    { label: t("teams.projectSpace.overview.statsGroups"), value: stats.group_count ?? overview.groups.length },
    { label: t("teams.projectSpace.overview.statsInProgress"), value: stats.in_progress_count ?? runningTasks.length },
    { label: t("teams.projectSpace.overview.statsArtifacts"), value: stats.artifact_count ?? overview.recent_artifacts.length },
  ];

  const renderTaskRow = (task: UnifiedTaskRow) => {
    const canOpen = canOpenTask(task);
    return (
      <button
        key={`${task.source}:${task.id}`}
        type="button"
        onClick={() => {
          openTaskDetail(taskRefFromRow(task));
          if (canOpen) openTaskGroup(task);
        }}
        className="flex w-full items-center gap-2 rounded-xl border border-border bg-surface-cardSolid px-3.5 py-2.5 text-left text-[13px] transition hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-60"
      >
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
          <span className="shrink-0 text-[12px] font-medium text-text-subtle">
            {taskOwnerLabel(task)}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate font-medium text-text-strong">{task.title}</span>
        <span className="shrink-0 text-[11px] text-text-faint">{formatTs(task.updated_at_ts)}</span>
      </button>
    );
  };

  return (
    <div className="min-w-0 space-y-4 text-[13px] text-text-primary">
      {degradedParts.length > 0 ? (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/[0.08] px-3.5 py-2.5 text-xs text-text-muted">
          {t("teams.projectSpace.overview.degradedHint", { parts: degradedParts.join(", ") })}
        </p>
      ) : null}

      <section className={CARD_CLASS}>
        <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-text-strong">
          {overview.team.name || team.name}
        </h2>
        {overview.team.description ? (
          <p className="mt-1.5 leading-relaxed text-text-muted">{overview.team.description}</p>
        ) : overview.team.norms ? (
          <p className="mt-1.5 leading-relaxed text-text-muted">{overview.team.norms}</p>
        ) : null}
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {statItems.map((item) => (
            <div key={item.label} className="rounded-xl border border-border bg-surface-cardSolid px-3.5 py-3">
              <p className="text-[18px] font-semibold tabular-nums text-text-strong">{item.value}</p>
              <p className="mt-0.5 text-[11px] text-text-faint">{item.label}</p>
            </div>
          ))}
        </div>
      </section>

      <section className={CARD_CLASS}>
        <h3 className={SECTION_TITLE_CLASS}>{t("teams.projectSpace.overview.groupsTitle")}</h3>
        <div className="mt-3 space-y-2">
          {overview.groups.map((group) => {
            const memberNames = memberNamesForGroup(group);
            const runningNames = group.running_agents.map(
              (agent) => agent.avatar_name || agent.agent_id,
            );
            return (
              <div
                key={group.group_id}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-cardSolid px-3.5 py-2.5"
              >
                <span className="font-medium text-text-strong">{group.name}</span>
                <span className="rounded-md bg-surface-card px-1.5 py-0.5 text-[11px] text-text-muted">
                  {group.group_kind === "main"
                    ? t("teams.projectSpace.overview.mainBadge")
                    : t("teams.projectSpace.overview.subBadge")}
                </span>
                {memberNames.length > 0 ? (
                  <span className="text-[11px] text-text-muted">{memberNames.join("、")}</span>
                ) : null}
                <span className="text-[11px] text-text-faint">
                  {runningNames.length > 0
                    ? t("teams.projectSpace.overview.runningMembers", {
                        names: runningNames.join("、"),
                      })
                    : t("teams.projectSpace.overview.noRunningMembers")}
                </span>
                <button
                  type="button"
                  className={`${SMALL_BUTTON_CLASS} ml-auto`}
                  onClick={() => enterOverviewGroup(group)}
                >
                  {t("teams.projectSpace.overview.enterGroup")}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <section className={CARD_CLASS}>
        <div className="flex items-center justify-between gap-3">
          <h3 className={SECTION_TITLE_CLASS}>{t("teams.projectSpace.overview.runningTitle")}</h3>
          <button type="button" className={SMALL_BUTTON_CLASS} onClick={onOpenTasks}>
            {t("teams.projectSpace.tabs.tasks")}
          </button>
        </div>
        {runningTasks.length === 0 ? (
          <p className="py-6 text-center text-xs text-text-faint">
            {t("teams.projectSpace.overview.noRunningTasks")}
          </p>
        ) : (
          <div className="mt-3 space-y-2">{runningTasks.map(renderTaskRow)}</div>
        )}
      </section>

      <section className={CARD_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className={SECTION_TITLE_CLASS}>{t("teams.projectSpace.overview.recentTasksTitle")}</h3>
          <div className="inline-flex rounded-lg border border-border bg-surface-card p-0.5">
            <button
              type="button"
              aria-pressed={taskFilter === "mine"}
              onClick={() => setTaskFilter("mine")}
              className="rounded-md px-2.5 py-1 text-xs text-text-muted hover:text-text-strong aria-pressed:bg-surface-cardSolid aria-pressed:font-medium aria-pressed:text-text-strong"
            >
              {t("teams.projectSpace.overview.filterMine")}
            </button>
            <button
              type="button"
              aria-pressed={taskFilter === "all"}
              onClick={() => setTaskFilter("all")}
              className="rounded-md px-2.5 py-1 text-xs text-text-muted hover:text-text-strong aria-pressed:bg-surface-cardSolid aria-pressed:font-medium aria-pressed:text-text-strong"
            >
              {t("teams.projectSpace.overview.filterAll")}
            </button>
          </div>
        </div>
        {filteredTasks.length === 0 ? (
          <p className="py-6 text-center text-xs text-text-faint">
            {t("teams.projectSpace.overview.noTasks")}
          </p>
        ) : (
          <div className="mt-3 space-y-2">{filteredTasks.map(renderTaskRow)}</div>
        )}
      </section>

      <section className={CARD_CLASS}>
        <h3 className={SECTION_TITLE_CLASS}>{t("teams.projectSpace.overview.recentArtifactsTitle")}</h3>
        {overview.recent_artifacts.length === 0 ? (
          <p className="py-6 text-center text-xs text-text-faint">
            {t("teams.projectSpace.overview.noArtifacts")}
          </p>
        ) : (
          <div className="mt-3 space-y-2">
            {overview.recent_artifacts.map((artifact) => (
              <button
                key={artifact.artifact_id}
                type="button"
                onClick={onOpenArtifacts}
                className="flex w-full items-center gap-2 rounded-xl border border-border bg-surface-cardSolid px-3.5 py-2.5 text-left transition hover:border-border-strong"
              >
                <span className="min-w-0 flex-1 truncate font-medium text-text-strong">
                  {artifact.title || artifact.path}
                </span>
                <span className="shrink-0 text-[11px] text-text-faint">
                  {formatTs(artifact.created_at_ts)}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
