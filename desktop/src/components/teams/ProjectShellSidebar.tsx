import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Bot, ChevronRight, LayoutGrid, MessageSquare, Plus } from "lucide-react";
import { useAppStore } from "../../store";
import { ChatImAvatar } from "../messages/ImBubble";
import { ProjectSwitcherMenu } from "./ProjectSwitcherMenu";
import type { ProjectGroup, Team, TeamMember, TeamOverview } from "./api";

export type ProjectShellSelection =
  | { kind: "workbench" }
  | { kind: "assistant" }
  | { kind: "group"; groupId: string }
  | { kind: "dm"; avatarId: string }
  | { kind: "roster" }
  | { kind: "settings" };

type Props = {
  team: Team;
  teams: Team[];
  members: TeamMember[];
  groups: ProjectGroup[];
  overview: TeamOverview | null;
  canEdit: boolean;
  activeSelection: ProjectShellSelection;
  onBack: () => void;
  onSelectTeam: (teamId: string) => void;
  onOpenWorkbench: () => void;
  onOpenAssistant: () => void;
  onOpenGroup: (group: ProjectGroup) => void;
  onOpenDm: (avatarId: string, displayName: string) => void;
  onOpenRoster: () => void;
  onOpenSettings: () => void;
  onCreateGroup: () => void;
};

