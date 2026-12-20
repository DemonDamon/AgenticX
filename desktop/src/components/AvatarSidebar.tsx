import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import { useAppStore } from "../store";
import { APP_DISPLAY_NAME, APP_VERSION, META_AGENT_DISPLAY_NAME } from "../constants/branding";
import {
  BUNDLED_META_AVATAR_IM_ZOOM_CLASS,
  DEFAULT_META_AVATAR_URL,
} from "../constants/meta-avatar";
import { usePaneNavigation } from "../hooks/usePaneNavigation";
import { isNewTaskNavActive } from "../utils/workspace-session-visibility";
import { AvatarSettingsPanel } from "./AvatarSettingsPanel";
import { HoverTip } from "./ds/HoverTip";
import { SidebarAccountBar } from "./SidebarAccountBar";
import {
  SidebarMoreIcon,
  SidebarNavIcon,
  SidebarPinIcon,
  type SidebarNavIconId,
} from "./sidebar/SidebarNavIcons";
import { SidebarSessionHistory } from "./sidebar/SidebarSessionHistory";
import { TopbarLeftControls } from "./TopbarLeftControls";
import { SidebarCreateButton } from "./quick-compose/SidebarCreateButton";
import { TEAM_SPACE_ENTRY_ENABLED } from "./teams/team-space-flags";
import { useTeamSpaceAvailability } from "./teams/use-team-space-availability";

type Props = {
  onToggleSidebar: () => void;
};

type MachiContextMenuState = { x: number; y: number } | null;

const SIDEBAR_CONTEXT_MENU_CLASS =
  "fixed z-[200] w-[120px] rounded-md border border-border bg-surface-base py-1 shadow-2xl";
const SIDEBAR_CONTEXT_MENU_ITEM_CLASS =
  "w-full whitespace-nowrap px-3 py-1.5 text-left text-[13px] transition";

const PINNED_NAV_STORAGE_KEY = "agx-sidebar-pinned-nav-v1";
const MORE_EXPANDED_STORAGE_KEY = "agx-sidebar-more-expanded-v1";

type SidebarView = "avatars" | "collab" | "teams" | "automation" | "wiki" | "market";
type SecondaryViewId = "teams" | "wiki";

const SECONDARY_VIEW_IDS: readonly SecondaryViewId[] = ["teams", "wiki"];

type NavTier = "primary" | "secondary";

type ViewNavEntry = {
  kind: "view";
  id: SidebarView;
  iconId: SidebarNavIconId;
  tier: NavTier;
  label: string;
  disabledReason?: string;
};

const VIEW_NAV_DEFS: ReadonlyArray<{ id: SidebarView; iconId: SidebarNavIconId; tier: NavTier }> = [
  { id: "avatars", iconId: "avatars", tier: "primary" },
  { id: "collab", iconId: "collab", tier: "primary" },
  { id: "automation", iconId: "automation", tier: "primary" },
  { id: "market", iconId: "market", tier: "primary" },
  { id: "teams", iconId: "teams", tier: "secondary" },
  { id: "wiki", iconId: "wiki", tier: "secondary" },
];

const NAV_LABEL_KEY: Record<SidebarView | "new-task", string> = {
  "new-task": "nav.newTask",
  avatars: "nav.avatars",
  collab: "nav.collab",
  teams: "nav.teams",
  automation: "nav.automation",
  wiki: "nav.wiki",
  market: "nav.market",
};

function isSecondaryViewId(value: unknown): value is SecondaryViewId {
  return typeof value === "string" && (SECONDARY_VIEW_IDS as readonly string[]).includes(value);
}

function loadPinnedSecondaryIds(): SecondaryViewId[] {
  try {
    if (typeof localStorage === "undefined" || typeof localStorage.getItem !== "function") {
      return [];
    }
    const raw = localStorage.getItem(PINNED_NAV_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isSecondaryViewId);
  } catch {
    return [];
  }
}

