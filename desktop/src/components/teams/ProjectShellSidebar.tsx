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
  variant = "row",
}: {
  avatarIds: string[];
  labelFor: (avatarId: string) => string;
  variant?: "row" | "footer";
}) {
  const maxVisible = variant === "footer" ? 3 : 2;
  const ids = avatarIds.filter(Boolean).slice(0, maxVisible);
  if (ids.length === 0) {
    const boxClass = variant === "footer" ? "h-5 w-5" : "h-8 w-8";
    return (
      <span
        className={`flex ${boxClass} shrink-0 items-center justify-center rounded-full bg-surface-cardStrong text-text-muted`}
      >
        <MessageSquare size={variant === "footer" ? 11 : 14} aria-hidden />
      </span>
    );
  }
  if (variant === "footer") {
    return (
      <span className="flex h-5 shrink-0 items-center -space-x-1.5" aria-hidden>
        {ids.map((avatarId) => (
          <span
            key={avatarId}
            className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center overflow-hidden rounded-full ring-[1.5px] ring-surface-panel"
          >
            <span className="flex scale-[0.64] items-center justify-center">
              <ChatImAvatar size="sm" avatarId={avatarId} label={labelFor(avatarId)} />
            </span>
          </span>
        ))}
      </span>
    );
  }
  return (
    <span className="flex h-8 w-9 shrink-0 items-center justify-center -space-x-2" aria-hidden>
      {ids.map((avatarId) => (
        <span
          key={avatarId}
          className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center overflow-hidden rounded-full ring-[1.5px] ring-surface-panel"
        >
          <span className="flex scale-[0.78] items-center justify-center">
            <ChatImAvatar size="sm" avatarId={avatarId} label={labelFor(avatarId)} />
          </span>
        </span>
      ))}
    </span>
  );
}

const ROW_BASE =
  "flex w-full items-center gap-2.5 rounded-xl border px-2 py-1.5 text-left transition-[background-color,border-color,transform] duration-150 active:scale-[0.99]";