function formatCompactTime(tsSeconds: number): string {
  if (!tsSeconds || !Number.isFinite(tsSeconds)) return "";
  const date = new Date(tsSeconds * 1000);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return "昨天";
  }
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${mm}/${dd}`;
}

function StackedGroupAvatars({
  avatarIds,
  labelFor,
}: {
  avatarIds: string[];
  labelFor: (avatarId: string) => string;
}) {
  const ids = avatarIds.filter(Boolean).slice(0, 3);
  if (ids.length === 0) {
    return (
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-cardStrong text-text-muted">
        <MessageSquare size={15} aria-hidden />
      </span>
    );
  }
  return (
    <span className="flex shrink-0 items-center -space-x-1.5" aria-hidden>
      {ids.map((avatarId) => (
        <span key={avatarId} className="inline-flex shrink-0 rounded-full ring-1 ring-surface-panel">
          <ChatImAvatar size="sm" avatarId={avatarId} label={labelFor(avatarId)} />
        </span>
      ))}
    </span>
  );
}

const ROW_BASE =
  "flex w-full items-center gap-2.5 rounded-xl border px-2 py-2 text-left transition";
const ROW_IDLE = "border-transparent hover:bg-surface-hover";
const ROW_ACTIVE = "border-border-strong bg-surface-cardStrong";

export function ProjectShellSidebar({
  team,
  teams,
  members,
  groups,
  overview,
  activeSelection,
  onBack,
  onSelectTeam,
  onOpenWorkbench,
  onOpenAssistant,
  onOpenGroup,
  onOpenDm,
  onOpenRoster,
  onOpenSettings,
  onCreateGroup,
}: Props) {
  const { t } = useTranslation("workspace");
  const avatars = useAppStore((s) => s.avatars);

  const labelForAvatar = useMemo(() => {
    const byId = new Map(avatars.map((a) => [a.id, a.name]));
    const memberName = new Map(
      members.map((m) => [m.avatar_id, m.role_name || m.role_key]),
    );
    return (avatarId: string): string =>
      byId.get(avatarId) || memberName.get(avatarId) || avatarId;
  }, [avatars, members]);

  const overviewGroupById = useMemo(() => {
    const map = new Map<string, NonNullable<TeamOverview["groups"]>[number]>();
    for (const g of overview?.groups ?? []) map.set(g.group_id, g);
    return map;
  }, [overview]);

  const dmMembers = useMemo(() => {
    const previews = overview?.member_previews ?? {};
    return members
      .filter((m) => m.member_kind === "agent" && m.avatar_id)
      .slice()
      .sort(
        (a, b) =>
          (previews[b.avatar_id]?.last_activity_ts ?? 0) -
          (previews[a.avatar_id]?.last_activity_ts ?? 0),
      )
      .slice(0, 6);
  }, [members, overview]);

  const assistantName = team.assistant?.name?.trim() || t("teams.projectShell.assistantDefault", { defaultValue: "团队助理" });
  const assistantPreview =
    overview?.assistant_preview?.preview?.trim() ||
    t("teams.projectShell.assistantPreviewFallback", { defaultValue: "跟进你的所有任务与团队协作…" });

  return (
    <aside
      data-testid="project-shell-sidebar"
      className="flex h-full w-[252px] shrink-0 flex-col border-r border-border bg-surface-panel"
    >
      <div className="flex items-center gap-1.5 border-b border-border px-3 py-2.5">
        <button
          type="button"
          aria-label={t("teams.projectShell.back", { defaultValue: "返回项目空间" })}
          onClick={onBack}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition hover:bg-surface-hover hover:text-text-strong"
        >
          <ArrowLeft size={15} aria-hidden />
        </button>
        <div className="min-w-0 flex-1">
          <ProjectSwitcherMenu
            currentTeam={team}
            teams={teams}
            onSelectTeam={onSelectTeam}
            onOpenSettings={onOpenSettings}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <button
          type="button"
          aria-pressed={activeSelection.kind === "workbench"}
          onClick={onOpenWorkbench}
          className={`mx-2.5 mt-2.5 flex w-[calc(100%-20px)] items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
            activeSelection.kind === "workbench" ? ROW_ACTIVE : `${ROW_IDLE} bg-surface-card`
          }`}
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-cardStrong text-text-muted">
            <LayoutGrid size={16} aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold text-text-strong">
              {t("teams.projectShell.workbench", { defaultValue: "工作台" })}
            </span>
            <span className="block truncate text-[11px] text-text-faint">
              {t("teams.projectShell.workbenchSubtitle", { defaultValue: "概览 · 任务总览 · 产物空间 · Flow" })}
            </span>
          </span>
          <ChevronRight size={14} aria-hidden className="shrink-0 text-text-faint" />
        </button>

        <div className="mx-2.5 mt-3">
          <div className="mb-1.5 px-1 text-[11px] font-medium text-text-faint">
            {t("teams.projectShell.pinned", { defaultValue: "置顶" })}
          </div>
          <button
            type="button"
            aria-pressed={activeSelection.kind === "assistant"}
            onClick={onOpenAssistant}
            className={`${ROW_BASE} ${
              activeSelection.kind === "assistant" ? ROW_ACTIVE : `${ROW_IDLE} bg-surface-card`
            }`}
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-cardStrong text-text-strong">
              <Bot size={18} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-[13px] font-semibold text-text-strong">{assistantName}</span>
                <span className="shrink-0 rounded-full border border-border bg-surface-hover px-1.5 py-px text-[10px] font-medium text-text-muted">
                  Super Agent
                </span>
                {overview?.assistant_preview?.running ? (
                  <span
                    data-testid="assistant-running-dot"
                    className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-sky-500"
                    aria-hidden
                  />
                ) : null}
              </span>
              <span className="mt-0.5 block truncate text-[11px] text-text-faint">{assistantPreview}</span>
            </span>
          </button>
        </div>

        <div className="mt-3 px-2.5">
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-[11px] font-medium text-text-faint">
              {t("teams.projectShell.groups", { defaultValue: "群聊 {{count}}", count: groups.length })}
            </span>
            <button
              type="button"
              aria-label={t("teams.projectShell.createGroup", { defaultValue: "新建讨论组" })}
              onClick={onCreateGroup}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition hover:bg-surface-hover hover:text-text-strong"
            >
              <Plus size={14} aria-hidden />
            </button>
          </div>
          {groups.length === 0 ? (
            <p className="px-1 py-1 text-[11px] text-text-faint">
              {t("teams.projectShell.noGroups", { defaultValue: "暂无群聊" })}
            </p>
          ) : null}
          <div className="space-y-0.5">
            {groups.map((group) => {
              const ov = overviewGroupById.get(group.id);
              const selected =
                activeSelection.kind === "group" && activeSelection.groupId === group.id;
              const previewLine = ov?.last_preview
                ? ov.last_sender
                  ? `${ov.last_sender}：${ov.last_preview}`
                  : ov.last_preview
                : `${group.avatar_ids.length} 位成员`;
              const running = (ov?.running_agents?.length ?? 0) > 0;
              const timeLabel = formatCompactTime(ov?.last_activity_ts ?? 0);
              return (
                <button
                  key={group.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onOpenGroup(group)}
                  className={`${ROW_BASE} ${selected ? ROW_ACTIVE : ROW_IDLE}`}
                >
                  <StackedGroupAvatars avatarIds={group.avatar_ids} labelFor={labelForAvatar} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium text-text-strong">{group.name}</span>
                      {group.group_kind === "main" || ov?.group_kind === "main" ? (
                        <span className="shrink-0 rounded bg-surface-cardStrong px-1 py-px text-[10px] text-text-faint">
                          {t("teams.projectShell.mainGroup", { defaultValue: "主群" })}
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-text-faint">{previewLine}</span>
                  </span>
                  {running ? (
                    <span
                      data-testid="group-running-dot"
                      className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-sky-500"
                      aria-hidden
                    />
                  ) : timeLabel ? (
                    <span className="shrink-0 text-[10px] text-text-faint">{timeLabel}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-3 px-2.5 pb-3">
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-[11px] font-medium text-text-faint">
              {t("teams.projectShell.dms", { defaultValue: "私聊" })}
            </span>
            <button
              type="button"
              aria-label={t("teams.projectShell.addExpert", { defaultValue: "管理或添加专家" })}
              onClick={onOpenRoster}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition hover:bg-surface-hover hover:text-text-strong"
            >
              <Plus size={14} aria-hidden />
            </button>
          </div>
          {dmMembers.length === 0 ? (
            <p className="px-1 py-1 text-[11px] text-text-faint">
              {t("teams.projectShell.noDms", { defaultValue: "暂无专家私聊" })}
            </p>
          ) : null}
          <div className="space-y-0.5">
            {dmMembers.map((member) => {
              const displayName = labelForAvatar(member.avatar_id);
              const preview = overview?.member_previews?.[member.avatar_id];
              const selected =
                activeSelection.kind === "dm" && activeSelection.avatarId === member.avatar_id;
              const timeLabel = formatCompactTime(preview?.last_activity_ts ?? 0);
              return (
                <button
                  key={member.member_id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onOpenDm(member.avatar_id, displayName)}
                  className={`${ROW_BASE} ${selected ? ROW_ACTIVE : ROW_IDLE}`}
                >
                  <span className="inline-flex shrink-0 rounded-full ring-1 ring-surface-panel">
                    <ChatImAvatar size="sm" avatarId={member.avatar_id} label={displayName} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-text-strong">{displayName}</span>
                    <span className="mt-0.5 block truncate text-[11px] text-text-faint">
                      {preview?.preview || member.role_name || member.role_key}
                    </span>
                  </span>
                  {preview?.running ? (
                    <span
                      data-testid="dm-running-dot"
                      className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-sky-500"
                      aria-hidden
                    />
                  ) : timeLabel ? (
                    <span className="shrink-0 text-[10px] text-text-faint">{timeLabel}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <button
        type="button"
        aria-pressed={activeSelection.kind === "roster"}
        onClick={onOpenRoster}
        className={`flex w-full shrink-0 items-center gap-2.5 border-t border-border p-2.5 text-left transition ${
          activeSelection.kind === "roster" ? "bg-surface-cardStrong" : "hover:bg-surface-hover"
        }`}
      >
        <StackedGroupAvatars
          avatarIds={members.filter((m) => m.member_kind === "agent").map((m) => m.avatar_id)}
          labelFor={labelForAvatar}
        />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-text-strong">
          {t("teams.projectShell.roster", { defaultValue: "专家团队 · 花名册" })}
        </span>
        <span className="shrink-0 text-[11px] text-text-faint">{members.length}</span>
        <ChevronRight size={14} aria-hidden className="shrink-0 text-text-faint" />
      </button>
    </aside>
  );
}
