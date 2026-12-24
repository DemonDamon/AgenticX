import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  Bot,
  ChevronRight,
  Folder,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  Layers,
  MessageSquare,
  Plus,
  Shrink,
} from "lucide-react";
import { useAppStore, type GroupChat } from "../../store";
import { usePaneNavigation } from "../../hooks/usePaneNavigation";
import { listTeams } from "../teams/api";
import { ProjectAvatar } from "../teams/ProjectAvatar";
import { TEAM_SPACE_ENTRY_ENABLED } from "../teams/team-space-flags";
import {
  formatSidebarRelativeTime,
  getSidebarSessionActivityTs,
  SIDEBAR_GROUP_SESSION_PREVIEW_LIMIT,
  sidebarSessionLabel,
  type SidebarSessionRow,
} from "../../utils/sidebar-session-history";
import { HoverTip } from "../ds/HoverTip";
import { SessionChannelMarks } from "./SessionChannelMarks";

const SPACES_EXPANDED_KEY = "agx-sidebar-spaces-expanded-v1";

export type SidebarLocalSpace = {
  id: string;
  name: string;
  path: string;
  created_at: number;
};

export type SidebarProjectRow = {
  id: string;
  name: string;
};

export type SidebarPersonalProject = {
  id: string;
  name: string;
  groupId?: string;
  avatarUrl?: string;
  assistantName?: string;
  assistantSessionId?: string;
};

type MenuState = { spaceId: string; x: number; y: number } | null;
type SpaceMenuAction = "reveal" | "remove";

type Props = {
  rowsBySpace: Record<string, SidebarSessionRow[]>;
  sessionsByGroup?: Record<string, SidebarSessionRow[]>;
  onOpenSession: (row: SidebarSessionRow) => void;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  spaces?: SidebarLocalSpace[];
  projects?: SidebarProjectRow[];
  personalProjects?: SidebarPersonalProject[];
  enterpriseLoggedIn?: boolean;
  wechatBoundId?: string;
  feishuBoundId?: string;
};