const ROW_IDLE = "border-transparent hover:bg-surface-hover";
const ROW_ACTIVE = "border-border-strong bg-surface-cardStrong shadow-[0_1px_2px_rgba(0,0,0,0.04)]";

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

  const avatarById = useMemo(() => new Map(avatars.map((a) => [a.id, a])), [avatars]);

  const labelForAvatar = useMemo(() => {
    const memberName = new Map(
      members.map((m) => [m.avatar_id, m.role_name || m.role_key]),
    );
    return (avatarId: string): string =>
      avatarById.get(avatarId)?.name || memberName.get(avatarId) || avatarId;
  }, [avatarById, members]);

  const roleSubtitleForMember = useMemo(() => {
    return (member: TeamMember, displayName: string): string => {
      const av = avatarById.get(member.avatar_id);
      const candidates = [
        (member.role_name || "").trim(),
        (av?.role || "").trim(),
        (av?.description || "").trim(),
      ];
      for (const candidate of candidates) {
        if (candidate && candidate !== displayName) return candidate;
      }
      return "";
    };
  }, [avatarById]);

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

  const assistantName =
    team.assistant?.name?.trim() ||
    t("teams.projectShell.assistantDefault", { defaultValue: "团队助理" });
  const assistantPreview =
    overview?.assistant_preview?.preview?.trim() ||
    t("teams.projectShell.assistantPreviewFallback", { defaultValue: "跟进你的所有任务与团队协作…" });
  const assistantActive = activeSelection.kind === "assistant";

  return (
    <aside
      data-testid="project-shell-sidebar"
      className="flex h-full w-[252px] shrink-0 flex-col border-r border-border bg-surface-panel"
    >
      <div className="flex items-center gap-1 border-b border-border/80 px-2.5 py-2.5">
        <button
          type="button"
          aria-label={t("teams.projectShell.back", { defaultValue: "返回项目空间" })}
          onClick={onBack}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-[background-color,color] duration-150 hover:bg-surface-hover hover:text-text-strong"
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

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3">
        <button
          type="button"
          aria-pressed={activeSelection.kind === "workbench"}
          onClick={onOpenWorkbench}
          className={`flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-[background-color,border-color,transform] duration-150 active:scale-[0.99] ${
            activeSelection.kind === "workbench"
              ? "border-border-strong bg-surface-cardSolid shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
              : "border-transparent bg-surface-card/70 hover:border-border hover:bg-surface-hover"
          }`}
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-surface-cardStrong text-text-subtle">
            <LayoutGrid size={14} aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold tracking-[-0.01em] text-text-strong">
              {t("teams.projectShell.workbench", { defaultValue: "工作台" })}
            </span>
            <span className="block truncate text-[10.5px] text-text-faint">
              {t("teams.projectShell.workbenchSubtitle", { defaultValue: "概览 · 任务总览 · 产物空间 · Flow" })}
            </span>
          </span>
          <ChevronRight size={13} aria-hidden className="shrink-0 text-text-faint" />
        </button>

        <div className="mt-4">
          <div className="mb-1.5 px-1 text-[10.5px] font-semibold tracking-[0.04em] text-text-faint">
            {t("teams.projectShell.pinned", { defaultValue: "置顶" })}
          </div>
          <button
            type="button"
            aria-pressed={assistantActive}
            onClick={onOpenAssistant}
            className={`group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition-[background-color,box-shadow,transform] duration-150 active:scale-[0.99] ${
              assistantActive
                ? "bg-[#18191d] text-white shadow-sm ring-1 ring-indigo-400/50 [html[data-theme=dark]_&]:bg-surface-cardStrong [html[data-theme=dark]_&]:text-text-strong [html[data-theme=dim]_&]:bg-surface-cardStrong [html[data-theme=dim]_&]:text-text-strong"
                : "bg-[#22242a] text-white/95 shadow-[0_1px_3px_rgba(0,0,0,0.08)] hover:bg-[#18191d] [html[data-theme=dark]_&]:bg-surface-card [html[data-theme=dark]_&]:text-text-strong [html[data-theme=dark]_&]:ring-1 [html[data-theme=dark]_&]:ring-border [html[data-theme=dark]_&]:hover:bg-surface-cardStrong [html[data-theme=dim]_&]:bg-surface-card [html[data-theme=dim]_&]:text-text-strong [html[data-theme=dim]_&]:ring-1 [html[data-theme=dim]_&]:ring-border [html[data-theme=dim]_&]:hover:bg-surface-cardStrong"
            }`}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/12 text-white [html[data-theme=dark]_&]:bg-surface-cardStrong [html[data-theme=dark]_&]:text-text-strong [html[data-theme=dim]_&]:bg-surface-cardStrong [html[data-theme=dim]_&]:text-text-strong">
              <Bot size={16} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-[13px] font-semibold tracking-[-0.01em]">{assistantName}</span>
                <span className="shrink-0 rounded-full bg-indigo-500/25 px-1.5 py-px text-[9.5px] font-medium text-indigo-200 [html[data-theme=dark]_&]:bg-indigo-500/20 [html[data-theme=dark]_&]:text-indigo-300 [html[data-theme=dim]_&]:bg-indigo-500/20 [html[data-theme=dim]_&]:text-indigo-300">
                  Super Agent
                </span>
                {overview?.assistant_preview?.running ? (
                  <span
                    data-testid="assistant-running-dot"
                    className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-sky-400"
                    aria-hidden
                  />
                ) : null}
              </span>
              <span className="mt-0.5 block truncate text-[11px] text-white/60 [html[data-theme=dark]_&]:text-text-faint [html[data-theme=dim]_&]:text-text-faint">
                {assistantPreview}
              </span>
            </span>
          </button>
        </div>

        <div className="mt-4">
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="text-[10.5px] font-semibold tracking-[0.04em] text-text-faint">
              {t("teams.projectShell.groups", { defaultValue: "群聊 {{count}}", count: groups.length })}
            </span>
            <button
              type="button"
              aria-label={t("teams.projectShell.createGroup", { defaultValue: "新建讨论组" })}
              onClick={onCreateGroup}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition-[background-color,color] duration-150 hover:bg-surface-hover hover:text-text-strong"
            >
              <Plus size={14} aria-hidden />
            </button>
          </div>
          {groups.length === 0 ? (
            <p className="px-1.5 py-1.5 text-[11px] text-text-faint">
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
                  <StackedGroupAvatars
                    avatarIds={group.avatar_ids}
                    labelFor={labelForAvatar}
                    variant="row"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium text-text-strong">
                        {group.name}
                      </span>
                      {group.group_kind === "main" || ov?.group_kind === "main" ? (
                        <span className="shrink-0 rounded bg-surface-cardStrong px-1 py-px text-[9.5px] font-medium text-text-faint">
                          {t("teams.projectShell.mainGroup", { defaultValue: "主群" })}
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-text-faint">
                      {previewLine}
                    </span>
                  </span>
                  {running ? (
                    <span
                      data-testid="group-running-dot"
                      className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-sky-500"
                      aria-hidden
                    />
                  ) : timeLabel ? (
                    <span className="shrink-0 text-[10px] tabular-nums text-text-faint">
                      {timeLabel}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-4 pb-2">
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="text-[10.5px] font-semibold tracking-[0.04em] text-text-faint">
              {t("teams.projectShell.dms", { defaultValue: "私聊" })}
            </span>
            <button
              type="button"
              aria-label={t("teams.projectShell.addExpert", { defaultValue: "管理或添加专家" })}
              onClick={onOpenRoster}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition-[background-color,color] duration-150 hover:bg-surface-hover hover:text-text-strong"
            >
              <Plus size={14} aria-hidden />
            </button>
          </div>
          {dmMembers.length === 0 ? (
            <p className="px-1.5 py-1.5 text-[11px] text-text-faint">
              {t("teams.projectShell.noDms", { defaultValue: "暂无专家私聊" })}
            </p>
          ) : null}
          <div className="space-y-0.5">
            {dmMembers.map((member) => {
              const displayName = labelForAvatar(member.avatar_id);
              const preview = overview?.member_previews?.[member.avatar_id];
              const subtitle = preview?.preview?.trim() || roleSubtitleForMember(member, displayName);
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
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full">
                    <span className="flex scale-[0.92] items-center justify-center">
                      <ChatImAvatar size="sm" avatarId={member.avatar_id} label={displayName} />
                    </span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-text-strong">
                      {displayName}
                    </span>
                    {subtitle ? (
                      <span className="mt-0.5 block truncate text-[11px] text-text-faint">
                        {subtitle}
                      </span>
                    ) : null}
                  </span>
                  {preview?.running ? (
                    <span
                      data-testid="dm-running-dot"
                      className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-sky-500"
                      aria-hidden
                    />
                  ) : timeLabel ? (
                    <span className="shrink-0 text-[10px] tabular-nums text-text-faint">
                      {timeLabel}
                    </span>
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
        className={`flex h-11 w-full shrink-0 items-center gap-2 border-t border-border/80 px-3 text-left transition-[background-color] duration-150 ${
          activeSelection.kind === "roster" ? "bg-surface-cardStrong" : "hover:bg-surface-hover"
        }`}
      >
        <StackedGroupAvatars
          avatarIds={members.filter((m) => m.member_kind === "agent").map((m) => m.avatar_id)}
          labelFor={labelForAvatar}
          variant="footer"
        />
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-text-subtle">
          {t("teams.projectShell.roster", { defaultValue: "专家团队 · 花名册" })}
        </span>
        <span className="shrink-0 text-[11px] tabular-nums text-text-faint">{members.length}</span>
        <ChevronRight size={13} aria-hidden className="shrink-0 text-text-faint" />
      </button>
    </aside>
  );
}
