import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  ChevronRight,
  Folder,
  GitFork,
  Layers,
  ListTodo,
  MessageSquareText,
  Package,
  Shrink,
} from "lucide-react";
import { useAppStore } from "../../store";
import { listTeams } from "../teams/api";
import { ProjectAvatar } from "../teams/ProjectAvatar";
import { TEAM_SPACE_ENTRY_ENABLED } from "../teams/team-space-flags";
import { FLOW_CANVAS_ENTRY_ENABLED } from "../teams/flows/flow-flags";
import { HoverTip } from "../ds/HoverTip";

const SPACES_EXPANDED_KEY = "agx-sidebar-spaces-expanded-v1";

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

type Props = {
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  projects?: SidebarProjectRow[];
  personalProjects?: SidebarPersonalProject[];
  enterpriseLoggedIn?: boolean;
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

export function SidebarSpaces({
  collapsed = false,
  onToggleCollapsed,
  projects: projectsProp,
  personalProjects: personalProjectsProp,
  enterpriseLoggedIn: loggedInProp,
}: Props) {
  const { t, i18n } = useTranslation("sidebar");
  const { t: tWorkspace } = useTranslation("workspace");
  const openProject = useAppStore((s) => s.openProject);
  const openTeamSpace = useAppStore((s) => s.openTeamSpace);
  const apiToken = useAppStore((s) => s.apiToken) ?? "";
  const [loadedProjects, setLoadedProjects] = useState<SidebarProjectRow[]>([]);
  const [loadedPersonalProjects, setLoadedPersonalProjects] = useState<SidebarPersonalProject[]>([]);
  const [loadedLoggedIn, setLoadedLoggedIn] = useState(false);
  const [personalProjectsLoadFailed, setPersonalProjectsLoadFailed] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => loadExpanded());

  const loggedIn = loggedInProp ?? loadedLoggedIn;
  const projects = loggedIn ? (projectsProp ?? loadedProjects) : [];
  const personalProjects = personalProjectsProp ?? loadedPersonalProjects;
  const count = personalProjects.length + projects.length;
  const english = i18n.language.startsWith("en");

  const reload = useCallback(async () => {
    if (
      projectsProp !== undefined &&
      loggedInProp !== undefined &&
      personalProjectsProp !== undefined
    )
      return;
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
      // break the enterprise projects rendered above.
      // Keep any previously loaded projects; only surface the failure state.
      if (personalProjectsProp === undefined) {
        setLoadedPersonalProjects((prev) => (prev.length > 0 ? prev : []));
        setPersonalProjectsLoadFailed(true);
      }
    }
  }, [apiToken, loggedInProp, personalProjectsProp, projectsProp]);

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

  const toggleSpace = (spaceId: string) => {
    setExpanded((prev) => ({ ...prev, [spaceId]: !prev[spaceId] }));
  };

  const collapseAll = () => {
    const next: Record<string, boolean> = {};
    for (const proj of personalProjects) next[`team:${proj.id}`] = false;
    setExpanded(next);
  };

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
        </div>
      </div>

      {collapsed ? null : (
        <div className="mt-1 space-y-0.5 pb-1">
          {personalProjects.map((proj) => {
            const expandedKey = `team:${proj.id}`;
            const open = expanded[expandedKey] === true;
            const shortcutIconClass = "h-[13.5px] w-[13.5px] shrink-0 text-text-faint transition-colors group-hover/shortcut:text-text-subtle";
            const shortcuts = [
              {
                key: "assistant",
                label: proj.assistantName?.trim() || t("spaces.assistant"),
                icon: <MessageSquareText className={shortcutIconClass} strokeWidth={1.6} aria-hidden />,
                onClick: () =>
                  openTeamSpace?.(proj.id, "dialogue", { autoOpenAssistant: true }),
              },
              {
                key: "tasks",
                label: t("spaces.tasks"),
                icon: <ListTodo className={shortcutIconClass} strokeWidth={1.6} aria-hidden />,
                onClick: () => openTeamSpace?.(proj.id, "tasks"),
              },
              ...(FLOW_CANVAS_ENTRY_ENABLED
                ? [
                    {
                      key: "flows",
                      label: t("spaces.flows"),
                      icon: <GitFork className={shortcutIconClass} strokeWidth={1.6} aria-hidden />,
                      onClick: () => openTeamSpace?.(proj.id, "flows"),
                    },
                  ]
                : []),
              {
                key: "artifacts",
                label: t("spaces.artifacts"),
                icon: <Package className={shortcutIconClass} strokeWidth={1.6} aria-hidden />,
                onClick: () => openTeamSpace?.(proj.id, "artifacts"),
              },
            ];
            return (
              <div key={expandedKey}>
                <div className="group/teamProject flex h-[30px] w-full items-center gap-1 rounded-md pl-0.5 pr-1.5 text-[13px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong">
                  <button
                    type="button"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-faint transition-colors hover:bg-surface-cardStrong hover:text-text-strong"
                    aria-label={
                      open
                        ? t("spaces.collapseProject")
                        : t("spaces.expandProject")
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
                      <Folder
                        className="h-[14px] w-[14px] shrink-0 text-text-subtle group-hover/teamProject:text-text-strong"
                        strokeWidth={1.6}
                        aria-hidden
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate">{proj.name}</span>
                  </button>
                  <HoverTip label={t("spaces.openProjectSpace")}>
                    <button
                      type="button"
                      className="hidden h-6 w-6 items-center justify-center rounded-md text-text-muted hover:bg-surface-cardStrong hover:text-text-strong group-hover/teamProject:inline-flex"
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
                  <div className="ml-[23px] mt-0.5 space-y-px border-l border-border/75 pl-2">
                    {shortcuts.map((shortcut) => (
                      <button
                        key={shortcut.key}
                        type="button"
                        className="group/shortcut flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[12.5px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-strong"
                        onClick={shortcut.onClick}
                      >
                        {shortcut.icon}
                        <span className="min-w-0 flex-1 truncate">{shortcut.label}</span>
                      </button>
                    ))}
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
    </div>
  );
}