function loadExpanded(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(SPACES_EXPANDED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "boolean") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function countLabel(title: string, count: number, english: boolean): string {
  return english ? `${title} (${count})` : `${title}（${count}）`;
}

function isMainProjectGroup(group: GroupChat, proj: SidebarPersonalProject): boolean {
  return group.id === proj.groupId || group.groupKind === "main";
}

function projectGroupsFor(proj: SidebarPersonalProject, groups: GroupChat[]): GroupChat[] {
  return groups
    .filter((group) => group.teamId === proj.id || (proj.groupId != null && group.id === proj.groupId))
    .sort(
      (a, b) =>
        Number(isMainProjectGroup(b, proj)) - Number(isMainProjectGroup(a, proj)),
    );
}

export function SidebarSpaces({
  rowsBySpace,
  sessionsByGroup,
  onOpenSession,
  collapsed = false,
  onToggleCollapsed,
  spaces: spacesProp,
  projects: projectsProp,
  personalProjects: personalProjectsProp,
  enterpriseLoggedIn: loggedInProp,
  wechatBoundId = "",
  feishuBoundId = "",
}: Props) {
  const { t, i18n } = useTranslation("sidebar");
  const { t: tWorkspace } = useTranslation("workspace");
  const openProject = useAppStore((s) => s.openProject);
  const openTeamSpace = useAppStore((s) => s.openTeamSpace);
  const groups = useAppStore((s) => s.groups) ?? [];
  const apiToken = useAppStore((s) => s.apiToken) ?? "";
  const { newMetaTask, openGroupPane, openTeamAssistantPane } = usePaneNavigation();
  const [loadedSpaces, setLoadedSpaces] = useState<SidebarLocalSpace[]>([]);
  const [loadedProjects, setLoadedProjects] = useState<SidebarProjectRow[]>([]);
  const [loadedPersonalProjects, setLoadedPersonalProjects] = useState<SidebarPersonalProject[]>([]);
  const [loadedLoggedIn, setLoadedLoggedIn] = useState(false);
  const [personalProjectsLoadFailed, setPersonalProjectsLoadFailed] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => loadExpanded());
  const [menu, setMenu] = useState<MenuState>(null);

  const spaces = spacesProp ?? loadedSpaces;
  const loggedIn = loggedInProp ?? loadedLoggedIn;
  const projects = loggedIn ? (projectsProp ?? loadedProjects) : [];
  const personalProjects = personalProjectsProp ?? loadedPersonalProjects;
  const count = spaces.length + personalProjects.length + projects.length;
  const english = i18n.language.startsWith("en");

  const reload = useCallback(async () => {
    if (
      spacesProp !== undefined &&
      projectsProp !== undefined &&
      loggedInProp !== undefined &&
      personalProjectsProp !== undefined
    )
      return;
    try {
      if (spacesProp === undefined) {
        const listed = await window.agenticxDesktop.localSpacesList();
        setLoadedSpaces(Array.isArray(listed?.spaces) ? listed.spaces : []);
      }
    } catch (err) {
      console.warn("[SidebarSpaces] localSpacesList failed", err);
    }
    try {
      if (loggedInProp === undefined) {
        const account = await window.agenticxDesktop.loadEnterpriseAccount();
        setLoadedLoggedIn(Boolean(account.ok && account.loggedIn));
      }
    } catch {
      if (loggedInProp === undefined) setLoadedLoggedIn(false);
    }
    try {
      if (projectsProp === undefined) {
        const listed = await window.agenticxDesktop.collabProjectList();
        if (listed.ok && listed.data?.projects) {
          setLoadedProjects(listed.data.projects.map((project) => ({ id: project.id, name: project.name })));
        } else if (listed.error === "enterprise-login-required") {
          setLoadedProjects([]);
          if (loggedInProp === undefined) setLoadedLoggedIn(false);
        }
      }
    } catch (err) {
      console.warn("[SidebarSpaces] collabProjectList failed", err);
    }
    try {
      if (personalProjectsProp === undefined) {
        if (!TEAM_SPACE_ENTRY_ENABLED) {
          setLoadedPersonalProjects([]);
          setPersonalProjectsLoadFailed(false);
        } else {
          const teams = await listTeams(apiToken);
          setLoadedPersonalProjects(
            teams.map((team) => ({
              id: team.id,
              name: team.name,
              groupId: team.group_id ? team.group_id : undefined,
              avatarUrl: team.avatar_url || undefined,
              assistantName: team.assistant?.name || undefined,
              assistantSessionId: team.assistant?.session_id || undefined,
            })),
          );
          setPersonalProjectsLoadFailed(false);
        }
      }
    } catch {
      // Studio without the team route (404) or a network failure must never
      // break the local spaces / enterprise projects rendered above.
      // Keep any previously loaded projects; only surface the failure state.
      if (personalProjectsProp === undefined) {
        setLoadedPersonalProjects((prev) => (prev.length > 0 ? prev : []));
        setPersonalProjectsLoadFailed(true);
      }
    }
  }, [apiToken, loggedInProp, personalProjectsProp, projectsProp, spacesProp]);

  useEffect(() => {
    void reload();
    const onChanged = () => {
      void reload();
    };
    window.addEventListener("agenticx:spaces:changed", onChanged);
    const offAccount = window.agenticxDesktop?.onEnterpriseAccountChanged?.(() => {
      void reload();
    });
    return () => {
      window.removeEventListener("agenticx:spaces:changed", onChanged);
      offAccount?.();
    };
  }, [reload]);

  useEffect(() => {
    if (
      !personalProjectsLoadFailed ||
      personalProjects.length > 0 ||
      personalProjectsProp !== undefined
    )
      return;
    const timer = window.setInterval(() => {
      void reload();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [personalProjectsLoadFailed, personalProjects.length, personalProjectsProp, reload]);

  useEffect(() => {
    try {
      localStorage.setItem(SPACES_EXPANDED_KEY, JSON.stringify(expanded));
    } catch {
      /* ignore */
    }
  }, [expanded]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-space-menu]")) return;
      setMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menu]);

  const toggleSpace = (spaceId: string) => {
    setExpanded((prev) => ({ ...prev, [spaceId]: !prev[spaceId] }));
  };

  const collapseAll = () => {
    const next: Record<string, boolean> = {};
    for (const space of spaces) next[space.id] = false;
    for (const proj of personalProjects) next[`team:${proj.id}`] = false;
    setExpanded(next);
  };

  const createSpace = async () => {
    const picked = await window.agenticxDesktop.chooseDirectory();
    if (!picked.ok || picked.canceled || !picked.path) return;
    try {
      const created = await window.agenticxDesktop.localSpacesCreate({ path: picked.path });
      if (!created.ok) {
        console.warn("[SidebarSpaces] create failed", created.error);
        return;
      }
      setExpanded((prev) => ({ ...prev, [created.space.id]: true }));
      window.dispatchEvent(new CustomEvent("agenticx:spaces:changed"));
      await reload();
    } catch (err) {
      console.warn("[SidebarSpaces] create failed", err);
    }
  };

  const removeSpace = async (spaceId: string) => {
    try {
      await window.agenticxDesktop.localSpacesRemove({ id: spaceId });
      window.dispatchEvent(new CustomEvent("agenticx:spaces:changed"));
      await reload();
    } catch (err) {
      console.warn("[SidebarSpaces] remove failed", err);
    }
  };

  const runMenu = (action: SpaceMenuAction, space: SidebarLocalSpace) => {
    switch (action) {
      case "reveal":
        void window.agenticxDesktop.shellShowItemInFolder(space.path);
        break;
      case "remove":
        void removeSpace(space.id);
        break;
      default: {
        const _never: never = action;
        return _never;
      }
    }
    setMenu(null);
  };

  const menuSpace = menu ? spaces.find((space) => space.id === menu.spaceId) ?? null : null;

  return (
    <div>
      <div className="group/spaces flex h-7 items-center gap-1 rounded-md px-2 text-text-subtle transition-colors hover:bg-surface-hover hover:text-text-strong">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          aria-label={countLabel(t("spaces.title"), count, english)}
          onClick={() => onToggleCollapsed?.()}
        >
          <ChevronRight
            className={`h-3 w-3 shrink-0 text-text-faint transition-transform group-hover/spaces:text-text-strong ${
              collapsed ? "" : "rotate-90"
            }`}
            strokeWidth={1.85}
          />
          <span className="truncate text-[11.5px] font-semibold tracking-[0.02em]">
            {t("spaces.title")}
          </span>
          <span className="shrink-0 text-[11px] font-normal tabular-nums text-text-faint">
            {count}
          </span>
        </button>
        <div className="hidden shrink-0 items-center group-hover/spaces:flex">
          {count > 0 ? (
            <HoverTip label={t("spaces.collapseAll")}>
              <button
                type="button"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-muted hover:bg-surface-card hover:text-text-strong"
                aria-label={t("spaces.collapseAll")}
                onClick={collapseAll}
              >
                <Shrink className="h-3.5 w-3.5" strokeWidth={1.65} />
              </button>
            </HoverTip>
          ) : null}
          <HoverTip label={t("spaces.create")}>
            <button
              type="button"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-muted hover:bg-surface-card hover:text-text-strong"
              aria-label={t("spaces.create")}
              onClick={() => void createSpace()}
            >
              <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.65} />
            </button>
          </HoverTip>
        </div>
      </div>

      {collapsed ? null : (
        <div className="mt-1 space-y-0.5 pb-1">
          {spaces.map((space) => {
            const open = expanded[space.id] === true;
            const rows = rowsBySpace[space.id] ?? [];
            const SpaceFolderIcon = open ? FolderOpen : Folder;
            return (
              <div key={space.id}>
                <div
                  className="group/space flex h-[30px] w-full items-center gap-1 rounded-md pr-1.5 text-[13px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong"
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({ spaceId: space.id, x: event.clientX, y: event.clientY });
                  }}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 truncate pl-[18px] pr-2 text-left"
                    onClick={() => toggleSpace(space.id)}
                  >
                    <ChevronRight
                      className={`h-2.5 w-2.5 shrink-0 text-text-faint transition-transform ${
                        open ? "rotate-90" : ""
                      }`}
                      strokeWidth={2}
                      aria-hidden
                    />
                    <SpaceFolderIcon
                      className="h-[14px] w-[14px] shrink-0 text-text-subtle group-hover/space:text-text-strong"
                      strokeWidth={1.65}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate">{space.name}</span>
                  </button>
                  <HoverTip label={t("spaces.newTaskHere")}>
                    <button
                      type="button"
                      className="hidden h-6 w-6 items-center justify-center rounded-md text-text-muted hover:bg-surface-card hover:text-text-strong group-hover/space:inline-flex"
                      aria-label={t("spaces.newTaskHere")}
                      onClick={(event) => {
                        event.stopPropagation();
                        newMetaTask(undefined, { spaceId: space.id });
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" strokeWidth={1.65} />
                    </button>
                  </HoverTip>
                </div>
                {open && rows.length > 0 ? (
                  <div className="ml-[23px] mt-0.5 space-y-px border-l border-border pl-2">
                    {rows.map((row) => {
                      const title = sidebarSessionLabel(row);
                      const relative = formatSidebarRelativeTime(getSidebarSessionActivityTs(row));
                      return (
                        <button
                          key={row.session_id}
                          type="button"
                          className="agx-session-history-row flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[12.5px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong"
                          onClick={() => onOpenSession(row)}
                        >
                          <span className="min-w-0 flex-1 truncate">{title}</span>
                          <SessionChannelMarks
                            sessionId={row.session_id}
                            wechatBoundId={wechatBoundId}
                            feishuBoundId={feishuBoundId}
                          />
                          {relative ? (
                            <span className="shrink-0 text-[11px] tabular-nums text-text-faint">{relative}</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
          {personalProjects.map((proj) => {
            const expandedKey = `team:${proj.id}`;
            const open = expanded[expandedKey] === true;
            const projGroups = projectGroupsFor(proj, groups);
            return (
              <div key={expandedKey}>
                <div className="group/teamProject flex h-[30px] w-full items-center gap-1 rounded-md pr-1.5 text-[13px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong">
                  <button
                    type="button"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-faint transition-colors hover:bg-surface-card hover:text-text-strong"
                    aria-label={
                      open
                        ? tWorkspace("spaces.collapseProjectGroups")
                        : tWorkspace("spaces.expandProjectGroups")
                    }
                    aria-expanded={open}
                    onClick={() => toggleSpace(expandedKey)}
                  >
                    <ChevronRight
                      className={`h-2.5 w-2.5 shrink-0 transition-transform ${
                        open ? "rotate-90" : ""
                      }`}
                      strokeWidth={2}
                      aria-hidden
                    />
                  </button>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 truncate pr-2 text-left"
                    onClick={() => {
                      setExpanded((prev) => ({ ...prev, [expandedKey]: true }));
                      openTeamSpace?.(proj.id, "overview");
                    }}
                  >
                    {proj.avatarUrl ? (
                      <ProjectAvatar
                        avatarUrl={proj.avatarUrl}
                        name={proj.name}
                        seed={proj.id}
                        size="xs"
                      />
                    ) : (
                      <FolderKanban
                        className="h-[14px] w-[14px] shrink-0 text-text-subtle group-hover/teamProject:text-text-strong"
                        strokeWidth={1.65}
                        aria-hidden
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate">{proj.name}</span>
                  </button>
                  <HoverTip label={t("spaces.openProjectSpace")}>
                    <button
                      type="button"
                      className="hidden h-6 w-6 items-center justify-center rounded-md text-text-muted hover:bg-surface-card hover:text-text-strong group-hover/teamProject:inline-flex"
                      aria-label={t("spaces.openProjectSpace")}
                      onClick={(event) => {
                        event.stopPropagation();
                        openTeamSpace?.(proj.id, "overview");
                      }}
                    >
                      <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.65} />
                    </button>
                  </HoverTip>
                </div>
                {open ? (
                  <div className="ml-[23px] mt-0.5 space-y-px border-l border-border pl-2">
                    <button
                      type="button"
                      className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[12.5px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong"
                      onClick={() =>
                        openTeamAssistantPane({
                          id: proj.id,
                          name: proj.name,
                          avatar_url: proj.avatarUrl,
                          assistant: { name: proj.assistantName, session_id: proj.assistantSessionId },
                        })
                      }
                    >
                      <Bot
                        className="h-[13px] w-[13px] shrink-0 text-text-faint"
                        strokeWidth={1.65}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {proj.assistantName || t("spaces.teamAssistant", { defaultValue: "团队助理" })}
                      </span>
                      <span className="shrink-0 rounded-full bg-indigo-500/15 px-1.5 py-px text-[10px] font-medium leading-tight text-indigo-600 dark:text-indigo-300">
                        Super Agent
                      </span>
                    </button>
                    {projGroups.length > 0 ? (
                      projGroups.map((group) => {
                        const groupSessionsKey = `groupSessions:${group.id}`;
                        const groupSessionsOpen = expanded[groupSessionsKey] === true;
                        const groupSessionRows = sessionsByGroup?.[group.id] ?? [];
                        const previewRows = groupSessionRows.slice(
                          0,
                          SIDEBAR_GROUP_SESSION_PREVIEW_LIMIT,
                        );
                        const remainingCount = groupSessionRows.length - previewRows.length;
                        return (
                          <div key={group.id}>
                            <div className="flex h-7 w-full items-center gap-1 rounded-md text-[12.5px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong">
                              {groupSessionRows.length > 0 ? (
                                <button
                                  type="button"
                                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-faint transition-colors hover:bg-surface-card hover:text-text-strong"
                                  aria-label={
                                    groupSessionsOpen
                                      ? tWorkspace("spaces.collapseGroupSessions")
                                      : tWorkspace("spaces.expandGroupSessions")
                                  }
                                  aria-expanded={groupSessionsOpen}
                                  onClick={() => toggleSpace(groupSessionsKey)}
                                >
                                  <ChevronRight
                                    className={`h-2.5 w-2.5 shrink-0 transition-transform ${
                                      groupSessionsOpen ? "rotate-90" : ""
                                    }`}
                                    strokeWidth={2}
                                    aria-hidden
                                  />
                                </button>
                              ) : (
                                <span className="w-6 shrink-0" aria-hidden />
                              )}
                              <button
                                type="button"
                                className="flex min-w-0 flex-1 items-center gap-1.5 truncate pr-2 text-left"
                                onClick={() => openGroupPane(group)}
                              >
                                <MessageSquare
                                  className="h-[13px] w-[13px] shrink-0 text-text-faint"
                                  strokeWidth={1.65}
                                  aria-hidden
                                />
                                <span className="min-w-0 flex-1 truncate">{group.name}</span>
                                <span className="shrink-0 text-[10px] text-text-faint">
                                  {isMainProjectGroup(group, proj)
                                    ? t("spaces.mainGroup")
                                    : t("spaces.subGroup")}
                                </span>
                              </button>
                            </div>
                            {groupSessionsOpen && previewRows.length > 0 ? (
                              <div className="ml-[23px] mt-0.5 space-y-px border-l border-border pl-2">
                                {previewRows.map((row) => {
                                  const title = sidebarSessionLabel(row);
                                  const relative = formatSidebarRelativeTime(
                                    getSidebarSessionActivityTs(row),
                                  );
                                  return (
                                    <button
                                      key={row.session_id}
                                      type="button"
                                      className="agx-session-history-row flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[12.5px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong"
                                      onClick={() => onOpenSession(row)}
                                    >
                                      <span className="min-w-0 flex-1 truncate">{title}</span>
                                      <SessionChannelMarks
                                        sessionId={row.session_id}
                                        wechatBoundId={wechatBoundId}
                                        feishuBoundId={feishuBoundId}
                                      />
                                      {relative ? (
                                        <span className="shrink-0 text-[11px] tabular-nums text-text-faint">
                                          {relative}
                                        </span>
                                      ) : null}
                                    </button>
                                  );
                                })}
                                {remainingCount > 0 ? (
                                  <div className="px-2 py-1 text-[11px] text-text-faint">
                                    {tWorkspace("spaces.moreGroupSessions", {
                                      count: remainingCount,
                                    })}
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        );
                      })
                    ) : (
                      <button
                        type="button"
                        className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[12.5px] text-text-faint transition-colors hover:bg-surface-hover hover:text-text-strong"
                        onClick={() => openTeamSpace?.(proj.id, "overview")}
                      >
                        <span className="min-w-0 flex-1 truncate">{t("spaces.noProjectGroups")}</span>
                      </button>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
          {personalProjectsLoadFailed &&
          personalProjects.length === 0 &&
          personalProjectsProp === undefined ? (
            <button
              type="button"
              className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[12.5px] text-text-faint transition-colors hover:bg-surface-hover hover:text-text-strong"
              onClick={() => void reload()}
            >
              <span className="min-w-0 flex-1 truncate">
                {tWorkspace("spaces.projectsLoadFailedRetry")}
              </span>
            </button>
          ) : null}
          {projects.map((project) => (
            <button
              key={project.id}
              type="button"
              className="group/project flex h-[30px] w-full items-center gap-1.5 rounded-md pl-[18px] pr-2 text-left text-[13px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong"
              onClick={() => openProject(project.id)}
            >
              <span className="w-2.5 shrink-0" aria-hidden />
              <Layers
                className="h-[14px] w-[14px] shrink-0 text-text-subtle group-hover/project:text-text-strong"
                strokeWidth={1.65}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
            </button>
          ))}
        </div>
      )}

      {menu && menuSpace
        ? createPortal(
            <div
              data-space-menu
              className="fixed z-[230] w-[160px] rounded-md border border-border bg-surface-base py-1 shadow-2xl"
              style={{ left: menu.x, top: menu.y }}
            >
              {(
                [
                  { id: "reveal" as const, label: t("spaces.reveal") },
                  { id: "remove" as const, label: t("spaces.remove") },
                ]
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="w-full whitespace-nowrap px-3 py-1.5 text-left text-[13px] text-text-muted hover:bg-surface-hover"
                  onClick={() => runMenu(item.id, menuSpace)}
                >
                  {item.label}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