function loadMoreExpanded(): boolean {
  try {
    if (typeof localStorage === "undefined" || typeof localStorage.getItem !== "function") {
      return false;
    }
    return localStorage.getItem(MORE_EXPANDED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function AvatarSidebar({ onToggleSidebar }: Props) {
  const { t, i18n } = useTranslation("sidebar");
  const { t: tCommon } = useTranslation("common");
  const teamSpaceAvailability = useTeamSpaceAvailability(TEAM_SPACE_ENTRY_ENABLED);
  const [pinnedSecondaryIds, setPinnedSecondaryIds] = useState<SecondaryViewId[]>(() =>
    loadPinnedSecondaryIds(),
  );
  const [moreExpanded, setMoreExpanded] = useState<boolean>(() => loadMoreExpanded());

  const viewEntries = useMemo<ViewNavEntry[]>(
    () =>
      VIEW_NAV_DEFS.filter((entry) => entry.id !== "teams" || TEAM_SPACE_ENTRY_ENABLED).map(
        (entry): ViewNavEntry => {
          const label = t(NAV_LABEL_KEY[entry.id]);
          const disabledReason =
            entry.id === "teams" && teamSpaceAvailability === "unavailable"
              ? t("nav.teamsUnavailable")
              : undefined;
          return {
            kind: "view",
            id: entry.id,
            iconId: entry.iconId,
            tier: entry.tier,
            label,
            disabledReason,
          };
        },
      ),
    [t, teamSpaceAvailability],
  );

  const primaryEntries = useMemo<ViewNavEntry[]>(() => {
    const core = viewEntries.filter((entry) => entry.tier === "primary");
    const pinned = viewEntries.filter(
      (entry) =>
        entry.tier === "secondary" &&
        isSecondaryViewId(entry.id) &&
        pinnedSecondaryIds.includes(entry.id),
    );
    return [...core, ...pinned];
  }, [viewEntries, pinnedSecondaryIds]);

  const hiddenSecondaryEntries = useMemo<ViewNavEntry[]>(
    () =>
      viewEntries.filter(
        (entry) =>
          entry.tier === "secondary" &&
          (!isSecondaryViewId(entry.id) || !pinnedSecondaryIds.includes(entry.id)),
      ),
    [viewEntries, pinnedSecondaryIds],
  );

  const setAvatars = useAppStore((s) => s.setAvatars);
  const setGroups = useAppStore((s) => s.setGroups);
  const mainView = useAppStore((s) => s.mainView);
  const setMainView = useAppStore((s) => s.setMainView);
  const openProject = useAppStore((s) => s.openProject);
  const activePaneId = useAppStore((s) => s.activePaneId);
  const panes = useAppStore((s) => s.panes);

  const { openMetaOrAvatarPane, newMetaTask } = usePaneNavigation();

  const [machiContextMenu, setMachiContextMenu] = useState<MachiContextMenuState>(null);
  const [machiSettingsOpen, setMachiSettingsOpen] = useState(false);
  const machiMenuRef = useRef<HTMLDivElement>(null);

  const activePane = panes.find((p) => p.id === activePaneId);
  const newTaskNavActive = isNewTaskNavActive(mainView, activePane);

  const activeHiddenEntry = useMemo(
    () => hiddenSecondaryEntries.find((entry) => entry.id === mainView) ?? null,
    [hiddenSecondaryEntries, mainView],
  );

  useEffect(() => {
    if (activeHiddenEntry) {
      setMoreExpanded(true);
    }
  }, [activeHiddenEntry]);

  useEffect(() => {
    try {
      localStorage.setItem(PINNED_NAV_STORAGE_KEY, JSON.stringify(pinnedSecondaryIds));
    } catch {
      /* ignore */
    }
  }, [pinnedSecondaryIds]);

  useEffect(() => {
    try {
      localStorage.setItem(MORE_EXPANDED_STORAGE_KEY, moreExpanded ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [moreExpanded]);

  const togglePinSecondary = useCallback((id: SecondaryViewId) => {
    setPinnedSecondaryIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }, []);

  const metaPaneActive =
    mainView === "chat" &&
    panes.some((p) => p.id === activePaneId && p.avatarId === null);

  const refreshAvatars = useCallback(async (): Promise<boolean> => {
    try {
      const result = await window.agenticxDesktop.listAvatars();
      if (result.ok && Array.isArray(result.avatars)) {
        setAvatars(
          result.avatars.map((a) => ({
            id: a.id,
            name: a.name,
            role: a.role ?? "",
            avatarUrl: a.avatar_url ?? "",
            pinned: Boolean(a.pinned),
            createdBy: a.created_by ?? "manual",
            systemPrompt: a.system_prompt ?? "",
            toolsEnabled: a.tools_enabled ?? {},
            skillsEnabled:
              a.skills_enabled && typeof a.skills_enabled === "object"
                ? { ...a.skills_enabled }
                : undefined,
            residentSkills: Array.isArray(a.resident_skills) ? [...a.resident_skills] : [],
            brainsEnabled:
              a.brains_enabled === "*"
                ? "*"
                : Array.isArray(a.brains_enabled)
                  ? a.brains_enabled.map(String)
                  : undefined,
            defaultProvider: a.default_provider ?? "",
            defaultModel: a.default_model ?? "",
            color: typeof a.color === "string" ? a.color : "",
            workspaceDir: a.workspace_dir ?? "",
            description: a.description ?? "",
            tags: Array.isArray(a.tags) ? a.tags.map(String) : [],
            portraitStyle: typeof a.portrait_style === "string" ? a.portrait_style : "",
          }))
        );
        return true;
      }
      return false;
    } catch (err) {
      console.error("[AvatarSidebar] refreshAvatars error:", err);
      return false;
    }
  }, [setAvatars]);

  const refreshGroups = useCallback(async (): Promise<boolean> => {
    try {
      const result = await window.agenticxDesktop.listGroups();
      if (result.ok && Array.isArray(result.groups)) {
        setGroups(
          result.groups.map((g) => ({
            id: g.id,
            name: g.name,
            avatarIds: g.avatar_ids ?? [],
            routing: g.routing ?? "intelligent",
          }))
        );
        return true;
      }
      return false;
    } catch (err) {
      console.error("[AvatarSidebar] refreshGroups error:", err);
      return false;
    }
  }, [setGroups]);

  // Keep the store's avatar / group lists fresh so the gallery & projects
  // views always render current data. App.tsx already provides a startup
  // fallback; this refresh (with a short retry loop during cold start) is the
  // primary post-splash path.
  useEffect(() => {
    let cancelled = false;
    const preloaded = useAppStore.getState().corePreloadAttempted;
    const delays = [2000, 4000, 8000, 16000, 30000];
    const runWithRetries = async (
      label: "avatars" | "groups",
      fn: () => Promise<boolean>
    ) => {
      for (let i = 0; i <= delays.length; i++) {
        if (cancelled) return;
        const ok = await fn();
        if (ok || cancelled) return;
        const delay = delays[i] ?? delays[delays.length - 1];
        await new Promise((r) => setTimeout(r, delay));
        if (cancelled) return;
        console.warn(`[AvatarSidebar] ${label} refresh failed, retrying...`);
      }
    };

    if (preloaded) {
      void refreshAvatars();
      void refreshGroups();
    } else {
      void runWithRetries("avatars", refreshAvatars);
      void runWithRetries("groups", refreshGroups);
    }
    return () => {
      cancelled = true;
    };
  }, [refreshAvatars, refreshGroups]);

  // When an avatar is created / changed elsewhere, refresh the list and
  // optionally open its pane (detail.openPane !== false).
  useEffect(() => {
    const onAvatarsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ avatarId?: string; name?: string; openPane?: boolean }>)
        .detail;
      const avatarId = String(detail?.avatarId ?? "").trim();
      const avatarName = String(detail?.name ?? "").trim();
      const shouldOpen = detail?.openPane !== false;
      void (async () => {
        await refreshAvatars();
        if (shouldOpen && avatarId) {
          openMetaOrAvatarPane(avatarId, avatarName || avatarId);
        }
      })();
    };
    window.addEventListener("agenticx:avatars:changed", onAvatarsChanged);
    return () => window.removeEventListener("agenticx:avatars:changed", onAvatarsChanged);
  }, [refreshAvatars, openMetaOrAvatarPane]);

  // When groups change elsewhere, refresh the store list.
  useEffect(() => {
    const onGroupsChanged = () => {
      void refreshGroups();
    };
    window.addEventListener("agenticx:groups:changed", onGroupsChanged);
    return () => window.removeEventListener("agenticx:groups:changed", onGroupsChanged);
  }, [refreshGroups]);

  useEffect(() => {
    if (!machiContextMenu) return;
    const dismiss = (e: MouseEvent) => {
      if (machiMenuRef.current && !machiMenuRef.current.contains(e.target as Node)) {
        setMachiContextMenu(null);
      }
    };
    const dismissByEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMachiContextMenu(null);
    };
    window.addEventListener("mousedown", dismiss);
    window.addEventListener("keydown", dismissByEsc);
    return () => {
      window.removeEventListener("mousedown", dismiss);
      window.removeEventListener("keydown", dismissByEsc);
    };
  }, [machiContextMenu]);

  const renderViewNavRow = (entry: ViewNavEntry, opts?: { compact?: boolean }) => {
    const active = mainView === entry.id;
    const disabledReason = entry.disabledReason;
    const secondaryId = entry.tier === "secondary" && isSecondaryViewId(entry.id) ? entry.id : null;
    const isPinned = secondaryId !== null && pinnedSecondaryIds.includes(secondaryId);
    const compact = Boolean(opts?.compact);

    return (
      <div
        key={entry.id}
        className={`agx-nav-row group/nav relative flex items-center rounded-[7px] ${
          disabledReason
            ? "cursor-default"
            : active
              ? "agx-nav-row--active"
              : "agx-nav-row--idle"
        }`}
      >
        {active && !disabledReason ? (
          <span
            aria-hidden
            className="pointer-events-none absolute left-0 top-1/2 h-[14px] w-[2px] -translate-y-1/2 rounded-full bg-[rgb(var(--theme-color-rgb,59,130,246))]"
          />
        ) : null}
        <button
          type="button"
          data-nav-entry={entry.id}
          className={`flex min-w-0 flex-1 items-center gap-[9px] text-left text-[13px] leading-none ${
            compact ? "h-[28px] px-2" : "h-[30px] px-2.5"
          } ${
            disabledReason
              ? "cursor-default text-text-faint"
              : active
                ? "font-medium text-text-strong"
                : "text-text-muted group-hover/nav:text-text-strong"
          }`}
          aria-current={active ? "page" : undefined}
          aria-disabled={disabledReason ? true : undefined}
          title={disabledReason ?? entry.label}
          onClick={() => {
            if (disabledReason) return;
            if (entry.id === "collab") openProject(null);
            else setMainView(entry.id);
          }}
        >
          <span
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center transition-colors ${
              disabledReason
                ? "text-text-faint"
                : active
                  ? "text-[rgb(var(--theme-color-rgb,59,130,246))]"
                  : "text-text-subtle group-hover/nav:text-text-strong"
            }`}
          >
            <SidebarNavIcon id={entry.iconId} active={active} />
          </span>
          <span className="min-w-0 flex-1 truncate">{entry.label}</span>
        </button>
        {secondaryId ? (
          <HoverTip
            label={isPinned ? t("nav.unpinFromSidebar") : t("nav.pinToSidebar")}
            tooltipAlign="end"
          >
            <button
              type="button"
              data-nav-pin={secondaryId}
              className={`agx-nav-pin-btn mr-1 inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[5px] hover:bg-surface-card ${
                isPinned
                  ? "text-[rgb(var(--theme-color-rgb,59,130,246))]"
                  : "text-text-faint hover:text-text-strong"
              }`}
              aria-label={isPinned ? t("nav.unpinFromSidebar") : t("nav.pinToSidebar")}
              aria-pressed={isPinned}
              onClick={(event) => {
                event.stopPropagation();
                togglePinSecondary(secondaryId);
              }}
            >
              <SidebarPinIcon pinned={isPinned} />
            </button>
          </HoverTip>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <aside className="agx-workbench-sidebar flex h-full w-full flex-col bg-transparent">
        {/* macOS traffic-light row: toggle + search aligned to the right edge. */}
        <div className="drag-region agx-sidebar-topbar">
          <div className="no-drag min-w-0 flex-1 self-stretch" data-window-zoom="" aria-hidden />
          <div className="no-drag flex items-center gap-[var(--agx-topbar-icon-gap,8px)]">
            <SidebarCreateButton />
            <TopbarLeftControls
              onToggleSidebar={onToggleSidebar}
              toggleTitle={t("collapseSidebar")}
              className="agx-topbar-left-controls"
            />
          </div>
        </div>

        <button
          className={`group flex w-full items-center px-3.5 py-2 text-left transition-colors ${
            metaPaneActive ? "" : "hover:bg-surface-hover"
          }`}
          aria-current={metaPaneActive ? "page" : undefined}
          aria-label={`${APP_DISPLAY_NAME} ${APP_VERSION}`}
          onClick={() => openMetaOrAvatarPane(null, META_AGENT_DISPLAY_NAME)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMachiContextMenu({ x: e.clientX, y: e.clientY });
          }}
        >
          <span className="mr-2 inline-flex h-[20px] w-[20px] shrink-0 items-center justify-center overflow-hidden">
            <img
              src={DEFAULT_META_AVATAR_URL}
              alt=""
              className={`agx-brand-mark h-full w-full origin-center object-cover ${BUNDLED_META_AVATAR_IM_ZOOM_CLASS}`}
            />
          </span>
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate text-[16.5px] font-semibold leading-none tracking-[-0.025em] text-text-strong">
              {APP_DISPLAY_NAME}
            </span>
            <span className="shrink-0 text-[10.5px] font-normal leading-none tabular-nums text-text-faint">
              {APP_VERSION}
            </span>
          </span>
        </button>

        <nav
          className="agx-workbench-nav px-2.5 pb-2.5 pt-1"
          lang={i18n?.language}
          aria-label={t("nav.aria")}
        >
          <button
            type="button"
            data-nav-entry="new-task"
            className={`agx-nav-new-task group/newtask mb-1 flex h-[30px] w-full items-center gap-[9px] rounded-[7px] px-2.5 text-left text-[13px] font-medium leading-none ${
              newTaskNavActive ? "text-text-strong" : "text-text-primary hover:text-text-strong"
            }`}
            aria-current={newTaskNavActive ? "page" : undefined}
            onClick={() => newMetaTask()}
          >
            <span
              className={`inline-flex h-4 w-4 shrink-0 items-center justify-center transition-colors ${
                newTaskNavActive
                  ? "text-text-strong"
                  : "text-text-muted group-hover/newtask:text-text-strong"
              }`}
            >
              <SidebarNavIcon id="new-task" active={newTaskNavActive} />
            </span>
            <span className="min-w-0 flex-1 truncate">{t(NAV_LABEL_KEY["new-task"])}</span>
          </button>

          {primaryEntries.map((entry) => renderViewNavRow(entry))}

          {hiddenSecondaryEntries.length > 0 ? (
            <div className="flex flex-col">
              <button
                type="button"
                data-nav-more=""
                className={`agx-nav-row group/more flex h-[29px] w-full items-center gap-[9px] rounded-[7px] px-2.5 text-left text-[12.5px] leading-none ${
                  activeHiddenEntry && !moreExpanded
                    ? "agx-nav-row--active font-medium text-text-strong"
                    : "agx-nav-row--idle text-text-faint hover:text-text-strong"
                }`}
                aria-expanded={moreExpanded}
                title={moreExpanded ? t("nav.moreCollapse") : t("nav.moreExpand")}
                onClick={() => setMoreExpanded((prev) => !prev)}
              >
                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                  <SidebarMoreIcon className="h-[14px] w-[14px] shrink-0" />
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {activeHiddenEntry && !moreExpanded
                    ? t("nav.moreWithActive", { label: activeHiddenEntry.label })
                    : t("nav.more")}
                </span>
                <ChevronRight
                  className={`h-3 w-3 shrink-0 opacity-70 transition-transform duration-150 ease-out ${
                    moreExpanded ? "rotate-90" : ""
                  }`}
                  strokeWidth={1.8}
                  aria-hidden
                />
              </button>

              {moreExpanded ? (
                <div
                  data-nav-more-list=""
                  className="ml-[17px] mt-0.5 flex flex-col gap-0.5 border-l border-[var(--border-muted)] py-0.5 pl-2"
                >
                  {hiddenSecondaryEntries.map((entry) => renderViewNavRow(entry, { compact: true }))}
                </div>
              ) : null}
            </div>
          ) : null}
        </nav>

        <SidebarSessionHistory />
        <SidebarAccountBar />
      </aside>

      {machiContextMenu && (
        <div
          ref={machiMenuRef}
          className={SIDEBAR_CONTEXT_MENU_CLASS}
          style={{ left: machiContextMenu.x, top: machiContextMenu.y }}
        >
          <button
            type="button"
            className={`${SIDEBAR_CONTEXT_MENU_ITEM_CLASS} text-text-muted hover:bg-surface-hover`}
            onClick={() => {
              setMachiContextMenu(null);
              setMachiSettingsOpen(true);
            }}
          >
            {tCommon("settings")}
          </button>
        </div>
      )}

      {machiSettingsOpen && (
        <AvatarSettingsPanel
          mode="machi"
          onClose={() => setMachiSettingsOpen(false)}
          onSaved={() => void refreshAvatars()}
        />
      )}
    </>
  );
}
