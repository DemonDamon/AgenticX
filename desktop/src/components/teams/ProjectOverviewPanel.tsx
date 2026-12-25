import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Activity, ArrowRight, Boxes, MessagesSquare, Package, Users } from "lucide-react";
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
import { ProjectAvatar } from "./ProjectAvatar";
import { SECONDARY_BUTTON_CLASS, SMALL_BUTTON_CLASS } from "./styles";
import type { TeamNotice } from "./TeamMembersPanel";

type Props = {
  team: Team;
  members: TeamMember[];
  onOpenGroup: (group: { id: string; name: string; avatarIds?: string[] }) => void;
  onOpenTasks: () => void;
  onOpenArtifacts: () => void;
  onOpenRoster?: () => void;
  onNotice: (notice: TeamNotice) => void;
};

type TaskFilter = "mine" | "all";

function formatShortTs(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const date = new Date(ts * 1000);
  const now = new Date();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}`;
  const mon = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${mon}/${day} ${hh}:${mm}`;
}

function taskStatusDotClass(status: UnifiedTaskRow["status"]): string {
  switch (status) {
    case "in_progress":
      return "bg-sky-500 animate-pulse";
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

const SECTION_HEADING_CLASS =
  "text-[12.5px] font-semibold tracking-[0.01em] text-text-subtle";
const RECENT_TASKS_LIMIT = 5;
const RECENT_ARTIFACTS_LIMIT = 4;

export function ProjectOverviewPanel({
  team,
  members,
  onOpenGroup,
  onOpenTasks,
  onOpenArtifacts,
  onOpenRoster,
}: Props) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const storeGroups = useAppStore((s) => s.groups) ?? [];
  const avatars = useAppStore((s) => s.avatars) ?? [];
  const openTaskDetail = useAppStore((s) => s.openTaskDetail);

  const [overview, setOverview] = useState<TeamOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("all");

  const avatarNameById = useMemo(
    () => new Map(avatars.map((avatar) => [avatar.id, avatar.name])),
    [avatars],
  );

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

  const memberNamesForGroup = (group: OverviewGroup): string[] =>
    group.avatar_ids.map((id) => {
      const fromStore = avatarNameById.get(id);
      if (fromStore) return fromStore;
      const found = members.find((m) => m.avatar_id === id);
      return found?.role_name || found?.role_key || id;
    });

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
  const primaryGroup =
    overview.groups.find((g) => g.group_kind === "main") ?? overview.groups[0] ?? null;
  const statItems = [
    {
      label: t("teams.projectSpace.overview.statsMembers"),
      value: stats.member_count ?? members.length,
      icon: Users,
      onClick: onOpenRoster,
    },
    {
      label: t("teams.projectSpace.overview.statsGroups"),
      value: stats.group_count ?? overview.groups.length,
      icon: MessagesSquare,
      onClick: primaryGroup ? () => enterOverviewGroup(primaryGroup) : undefined,
    },
    {
      label: t("teams.projectSpace.overview.statsInProgress"),
      value: stats.in_progress_count ?? runningTasks.length,
      icon: Activity,
      onClick: onOpenTasks,
    },
    {
      label: t("teams.projectSpace.overview.statsArtifacts"),
      value: stats.artifact_count ?? overview.recent_artifacts.length,
      icon: Package,
      onClick: onOpenArtifacts,
    },
  ];

  const renderTaskRow = (task: UnifiedTaskRow) => {
    const canOpen = canOpenTask(task);
    const ownerLabel = taskOwnerLabel(task);
    return (
      <button
        key={`${task.source}:${task.id}`}
        type="button"
        onClick={() => {
          openTaskDetail(taskRefFromRow(task));
          if (canOpen) openTaskGroup(task);
        }}
        className="flex w-full items-center gap-2.5 px-4 py-3 text-left text-[13px] transition-[background-color] duration-150 hover:bg-surface-hover/70"
      >
        <span
          data-testid="task-status-dot"
          className={`h-2 w-2 shrink-0 rounded-full ${taskStatusDotClass(task.status)}`}
          aria-hidden
        />
        <span className="flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-full">
          <span className="flex scale-[0.72] items-center justify-center">
            <ChatImAvatar
              size="sm"
              variant="circle"
              avatarId={task.owner_id}
              label={ownerLabel || "专家"}
            />
          </span>
        </span>
        {ownerLabel ? (
          <span className="shrink-0 text-[12px] font-medium text-text-subtle">
            {ownerLabel}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate font-medium text-text-strong">{task.title}</span>
        <span className="shrink-0 text-[11px] tabular-nums text-text-faint">
          {formatShortTs(task.updated_at_ts)}
        </span>
      </button>
    );
  };

  const visibleTasks = filteredTasks.slice(0, RECENT_TASKS_LIMIT);
  const hiddenTaskCount = Math.max(0, filteredTasks.length - visibleTasks.length);
  const visibleArtifacts = overview.recent_artifacts.slice(0, RECENT_ARTIFACTS_LIMIT);
  const hiddenArtifactCount = Math.max(0, overview.recent_artifacts.length - visibleArtifacts.length);

  return (
    <div className="mx-auto max-w-[1040px] min-w-0 space-y-6 pb-8 text-[13px] text-text-primary">
      {degradedParts.length > 0 ? (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/[0.08] px-3.5 py-2.5 text-xs text-text-muted">
          {t("teams.projectSpace.overview.degradedHint", { parts: degradedParts.join(", ") })}
        </p>
      ) : null}

      {/* Open Hero Header + Unified 4-Col KPI Strip (no nested cards) */}
      <section className="space-y-4">
        <div className="flex items-center gap-3.5">
          <ProjectAvatar
            avatarUrl={team.avatar_url}
            name={overview.team.name || team.name}
            seed={team.id}
            size="lg"
          />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[20px] font-semibold tracking-[-0.02em] text-text-strong">
              {overview.team.name || team.name}
            </h2>
            {overview.team.description ? (
              <p className="mt-0.5 line-clamp-2 text-[13px] leading-relaxed text-text-muted">
                {overview.team.description}
              </p>
            ) : overview.team.norms ? (
              <p className="mt-0.5 line-clamp-2 text-[13px] leading-relaxed text-text-muted">
                {overview.team.norms}
              </p>
            ) : null}
          </div>
        </div>

        <div className="grid grid-cols-2 divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface-cardSolid sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          {statItems.map(({ label, value, icon: Icon, onClick }) =>
            onClick ? (
              <button
                key={label}
                type="button"
                onClick={onClick}
                className="group/kpi flex flex-col items-start px-4 py-3.5 text-left transition-[background-color] duration-150 hover:bg-surface-hover/55"
              >
                <span className="inline-flex items-center gap-1.5 text-[11.5px] text-text-faint transition-colors group-hover/kpi:text-text-subtle">
                  <Icon size={12.5} strokeWidth={1.65} aria-hidden />
                  <span>{label}</span>
                </span>
                <p className="mt-2 text-[22px] font-semibold leading-none tabular-nums tracking-[-0.02em] text-text-strong">
                  {value}
                </p>
              </button>
            ) : (
              <div key={label} className="flex flex-col items-start px-4 py-3.5">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] text-text-faint">
                  <Icon size={12.5} strokeWidth={1.65} aria-hidden />
                  <span>{label}</span>
                </span>
                <p className="mt-2 text-[22px] font-semibold leading-none tabular-nums tracking-[-0.02em] text-text-strong">
                  {value}
                </p>
              </div>
            ),
          )}
        </div>
      </section>

      {/* Main 2-Column Balanced Workspace Grid */}
      <div className="grid gap-7 lg:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.85fr)] lg:gap-8">
        {/* Left: Running Status + Recent Tasks */}
        <div className="min-w-0 space-y-6">
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <h3 className={SECTION_HEADING_CLASS}>{t("teams.projectSpace.overview.runningTitle")}</h3>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-[11.5px] text-text-faint transition-[color] duration-150 hover:text-text-strong"
                onClick={onOpenTasks}
              >
                <span>{t("teams.projectSpace.tabs.tasks")}</span>
                <ArrowRight size={11.5} aria-hidden />
              </button>
            </div>
            {runningTasks.length === 0 ? (
              <div className="flex items-center gap-2.5 rounded-xl border border-border/80 bg-surface-card/60 px-4 py-3 text-[12.5px] text-text-faint">
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500/70" aria-hidden />
                <span>{t("teams.projectSpace.overview.noRunningTasks")}</span>
              </div>
            ) : (
              <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface-cardSolid">
                {runningTasks.map(renderTaskRow)}
              </div>
            )}
          </section>

          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className={SECTION_HEADING_CLASS}>
                {t("teams.projectSpace.overview.recentTasksTitle")}
              </h3>
              <div className="inline-flex rounded-lg border border-border bg-surface-card p-0.5">
                <button
                  type="button"
                  aria-pressed={taskFilter === "mine"}
                  onClick={() => setTaskFilter("mine")}
                  className="rounded-md px-2.5 py-1 text-[11.5px] text-text-muted transition-[background-color,color] duration-150 hover:text-text-strong aria-pressed:bg-surface-cardSolid aria-pressed:font-medium aria-pressed:text-text-strong"
                >
                  {t("teams.projectSpace.overview.filterMine")}
                </button>
                <button
                  type="button"
                  aria-pressed={taskFilter === "all"}
                  onClick={() => setTaskFilter("all")}
                  className="rounded-md px-2.5 py-1 text-[11.5px] text-text-muted transition-[background-color,color] duration-150 hover:text-text-strong aria-pressed:bg-surface-cardSolid aria-pressed:font-medium aria-pressed:text-text-strong"
                >
                  {t("teams.projectSpace.overview.filterAll")}
                </button>
              </div>
            </div>
            {filteredTasks.length === 0 ? (
              <div className="rounded-xl border border-border bg-surface-cardSolid px-4 py-8 text-center text-xs text-text-faint">
                {t("teams.projectSpace.overview.noTasks")}
              </div>
            ) : (
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface-cardSolid">
                {visibleTasks.map(renderTaskRow)}
                <button
                  type="button"
                  onClick={onOpenTasks}
                  className="flex w-full items-center justify-center gap-1.5 bg-surface-card/45 px-4 py-2.5 text-[12px] font-medium text-text-muted transition-[background-color,color] duration-150 hover:bg-surface-hover/70 hover:text-text-strong"
                >
                  <span>
                    {hiddenTaskCount > 0
                      ? t("teams.projectSpace.overview.viewMoreTasksCount", {
                          defaultValue: "查看更多（还有 {{count}} 条）",
                          count: hiddenTaskCount,
                        })
                      : t("teams.projectSpace.overview.viewMoreTasks", {
                          defaultValue: "查看更多",
                        })}
                  </span>
                  <ArrowRight size={12} aria-hidden />
                </button>
              </div>
            )}
          </section>
        </div>

        {/* Right: Groups + Recent Artifacts */}
        <div className="min-w-0 space-y-6">
          <section className="space-y-2.5">
            <h3 className={SECTION_HEADING_CLASS}>{t("teams.projectSpace.overview.groupsTitle")}</h3>
            <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface-cardSolid">
              {overview.groups.map((group) => {
                const memberNames = memberNamesForGroup(group);
                const runningNames = group.running_agents.map(
                  (agent) => agent.avatar_name || agent.agent_id,
                );
                const visibleAvatarIds = group.avatar_ids.filter(Boolean).slice(0, 3);
                return (
                  <div
                    key={group.group_id}
                    className="flex items-start gap-3 px-4 py-3.5 transition-[background-color] duration-150 hover:bg-surface-hover/50"
                  >
                    <div className="mt-0.5 flex shrink-0 items-center -space-x-1.5" aria-hidden>
                      {visibleAvatarIds.map((aid) => (
                        <span
                          key={aid}
                          className="inline-flex h-5 w-5 items-center justify-center overflow-hidden rounded-full ring-[1.5px] ring-surface-cardSolid"
                        >
                          <span className="flex scale-[0.72] items-center justify-center">
                            <ChatImAvatar
                              size="sm"
                              avatarId={aid}
                              label={avatarNameById.get(aid) || aid}
                            />
                          </span>
                        </span>
                      ))}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-text-strong">{group.name}</span>
                        <span className="shrink-0 rounded bg-surface-card px-1.5 py-px text-[10px] text-text-muted">
                          {group.group_kind === "main"
                            ? t("teams.projectSpace.overview.mainBadge")
                            : t("teams.projectSpace.overview.subBadge")}
                        </span>
                      </div>
                      {memberNames.length > 0 ? (
                        <p className="mt-1 truncate text-[11.5px] text-text-muted">
                          {memberNames.join("、")}
                        </p>
                      ) : null}
                      <p className="mt-0.5 text-[11px] text-text-faint">
                        {runningNames.length > 0
                          ? t("teams.projectSpace.overview.runningMembers", {
                              names: runningNames.join("、"),
                            })
                          : t("teams.projectSpace.overview.noRunningMembers")}
                      </p>
                    </div>
                    <button
                      type="button"
                      className={`${SMALL_BUTTON_CLASS} shrink-0`}
                      onClick={() => enterOverviewGroup(group)}
                    >
                      {t("teams.projectSpace.overview.enterGroup")}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5">
            <h3 className={SECTION_HEADING_CLASS}>
              {t("teams.projectSpace.overview.recentArtifactsTitle")}
            </h3>
            {overview.recent_artifacts.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-surface-card/40 px-4 py-8 text-center">
                <Boxes size={20} strokeWidth={1.5} className="text-text-faint" aria-hidden />
                <p className="mt-2 text-xs text-text-faint">
                  {t("teams.projectSpace.overview.noArtifacts")}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface-cardSolid">
                {visibleArtifacts.map((artifact) => (
                  <button
                    key={artifact.artifact_id}
                    type="button"
                    onClick={onOpenArtifacts}
                    className="flex w-full items-center gap-2.5 px-4 py-3 text-left transition-[background-color] duration-150 hover:bg-surface-hover/60"
                  >
                    <Package size={14} strokeWidth={1.6} className="shrink-0 text-text-faint" aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium text-text-strong">
                      {artifact.title || artifact.path}
                    </span>
                    <span className="shrink-0 text-[11px] tabular-nums text-text-faint">
                      {formatShortTs(artifact.created_at_ts)}
                    </span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={onOpenArtifacts}
                  className="flex w-full items-center justify-center gap-1.5 bg-surface-card/45 px-4 py-2.5 text-[12px] font-medium text-text-muted transition-[background-color,color] duration-150 hover:bg-surface-hover/70 hover:text-text-strong"
                >
                  <span>
                    {hiddenArtifactCount > 0
                      ? t("teams.projectSpace.overview.viewMoreArtifactsCount", {
                          defaultValue: "查看更多（还有 {{count}} 项）",
                          count: hiddenArtifactCount,
                        })
                      : t("teams.projectSpace.overview.viewMoreArtifacts", {
                          defaultValue: "查看更多",
                        })}
                  </span>
                  <ArrowRight size={12} aria-hidden />
                </button>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
