import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Check,
  FilePlus,
  Folder,
  FolderPlus,
  List,
  ListTree,
  MoreHorizontal,
  PanelRight,
  RefreshCw,
  Terminal,
} from "lucide-react";
import { createPortal } from "react-dom";
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent } from "react";
import type { PaneTerminalTab, Taskspace, TaskspaceMountMode } from "../store";
import { useAppStore } from "../store";
import { i18n } from "../i18n/i18n";

const EMPTY_TERMINAL_TABS: PaneTerminalTab[] = [];
import { createResizeRafScheduler } from "../utils/resize-raf";
import { ContextMenu, type ContextMenuAnchorRect } from "./ContextMenu";
import { TerminalEmbed } from "./TerminalEmbed";
import { getRememberedSessionForAvatar } from "../utils/avatar-last-session";
import { pickPreferredSessionId } from "../utils/group-pane-open";
import { isPaneAwaitingFreshSession } from "../utils/pane-fresh-session";
import { scratchHistoryBlocklist } from "../utils/scratch-chat";
import { shouldKeepWorkspaceVisibleWhenSessionMissing } from "../utils/workspace-session-visibility";
import { mountModeSwitchForEntry } from "../utils/workspace-mount-mode";
import {
  isCurrentWorkspaceRequest,
  workspaceNodeKey,
} from "../utils/workspace-session-cache";
import {
  findTaskspaceForAbsPath,
  relativePathFromRoot,
  absoluteTaskspacePath,
} from "../utils/workspace-file-path";
import { stripLineRangeFromAbsPath } from "../utils/chat-file-mention";
import {
  encodeNearWorkspaceDragEntry,
  NEAR_WORKSPACE_DRAG_MIME,
  type NearWorkspaceDragEntry,
} from "../utils/workspace-drag";
import { WorkspaceFilePreview } from "./workspace/WorkspaceFilePreview";
import {
  mapSystemSearchPreviewToWorkspacePreview,
  mapTaskspaceFileToWorkspacePreview,
  previewCopyText,
  type WorkspacePreviewOpenRequest,
  type WorkspacePreviewQuotePayload,
  type WorkspacePreview,
} from "./workspace/workspace-preview-types";
import { RUNTIME_DEFAULT_TASKSPACES } from "./automation/RuntimeConfigSection";
import {
  NEAR_ARTIFACT_TASKSPACES_SYNCED,
  dispatchWorkspaceOpenPreview,
  type NearArtifactTaskspacesSyncedDetail,
} from "../utils/workspace-sidebar-events";
import { ensureSessionArtifactsFromAvailableSources } from "../utils/ensure-artifact-taskspaces";
import { useAttachWorkspaceSources } from "../hooks/useAttachWorkspaceSources";
import { MountModeDialog } from "./composer/MountModeDialog";
import { artifactGlyph, FileTypeMark } from "./messages/artifact-glyph";

type TaskspaceFile = {
  name: string;
  type: "file" | "dir";
  path: string;
  size: number;
  modified: number;
  is_symlink?: boolean;
  dangling?: boolean;
  mount_mode?: TaskspaceMountMode;
  source_path?: string;
  virtual?: boolean;
};

function logWorkspacePerf(payload: Record<string, unknown>): void {
  console.debug("[workspace-perf]", payload);
  void window.agenticxDesktop?.writeWorkspacePerfLog?.({
    component: "WorkspacePanel",
    ...payload,
  })?.catch(() => undefined);
}

function WorkspaceFileTypeIcon({ name }: { name: string }) {
  return <FileTypeMark kind={artifactGlyph(name).kind} />;
}

function WorkspaceFileRowLabel({
  name,
  extra,
}: {
  name: string;
  extra?: ReactNode;
}) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
      <WorkspaceFileTypeIcon name={name} />
      <span className="min-w-0 truncate">{name}</span>
      {extra}
    </span>
  );
}

function mountModeBadge(mode?: TaskspaceMountMode): { label: string; className: string } | null {
  if (!mode) return null;
  if (mode === "reference") {
    return {
      label: i18n.t("mountMode.reference", { ns: "workspace" }),
      className: "bg-surface-hover text-text-faint",
    };
  }
  if (mode === "copy") {
    return {
      label: i18n.t("mountMode.copy", { ns: "workspace" }),
      className: "bg-surface-card-strong text-text-muted",
    };
  }
  return {
    label: i18n.t("mountMode.direct", { ns: "workspace" }),
    className:
      "bg-rose-500/10 text-rose-300 [html[data-theme=light]_&]:bg-rose-600/12 [html[data-theme=light]_&]:text-rose-700",
  };
}

type Props = {
  paneId: string;
  sessionId: string;
  activeTaskspaceId: string | null;
  onActiveTaskspaceChange: (taskspaceId: string | null) => void;
  onPickFileForReference?: (taskspaceId: string, path: string) => void;
  onPickDirectoryForReference?: (payload: {
    taskspaceId: string;
    relPath: string;
    label: string;
  }) => void;
  autoRefreshKey?: number;
  onClose?: () => void;
  /** When embedded in WorkPanel: hide the panel-level close control (parent owns it). */
  hidePanelClose?: boolean;
  /** Sidebar file-manage mode: replace title with back control (Trae-style). */
  backAction?: { label: string; onClick: () => void };
  tintColor?: string;
  /** WorkPanel 嵌入时：开终端后让父级切到顶栏 terminal tab */
  onFocusTerminalTab?: () => void;
  onQuotePreviewSnippet?: (payload: WorkspacePreviewQuotePayload) => void;
  onOpenScratchSnippet?: (payload: WorkspacePreviewQuotePayload) => void;
  /** Absolute path (+ optional line range) requested from chat (@file chip / path click). */
  previewOpenRequest?: WorkspacePreviewOpenRequest | null;
  onPreviewOpenRequestHandled?: () => void;
  /** Materialize a lazy fresh session before adding workspace dirs (same params as first send). */
  onEnsureSessionForWorkspace?: () => Promise<string | null>;
};

type CtxMenuState =
  | { kind: "taskspace"; anchorRect: ContextMenuAnchorRect; taskspace: Taskspace }
  | { kind: "entry"; anchorRect: ContextMenuAnchorRect; taskspace: Taskspace; entry: TaskspaceFile };

function contextMenuAnchorFromEvent(event: ReactMouseEvent): ContextMenuAnchorRect {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
  };
}
type SessionListItem = {
  session_id: string;
  avatar_id: string | null;
  updated_at: number;
  created_at?: number;
  archived?: boolean;
};

type OpenTerminalEventDetail = {
  cwd?: string;
  command?: string;
};

function scratchBlocklistNow() {
  const state = useAppStore.getState();
  return scratchHistoryBlocklist(state.panes, state.hiddenScratchSessionIds);
}

function taskspaceReferenceLabel(taskspace: Taskspace): string {
  if (taskspace.id !== "default") {
    return taskspace.label || taskspace.path.split(/[\\/]/).filter(Boolean).pop() || i18n.t("workspace", { ns: "workspace" });
  }
  return taskspace.path.split(/[\\/]/).filter(Boolean).pop() || taskspace.label || i18n.t("defaultWorkspace", { ns: "workspace" });
}

function startWorkspaceEntryDrag(e: ReactDragEvent, entry: NearWorkspaceDragEntry) {
  e.dataTransfer.effectAllowed = "copy";
  e.dataTransfer.setData(NEAR_WORKSPACE_DRAG_MIME, encodeNearWorkspaceDragEntry(entry));
}

function terminalCwdForEntry(taskspace: Taskspace, entry: TaskspaceFile): string {
  const root = (taskspace.path || "").trim();
  if (!root) return "";
  if (entry.type === "dir") {
    return absoluteTaskspacePath(root, entry.path);
  }
  const rel = entry.path.replace(/\\/g, "/");
  const idx = rel.lastIndexOf("/");
  const parent = idx === -1 ? "." : rel.slice(0, idx);
  return absoluteTaskspacePath(root, parent);
}

export function WorkspacePanel({
  paneId,
  sessionId,
  activeTaskspaceId,
  onActiveTaskspaceChange,
  onPickFileForReference,
  onPickDirectoryForReference,
  autoRefreshKey,
  onClose,
  hidePanelClose = false,
  backAction,
  tintColor,
  onFocusTerminalTab,
  onQuotePreviewSnippet,
  onOpenScratchSnippet,
  previewOpenRequest,
  onPreviewOpenRequestHandled,
  onEnsureSessionForWorkspace,
}: Props) {
  const { t } = useTranslation("workspace");
  const addPaneTerminalTab = useAppStore((s) => s.addPaneTerminalTab);
  const removePaneTerminalTab = useAppStore((s) => s.removePaneTerminalTab);
  const setActivePaneTerminalTab = useAppStore((s) => s.setActivePaneTerminalTab);
  const terminalTabs = useAppStore(
    (s) => s.panes.find((p) => p.id === paneId)?.terminalTabs ?? EMPTY_TERMINAL_TABS,
  );
  const activeTerminalTabId = useAppStore((s) => s.panes.find((p) => p.id === paneId)?.activeTerminalTabId ?? null);
  const paneAvatarId = useAppStore((s) => s.panes.find((p) => p.id === paneId)?.avatarId ?? null);
  const paneAvatarName = useAppStore((s) => s.panes.find((p) => p.id === paneId)?.avatarName ?? "");
  const setPaneSessionId = useAppStore((s) => s.setPaneSessionId);

  const corePreloadAttempted = useAppStore((s) => s.corePreloadAttempted);
  const preloadedTaskspacesBySessionId = useAppStore((s) => s.preloadedTaskspacesBySessionId);

  const [taskspaces, setTaskspaces] = useState<Taskspace[]>([]);
  const [workspaceLoadedOnce, setWorkspaceLoadedOnce] = useState(false);
  // Bumped when the backend signals studio-ready so the no-session recovery
  // effects re-run: on a slow cold start the first listSessions fires before
  // the backend answers, and without this the workspace would stay in its
  // empty state until an unrelated re-render.
  const [recoverTick, setRecoverTick] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [entriesByDir, setEntriesByDir] = useState<Record<string, TaskspaceFile[]>>({});
  const [truncatedDirs, setTruncatedDirs] = useState<Record<string, { truncated: boolean; totalSeen: number }>>({});
  const [selectedFilePath, setSelectedFilePath] = useState("");
  const [filePreview, setFilePreview] = useState<WorkspacePreview | null>(null);
  const [previewAnchor, setPreviewAnchor] = useState<{ top: number; bottom: number; left: number } | null>(null);
  const [previewFocusLineRange, setPreviewFocusLineRange] = useState<{ start: number; end: number } | null>(null);
  const [previewCopied, setPreviewCopied] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [editingTaskspaceId, setEditingTaskspaceId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState("");
  const attachWorkspace = useAttachWorkspaceSources({
    paneId,
    sessionId,
    paneAvatarId,
    paneAvatarName,
    onEnsureSessionForWorkspace,
    onError: setErrorText,
    onAttached: async (sid) => {
      setShowAddForm(false);
      setNewPath("");
      setNewLabel("");
      window.dispatchEvent(
        new CustomEvent(NEAR_ARTIFACT_TASKSPACES_SYNCED, {
          detail: { sessionId: sid, added: 1 },
        }),
      );
    },
  });
  const {
    pendingMountSources,
    setPendingMountSources,
    pendingMountMode,
    setPendingMountMode,
    adding,
    confirmMountModeAndAttach,
    linkSourcesIntoDefault,
  } = attachWorkspace;
  const [maxTaskspaces, setMaxTaskspaces] = useState(RUNTIME_DEFAULT_TASKSPACES);
  const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null);
  const [hostPlatform, setHostPlatform] = useState<string | null>(null);
  const [fileSearchQuery, setFileSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<"tree" | "list">("tree");
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [viewMenuPos, setViewMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [moreMenuPos, setMoreMenuPos] = useState<{ left: number; top: number } | null>(null);
  const viewBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const fallbackBrowseSessionIdRef = useRef<string>("");
  const panelRef = useRef<HTMLDivElement | null>(null);
  const awaitingFreshSession = isPaneAwaitingFreshSession(paneId);
  const isSidebarEmbed = !!backAction;
  /** Left-sidebar embed keeps gray chrome; WorkPanel embed uses panel (work) surface. */
  const useWorkPanelSurface = hidePanelClose && !isSidebarEmbed;
  const useSidebarSurface = isSidebarEmbed;
  /** Skip avatar tint when embedded in opaque chrome (sidebar or WorkPanel). */
  const skipTintOverlay = useSidebarSurface || useWorkPanelSurface;
  const getBrowseSessionId = () => {
    const direct = String(sessionId ?? "").trim();
    if (direct) return direct;
    if (awaitingFreshSession) {
      return String(fallbackBrowseSessionIdRef.current ?? "").trim();
    }
    return "";
  };

  const [panelHeight, setPanelHeight] = useState(0);
  const [terminalAreaHeight, setTerminalAreaHeight] = useState(0);
  const terminalUserResized = useRef(false);

  const activeTaskspace = useMemo(
    () => taskspaces.find((item) => item.id === activeTaskspaceId) ?? taskspaces[0] ?? null,
    [taskspaces, activeTaskspaceId]
  );
  /** Flat workspace UI: only the session `default` root (no「任务产物」/extra roots). */
  const defaultTaskspace = useMemo(
    () => taskspaces.find((t) => t.id === "default") ?? null,
    [taskspaces],
  );
  const visibleTaskspaces = useMemo(
    () => (defaultTaskspace ? [defaultTaskspace] : []),
    [defaultTaskspace],
  );
  /** Sidebar: true while eagerly linking session artifacts on first open. */
  const [sidebarBootstrapping, setSidebarBootstrapping] = useState(false);

  const defaultRootKey = workspaceNodeKey(getBrowseSessionId(), "default", ".");
  const defaultRootEntries = entriesByDir[defaultRootKey];
  const defaultContentReady = defaultRootEntries !== undefined;

  /**
   * Empty after default dir listing finishes with no children.
   * While bootstrapping / loading, show skeleton instead of empty flash.
   */
  const showConversationEmpty =
    workspaceLoadedOnce &&
    !loading &&
    !sidebarBootstrapping &&
    !!defaultTaskspace &&
    defaultContentReady &&
    defaultRootEntries.length === 0 &&
    !fileSearchQuery.trim();

  const listViewFiles = useMemo(() => {
    if (viewMode !== "list" || !isSidebarEmbed) return null;
    const results: { taskspaceId: string; file: TaskspaceFile }[] = [];
    const entries = defaultRootEntries ?? [];
    for (const entry of entries) {
      if (entry.type === "file") {
        results.push({ taskspaceId: "default", file: entry });
      }
    }
    return results;
  }, [viewMode, isSidebarEmbed, defaultRootEntries]);

  useEffect(() => {
    let disposed = false;
    const loadLimit = async () => {
      try {
        const result = await window.agenticxDesktop.loadRuntimeConfig();
        if (!disposed && result?.ok && Number.isFinite(result.max_taskspaces)) {
          setMaxTaskspaces(result.max_taskspaces);
        }
      } catch {
        // keep default fallback
      }
    };
    void loadLimit();
    return () => {
      disposed = true;
    };
  }, []);

  const previewTaskspaceRoot = useMemo(() => {
    if (!filePreview) return undefined;
    const matched = findTaskspaceForAbsPath(taskspaces, filePreview.absolutePath);
    if (matched) {
      return taskspaces.find((t) => t.id === matched.taskspaceId)?.path;
    }
    return activeTaskspace?.path;
  }, [filePreview, taskspaces, activeTaskspace]);

  const revealInFileManagerLabel = useMemo(() => {
    if (hostPlatform === "darwin") return t("reveal.darwin");
    if (hostPlatform === "win32") return t("reveal.win32");
    return t("reveal.linux");
  }, [hostPlatform, t]);

  const filteredFiles = useMemo(() => {
    const q = fileSearchQuery.trim().toLowerCase();
    if (!q) return null;
    const results: { taskspaceId: string; file: TaskspaceFile }[] = [];
    for (const [key, entries] of Object.entries(entriesByDir)) {
      const taskspaceId = key.split(":")[0];
      for (const entry of entries) {
        if (entry.type === "file" && entry.name.toLowerCase().includes(q)) {
          results.push({ taskspaceId, file: entry });
        }
      }
    }
    return results;
  }, [fileSearchQuery, entriesByDir]);

  const maxTerminalHeight = panelHeight > 0 ? Math.floor(panelHeight * 0.7) : 520;
  const minTerminalHeight = 140;
  const safeTerminalHeight = Math.max(minTerminalHeight, Math.min(maxTerminalHeight, terminalAreaHeight));

  useEffect(() => {
    if (panelHeight <= 0) return;
    if (!terminalUserResized.current) {
      const initial = Math.floor(panelHeight * 0.42);
      setTerminalAreaHeight(Math.max(minTerminalHeight, Math.min(maxTerminalHeight, initial)));
    } else {
      setTerminalAreaHeight((prev) => Math.max(minTerminalHeight, Math.min(maxTerminalHeight, prev)));
    }
  }, [panelHeight, maxTerminalHeight]);

  // Anchor the floating preview to the left edge of the workspace panel
  // (Codex-style pop-out) so it isn't clipped by the panel's overflow.
  useLayoutEffect(() => {
    if (!filePreview) {
      setPreviewAnchor(null);
      return;
    }
    const recompute = () => {
      const el = panelRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setPreviewAnchor({ top: r.top, bottom: r.bottom, left: r.left });
    };
    recompute();
    window.addEventListener("resize", recompute);
    return () => window.removeEventListener("resize", recompute);
  }, [filePreview]);

  useEffect(() => {
    if (!filePreview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFilePreview(null);
        setPreviewFocusLineRange(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filePreview]);

  useEffect(() => {
    setPreviewCopied(false);
  }, [filePreview?.path]);

  const loadTaskspaces = async (): Promise<Taskspace[] | undefined> => {
    const browseSessionId = getBrowseSessionId();
    if (!browseSessionId) return undefined;
    const startedAt = performance.now();
    setLoading(true);
    // Read live store value — event-handler closures can stale-capture null and
    // call onActiveTaskspaceChange on every refresh → update-depth loop.
    const applyWorkspaces = (workspaces: Taskspace[]) => {
      setTaskspaces(workspaces);
      if (workspaces.length === 0) return;
      const currentActiveId =
        useAppStore.getState().panes.find((p) => p.id === paneId)?.activeTaskspaceId ?? null;
      const active =
        workspaces.find((item) => item.id === currentActiveId) ?? workspaces[0];
      if (active && active.id !== currentActiveId) {
        onActiveTaskspaceChange(active.id);
      }
    };
    if (corePreloadAttempted && preloadedTaskspacesBySessionId[browseSessionId]) {
      const workspaces = preloadedTaskspacesBySessionId[browseSessionId];
      applyWorkspaces(workspaces);
      setWorkspaceLoadedOnce(true);
      setLoading(false);
      logWorkspacePerf({
        event: "listTaskspaces preload",
        paneId,
        sessionId: browseSessionId,
        workspaceCount: workspaces.length,
        durationMs: Math.round(performance.now() - startedAt),
      });
      return workspaces;
    }
    const result = await window.agenticxDesktop.listTaskspaces(browseSessionId);
    if (!isCurrentWorkspaceRequest(browseSessionId, getBrowseSessionId())) return undefined;
    if (!result.ok) {
      setErrorText(result.error ?? t("panel.loadFailed"));
      setLoading(false);
      logWorkspacePerf({
        event: "listTaskspaces failed",
        paneId,
        sessionId: browseSessionId,
        durationMs: Math.round(performance.now() - startedAt),
        error: result.error,
      });
      return undefined;
    }
    const workspaces = Array.isArray(result.workspaces) ? result.workspaces : [];
    applyWorkspaces(workspaces);
    setWorkspaceLoadedOnce(true);
    setLoading(false);
    logWorkspacePerf({
      event: "listTaskspaces",
      paneId,
      sessionId: browseSessionId,
      workspaceCount: workspaces.length,
      durationMs: Math.round(performance.now() - startedAt),
    });
    return workspaces;
  };

  const loadDir = async (taskspaceId: string, relPath = ".", force = false) => {
    const browseSessionId = getBrowseSessionId();
    if (!browseSessionId) return;
    const key = workspaceNodeKey(browseSessionId, taskspaceId, relPath);
    if (!force && entriesByDir[key]) return;
    const startedAt = performance.now();
    const result = await window.agenticxDesktop.listTaskspaceFiles({ sessionId: browseSessionId, taskspaceId, path: relPath });
    if (!isCurrentWorkspaceRequest(browseSessionId, getBrowseSessionId())) return;
    if (!result.ok) {
      if ((result.error ?? "").includes("session not found")) return;
      setErrorText(result.error ?? t("panel.readDirFailed"));
      logWorkspacePerf({
        event: "listTaskspaceFiles failed",
        paneId,
        sessionId: browseSessionId,
        taskspaceId,
        path: relPath,
        durationMs: Math.round(performance.now() - startedAt),
        error: result.error,
      });
      return;
    }
    setEntriesByDir((prev) => ({ ...prev, [key]: result.files ?? [] }));
    setTruncatedDirs((prev) => ({
      ...prev,
      [key]: {
        truncated: !!result.truncated,
        totalSeen: Number(result.total_seen || (result.files ?? []).length),
      },
    }));
    logWorkspacePerf({
      event: "listTaskspaceFiles",
      paneId,
      sessionId: browseSessionId,
      taskspaceId,
      path: relPath,
      force,
      fileCount: (result.files ?? []).length,
      totalSeen: Number(result.total_seen || (result.files ?? []).length),
      truncated: !!result.truncated,
      durationMs: Math.round(performance.now() - startedAt),
    });
  };

  const refreshTaskspace = async (taskspaceId: string) => {
    const browseSessionId = getBrowseSessionId();
    if (!browseSessionId) return;
    const prefix = `${browseSessionId}:${taskspaceId}:`;
    const expandedPaths = Array.from(expandedDirs)
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length));
    const uniquePaths = Array.from(new Set([".", ...expandedPaths]));
    await Promise.all(uniquePaths.map((path) => loadDir(taskspaceId, path, true)));
  };

  const refreshListAndActiveTaskspace = async () => {
    const workspaces = await loadTaskspaces();
    if (!workspaces?.length) return;
    const browseSessionId = getBrowseSessionId();
    if (!browseSessionId) return;
    // Flat view always shows default children — force-refresh that listing.
    if (workspaces.some((ts) => ts.id === "default")) {
      await refreshTaskspace("default");
      return;
    }
    await Promise.all(
      workspaces.map((ts) => {
        const key = workspaceNodeKey(browseSessionId, ts.id, ".");
        if (expandedDirs.has(key)) {
          return refreshTaskspace(ts.id);
        }
        return Promise.resolve();
      })
    );
  };

  useEffect(() => {
    void window.agenticxDesktop
      .platform()
      .then((p) => setHostPlatform(p))
      .catch(() => setHostPlatform(null));
  }, []);

  // Retry no-session recovery once the backend becomes ready. On a large-data
  // cold start the first recovery attempt can run before agx serve answers;
  // bumping recoverTick re-runs the recovery effects so the workspace self-heals
  // without any manual action.
  useEffect(() => {
    const off = window.agenticxDesktop.onStudioReady?.(() => {
      setRecoverTick((tick) => tick + 1);
    });
    return off;
  }, []);

  useEffect(() => {
    const sid = String(sessionId ?? "").trim();
    if (sid) {
      fallbackBrowseSessionIdRef.current = sid;
    }
  }, [sessionId]);

  useEffect(() => {
    if (sessionId) return;
    if (!awaitingFreshSession) return;
    if (fallbackBrowseSessionIdRef.current) {
      void loadTaskspaces();
      return;
    }
    let cancelled = false;
    void (async () => {
      const listed = await window.agenticxDesktop
        .listSessions(paneAvatarId ?? undefined)
        .catch(() => ({ ok: false, sessions: [] as SessionListItem[] }));
      if (cancelled) return;
      if (!listed.ok || !Array.isArray(listed.sessions)) {
        // Backend not ready / errored: end the skeleton so the panel shows a
        // clear empty state instead of spinning forever. onStudioReady bumps
        // recoverTick to retry once the backend is up.
        setWorkspaceLoadedOnce(true);
        return;
      }
      const preferredSid = pickPreferredSessionId({
        sessions: listed.sessions,
        avatarId: paneAvatarId,
        rememberedSid: getRememberedSessionForAvatar(paneAvatarId),
        blockedIds: scratchBlocklistNow(),
      });
      if (cancelled) return;
      if (!preferredSid) {
        setWorkspaceLoadedOnce(true);
        return;
      }
      fallbackBrowseSessionIdRef.current = preferredSid;
      await loadTaskspaces();
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, awaitingFreshSession, paneAvatarId, recoverTick]);

  useEffect(() => {
    logWorkspacePerf({
      event: "session workspace switch",
      paneId,
      sessionId: String(sessionId ?? "").trim(),
    });
    if (!sessionId) {
      if (shouldKeepWorkspaceVisibleWhenSessionMissing(sessionId, isPaneAwaitingFreshSession(paneId))) {
        return;
      }
      setTaskspaces([]);
      setExpandedDirs(new Set());
      setEntriesByDir({});
      setSelectedFilePath("");
      setFilePreview(null);
      setErrorText("");
      return;
    }
    // Per-session workspace: clear tree cache when switching conversations.
    setEntriesByDir({});
    setExpandedDirs(new Set());
    setSelectedFilePath("");
    setFileSearchQuery("");
    void loadTaskspaces();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Sidebar file-manage: eagerly stage session artifacts so the tree is not empty
  // while waiting for WorkPanel's debounced sync.
  useEffect(() => {
    if (!isSidebarEmbed) return;
    const sid = String(sessionId ?? "").trim();
    if (!sid) return;
    let cancelled = false;
    setSidebarBootstrapping(true);
    void (async () => {
      try {
        let max = maxTaskspaces;
        try {
          const runtime = await window.agenticxDesktop?.loadRuntimeConfig?.();
          if (runtime?.ok && Number.isFinite(runtime.max_taskspaces)) {
            max = runtime.max_taskspaces;
          }
        } catch {
          /* keep default */
        }
        if (cancelled) return;
        await ensureSessionArtifactsFromAvailableSources(sid, { maxTaskspaces: max });
        if (cancelled) return;
        await refreshListAndActiveTaskspace();
      } catch (err) {
        console.warn("[WorkspacePanel] sidebar artifact bootstrap failed:", err);
      } finally {
        if (!cancelled) setSidebarBootstrapping(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSidebarEmbed, sessionId]);

  // Flat view: always load default root children (no collapsible root row).
  useEffect(() => {
    if (!defaultTaskspace) return;
    void loadDir("default", ".");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultTaskspace?.id, sessionId]);

  useEffect(() => {
    if (!viewMenuOpen && !moreMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (viewBtnRef.current?.contains(t)) return;
      if (moreBtnRef.current?.contains(t)) return;
      const el = t instanceof Element ? t : null;
      if (el?.closest?.("[data-workspace-view-menu],[data-workspace-more-menu]")) return;
      setViewMenuOpen(false);
      setMoreMenuOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setViewMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onEsc);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onEsc);
    };
  }, [viewMenuOpen, moreMenuOpen]);

  useEffect(() => {
    if (!isSidebarEmbed || viewMode !== "list") return;
    for (const ts of visibleTaskspaces) {
      void loadDir(ts.id, ".");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSidebarEmbed, viewMode, visibleTaskspaces.map((t) => t.id).join("|")]);

  useEffect(() => {
    if (sessionId) return;
    // Respect explicit "new topic" intent: user just cleared the pane to get
    // a fresh lazy session; do NOT auto-restore the previous (possibly
    // still-running) session, otherwise the next send would be queued into
    // the old task instead of starting a truly new conversation.
    if (isPaneAwaitingFreshSession(paneId)) return;
    let cancelled = false;
    void (async () => {
      const listed = await window.agenticxDesktop
        .listSessions(paneAvatarId ?? undefined)
        .catch(() => ({ ok: false, sessions: [] as SessionListItem[] }));
      if (cancelled) return;
      if (!listed.ok || !Array.isArray(listed.sessions)) {
        // Backend not ready / errored: end the skeleton so the panel shows a
        // clear empty state instead of spinning forever. onStudioReady bumps
        // recoverTick to retry once the backend is up.
        setWorkspaceLoadedOnce(true);
        return;
      }
      const preferredSid = pickPreferredSessionId({
        sessions: listed.sessions,
        avatarId: paneAvatarId,
        rememberedSid: getRememberedSessionForAvatar(paneAvatarId),
        blockedIds: scratchBlocklistNow(),
      });
      if (cancelled) return;
      if (!preferredSid) {
        // No recoverable session for this pane: end the skeleton and let the
        // render fall through to the "no session" empty state.
        setWorkspaceLoadedOnce(true);
        return;
      }
      if (isPaneAwaitingFreshSession(paneId)) return;
      const latestPane = useAppStore.getState().panes.find((item) => item.id === paneId);
      const latestSid = String(latestPane?.sessionId ?? "").trim();
      if (!latestSid) {
        setPaneSessionId(paneId, preferredSid);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, paneAvatarId, paneId, setPaneSessionId, recoverTick]);


  useEffect(() => {
    const browseSessionId = getBrowseSessionId();
    if (!browseSessionId) return;
    const timer = window.setInterval(() => {
      taskspaces.forEach((ts) => {
        const key = workspaceNodeKey(getBrowseSessionId(), ts.id, ".");
        if (expandedDirs.has(key)) {
          void refreshTaskspace(ts.id);
        }
      });
    }, 3000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, awaitingFreshSession, taskspaces, expandedDirs]);

  useEffect(() => {
    const browseSessionId = getBrowseSessionId();
    if (!browseSessionId) return;
    if (typeof autoRefreshKey !== "number" || autoRefreshKey <= 0) return;
    void refreshListAndActiveTaskspace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRefreshKey, sessionId, awaitingFreshSession]);

  // WorkPanel auto-attaches artifact parent dirs → reload so sidebar file-manage is not empty.
  useEffect(() => {
    const onSynced = (ev: Event) => {
      const detail = (ev as CustomEvent<NearArtifactTaskspacesSyncedDetail>).detail;
      const browseSessionId = getBrowseSessionId();
      if (!browseSessionId || !detail?.sessionId) return;
      if (detail.sessionId !== browseSessionId) return;
      void refreshListAndActiveTaskspace();
    };
    window.addEventListener(NEAR_ARTIFACT_TASKSPACES_SYNCED, onSynced);
    return () => window.removeEventListener(NEAR_ARTIFACT_TASKSPACES_SYNCED, onSynced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, awaitingFreshSession]);

  useLayoutEffect(() => {
    const element = panelRef.current;
    if (!element) return;
    const syncHeight = () => setPanelHeight(element.clientHeight);
    const { schedule, cancel } = createResizeRafScheduler(syncHeight);
    syncHeight();
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    return () => {
      cancel();
      observer.disconnect();
    };
  }, []);

  /** @deprecated name kept for form handlers — opens mount-mode picker. */
  const addTaskspace = async (pathValue: string, _labelValue: string) => {
    const path = pathValue.trim();
    if (!path) {
      setErrorText(t("panel.pathRequired"));
      return;
    }
    setPendingMountMode("reference");
    setPendingMountSources([path]);
  };

  const removeTaskspace = async (taskspaceId: string) => {
    const desktop = window.agenticxDesktop;
    const confirmResult =
      typeof desktop.confirmDialog === "function"
        ? await desktop.confirmDialog({
            title: t("panel.removeTitle"),
            message: t("panel.removeMessage"),
            detail: t("panel.removeDetail"),
            confirmText: t("remove", { ns: "common" }),
            cancelText: t("cancel", { ns: "common" }),
            destructive: true,
          })
        : { ok: true, confirmed: window.confirm(t("panel.removeMessage")) };
    const confirmed = !!confirmResult.confirmed;
    if (!confirmed) return;
    const result = await desktop.removeTaskspace({ sessionId, taskspaceId });
    if (!result.ok) {
      setErrorText(result.error ?? t("panel.removeFailed"));
      return;
    }
    await loadTaskspaces();
  };

  const startRenameTaskspace = (taskspace: Taskspace) => {
    setEditingTaskspaceId(taskspace.id);
    setEditingLabel(taskspace.label ?? "");
    setErrorText("");
  };

  const submitRenameTaskspace = async () => {
    const taskspaceId = editingTaskspaceId;
    const label = editingLabel.trim();
    if (!taskspaceId || !label) return;
    setEditingTaskspaceId(null);
    setEditingLabel("");
    const result = await window.agenticxDesktop.renameTaskspace({ sessionId, taskspaceId, label });
    if (!result.ok) {
      setErrorText(result.error ?? t("panel.renameFailed"));
      return;
    }
    await loadTaskspaces();
  };

  const openTerminalForPath = (absPath: string, labelHint?: string) => {
    const p = (absPath || "").trim();
    if (!p) {
      setErrorText(t("panel.terminalInvalidPath"));
      return;
    }
    setErrorText("");
    addPaneTerminalTab(paneId, p, labelHint);
    onFocusTerminalTab?.();
  };

  useEffect(() => {
    const onOpenTerminalEvent = (event: Event) => {
      const custom = event as CustomEvent<OpenTerminalEventDetail>;
      const detail = custom.detail ?? {};
      const candidate = String(detail.cwd ?? "").trim();
      const fallback = String(activeTaskspace?.path ?? taskspaces[0]?.path ?? "").trim();
      const cwd = candidate || fallback;
      if (!cwd) {
        setErrorText(t("panel.terminalNoDir"));
        return;
      }
      openTerminalForPath(cwd, t("authTerminal"));
    };
    window.addEventListener("agx:open-terminal", onOpenTerminalEvent as EventListener);
    return () => {
      window.removeEventListener("agx:open-terminal", onOpenTerminalEvent as EventListener);
    };
  }, [activeTaskspace?.path, paneId, taskspaces]);

  const revealInFileManager = async (absPath: string) => {
    const p = (absPath || "").trim();
    if (!p) {
      setErrorText(t("panel.revealInvalidPath"));
      return;
    }
    setErrorText("");
    const api = window.agenticxDesktop;
    if (typeof api.shellShowItemInFolder !== "function") {
      setErrorText(t("panel.revealUnsupported"));
      return;
    }
    const res = await api.shellShowItemInFolder(p);
    if (!res.ok) {
      setErrorText(res.error ?? t("panel.revealFailed"));
    }
  };

  const chooseDirectoryForTaskspace = async () => {
    try {
      const picker = window.agenticxDesktop.chooseDirectory;
      if (typeof picker !== "function") {
        setErrorText(t("panel.dirPickUnsupported"));
        return;
      }
      const picked = await picker();
      if (!picked.ok) {
        if (!picked.canceled) {
          setErrorText(picked.error ?? t("panel.dirPickFailed"));
        }
        return;
      }
      if (!picked.path) {
        setErrorText(t("panel.dirPickNoPath"));
        return;
      }
      setErrorText("");
      setNewPath(picked.path);
      if (!newLabel.trim()) {
        const bits = picked.path.split("/").filter(Boolean);
        setNewLabel(bits[bits.length - 1] || "");
      }
    } catch (err) {
      setErrorText(t("panel.dirPickFailedWith", { error: String(err) }));
    }
  };

  const pickAndAttachDirectory = async () => {
    setMoreMenuOpen(false);
    try {
      const picker = window.agenticxDesktop.chooseDirectory;
      if (typeof picker !== "function") {
        setErrorText(t("panel.dirPickUnsupported"));
        return;
      }
      const picked = await picker();
      if (!picked.ok || !picked.path) {
        if (!picked.canceled) setErrorText(picked.error ?? t("panel.dirPickFailedShort"));
        return;
      }
      setPendingMountMode("reference");
      setPendingMountSources([picked.path]);
      setErrorText("");
    } catch (err) {
      setErrorText(t("panel.dirPickFailedWith", { error: String(err) }));
    }
  };

  const pickAndAttachFiles = async () => {
    setMoreMenuOpen(false);
    try {
      const picker = window.agenticxDesktop.chooseFiles;
      if (typeof picker !== "function") {
        setErrorText(t("panel.filePickUnsupported"));
        return;
      }
      const picked = await picker();
      if (!picked.ok || !picked.paths?.length) {
        if (!picked.canceled) setErrorText(picked.error ?? t("panel.filePickFailed"));
        return;
      }
      setPendingMountMode("reference");
      setPendingMountSources(picked.paths);
      setErrorText("");
    } catch (err) {
      setErrorText(t("panel.filePickFailedWith", { error: String(err) }));
    }
  };

  const applyCopyBack = async (entry: TaskspaceFile) => {
    const browseSessionId = getBrowseSessionId();
    if (!browseSessionId) return;
    const differ = window.agenticxDesktop.diffSessionWorkspaceCopy;
    const applier = window.agenticxDesktop.applySessionWorkspaceCopy;
    if (typeof differ !== "function" || typeof applier !== "function") {
      setErrorText(t("panel.copyWritebackUnsupported"));
      return;
    }
    const diff = await differ({ sessionId: browseSessionId, name: entry.name });
    if (!diff.ok) {
      setErrorText(diff.error || t("panel.copyDiffFailed"));
      return;
    }
    const changeCount =
      (diff.added?.length || 0) + (diff.modified?.length || 0) + (diff.deleted?.length || 0);
    const desktop = window.agenticxDesktop;
    const detailParts = [
      t("panel.copyDiffSummary", { added: diff.added?.length || 0, modified: diff.modified?.length || 0, deleted: diff.deleted?.length || 0 }),
    ];
    if (diff.source_drifted) {
      detailParts.push(t("panel.copySourceDrifted"));
    }
    const confirmResult =
      typeof desktop.confirmDialog === "function"
        ? await desktop.confirmDialog({
            title: t("panel.writebackTitle"),
            message:
              changeCount === 0
                ? t("panel.writebackEmpty")
                : t("panel.writebackConfirm", { path: diff.source_path || t("panel.writebackSourceFallback") }),
            detail: detailParts.join("\n"),
            confirmText: diff.source_drifted ? t("panel.forceWriteback") : t("panel.writeback"),
            cancelText: t("cancel", { ns: "common" }),
            destructive: !!diff.source_drifted,
          })
        : { ok: true, confirmed: false };
    if (!confirmResult.confirmed || changeCount === 0) return;
    const applied = await applier({
      sessionId: browseSessionId,
      name: entry.name,
      force: !!diff.source_drifted,
    });
    if (!applied.ok) {
      setErrorText(applied.error || t("panel.writebackFailed"));
      return;
    }
    setErrorText("");
  };

  const changeEntryMountMode = async (entry: TaskspaceFile, next: "link" | "reference") => {
    const browseSessionId = getBrowseSessionId();
    const source = String(entry.source_path || "").trim();
    const previous = entry.mount_mode === "link" || entry.mount_mode === "reference"
      ? entry.mount_mode
      : null;
    if (!browseSessionId || !source) {
      setErrorText(t("panel.changeMountFailed"));
      return;
    }
    const unlink = window.agenticxDesktop.unlinkFromSessionWorkspace;
    if (typeof unlink !== "function" || typeof window.agenticxDesktop.linkIntoSessionWorkspace !== "function") {
      setErrorText(t("panel.changeMountNeedRestart"));
      return;
    }
    if (next === "link") {
      const confirmResult =
        typeof window.agenticxDesktop.confirmDialog === "function"
          ? await window.agenticxDesktop.confirmDialog({
              title: i18n.t("composer.directMountTitle", { ns: "chat" }),
              message: i18n.t("composer.directMountMessage", { ns: "chat" }),
              detail: i18n.t("composer.directMountDetail", { ns: "chat", path: source }),
              confirmText: i18n.t("composer.directMountConfirm", { ns: "chat" }),
              cancelText: t("cancel", { ns: "common" }),
              destructive: true,
            })
          : { ok: true, confirmed: false };
      if (!confirmResult.confirmed) return;
    }
    const unlinked = await unlink({ sessionId: browseSessionId, sources: [source] });
    if (!unlinked.ok) {
      setErrorText(unlinked.error ?? t("panel.changeMountFailed"));
      return;
    }
    const linked = await linkSourcesIntoDefault([source], next);
    if (!linked && previous && previous !== next) {
      await linkSourcesIntoDefault([source], previous);
      setErrorText(t("panel.changeMountFailed"));
      await refreshListAndActiveTaskspace();
      return;
    }
    if (!linked) {
      setErrorText(t("panel.changeMountFailed"));
      await refreshListAndActiveTaskspace();
      return;
    }
    setErrorText("");
    await refreshListAndActiveTaskspace();
  };

  const openFile = async (taskspaceId: string, relPath: string, entry?: TaskspaceFile) => {
    const browseSessionId = getBrowseSessionId();
    if (!browseSessionId) return;
    if (entry?.dangling) {
      setErrorText(t("panel.sourceDangling"));
      return;
    }
    if (activeTaskspaceId !== taskspaceId) {
      onActiveTaskspaceChange(taskspaceId);
    }
    const ts = taskspaces.find((t) => t.id === taskspaceId);
    // Sidebar file-manage: open Trae WorkPanel preview on the right, not the
    // floating popover (which anchors off the left rail and is easy to miss).
    if (isSidebarEmbed) {
      const abs =
        (entry?.mount_mode === "reference" && entry.source_path
          ? entry.source_path
          : absoluteTaskspacePath(ts?.path || "", relPath)) || "";
      if (!abs) {
        setErrorText(t("panel.resolvePathFailed"));
        return;
      }
      setSelectedFilePath(relPath);
      setErrorText("");
      dispatchWorkspaceOpenPreview({ paneId, absolutePath: abs });
      return;
    }
    const result = await window.agenticxDesktop.readTaskspaceFile({ sessionId: browseSessionId, taskspaceId, path: relPath });
    if (!result.ok) {
      if ((result.error ?? "").includes("session not found")) return;
      setErrorText(result.error ?? t("panel.readFileFailed"));
      return;
    }
    setSelectedFilePath(relPath);
    const preview = mapTaskspaceFileToWorkspacePreview(result, relPath, ts?.path);
    if (!preview) {
      setErrorText(result.error ?? t("panel.readFileFailed"));
      return;
    }
    setFilePreview(preview);
  };

  const handlePreviewCopy = (text?: string) => {
    if (!filePreview) return;
    void navigator.clipboard.writeText(text ?? previewCopyText(filePreview));
    setPreviewCopied(true);
    window.setTimeout(() => setPreviewCopied(false), 1800);
  };

  const openFileByAbsolutePath = async (absPathRaw: string) => {
    const absPath = stripLineRangeFromAbsPath(String(absPathRaw || "").trim());
    if (!absPath) return;
    setErrorText("");

    const directPreview = await window.agenticxDesktop.systemSearchPreview(absPath);
    if (directPreview.ok) {
      const mapped = mapSystemSearchPreviewToWorkspacePreview(absPath, directPreview);
      if (mapped && (mapped.kind === "text" || mapped.kind === "markdown" || mapped.kind === "code")) {
        setSelectedFilePath("");
        setFilePreview(mapped);
        const match = findTaskspaceForAbsPath(taskspaces, absPath);
        if (match && activeTaskspaceId !== match.taskspaceId) {
          onActiveTaskspaceChange(match.taskspaceId);
        }
        return;
      }
      if (mapped && mapped.kind === "image") {
        setSelectedFilePath("");
        setFilePreview(mapped);
        return;
      }
    }

    const resolved = await window.agenticxDesktop.resolveLocalPath(absPath);
    if (resolved.ok && resolved.isDirectory && resolved.resolvedPath) {
      setErrorText(t("panel.quoteFileOnly"));
      return;
    }
    if (resolved.ok === false && resolved.error === "path not found") {
      setErrorText(t("panel.pathMissing"));
      return;
    }

    const targetPath =
      resolved.ok && resolved.resolvedPath
        ? stripLineRangeFromAbsPath(resolved.resolvedPath)
        : absPath;
    const browseSessionId = getBrowseSessionId();
    if (!browseSessionId) {
      setErrorText(t("panel.previewNeedSession"));
      return;
    }
    let workspaces = taskspaces;
    if (workspaces.length === 0) {
      const loaded = await loadTaskspaces();
      workspaces = loaded ?? [];
    }
    let match = findTaskspaceForAbsPath(workspaces, targetPath);
    if (!match) {
      const linker = window.agenticxDesktop.linkIntoSessionWorkspace;
      if (typeof linker !== "function") {
        setErrorText(directPreview.error ?? t("panel.previewRestart"));
        return;
      }
      const linkResult = await linker({
        sessionId: browseSessionId,
        sources: [targetPath],
        mode: "link",
      });
      if (!linkResult.ok) {
        setErrorText(linkResult.error ?? directPreview.error ?? t("panel.previewFailed"));
        return;
      }
      const reloaded = await loadTaskspaces();
      workspaces = reloaded ?? workspaces;
      await loadDir("default", ".", true);
      match = findTaskspaceForAbsPath(workspaces, targetPath);
      if (!match) {
        const created = Array.isArray(linkResult.created) ? linkResult.created : [];
        const linkedAbs = created[0] || "";
        const defaultRoot = String(linkResult.defaultDir || defaultTaskspace?.path || "").trim();
        if (linkedAbs && defaultRoot) {
          const rel = relativePathFromRoot(defaultRoot, linkedAbs);
          if (rel) {
            match = { taskspaceId: "default", relPath: rel };
          }
        }
        if (!match) {
          const base = targetPath.split(/[\\/]/).filter(Boolean).pop() || "";
          if (base) match = { taskspaceId: "default", relPath: base };
        }
      }
    }
    if (!match) {
      setErrorText(directPreview.error ?? t("panel.locateFailed"));
      return;
    }
    await openFile(match.taskspaceId, match.relPath);
  };

  useEffect(() => {
    const request = previewOpenRequest;
    const path = String(request?.absolutePath ?? "").trim();
    if (!path) return;
    setPreviewFocusLineRange(request?.lineRange ?? null);
    void openFileByAbsolutePath(path).finally(() => {
      onPreviewOpenRequestHandled?.();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewOpenRequest]);

  const toggleDir = async (taskspaceId: string, relPath: string) => {
    if (activeTaskspaceId !== taskspaceId) {
      onActiveTaskspaceChange(taskspaceId);
    }
    const key = workspaceNodeKey(getBrowseSessionId(), taskspaceId, relPath);
    if (expandedDirs.has(key)) {
      const next = new Set(expandedDirs);
      next.delete(key);
      setExpandedDirs(next);
      return;
    }
    await loadDir(taskspaceId, relPath);
    const next = new Set(expandedDirs);
    next.add(key);
    setExpandedDirs(next);
  };

  const startResizeTerminal = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    terminalUserResized.current = true;
    const startY = event.clientY;
    const startHeight = safeTerminalHeight;
    const onMove = (moveEvent: MouseEvent) => {
      const delta = startY - moveEvent.clientY;
      const next = Math.max(minTerminalHeight, Math.min(maxTerminalHeight, startHeight + delta));
      setTerminalAreaHeight(next);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const renderDir = (taskspaceId: string, relPath: string, depth: number) => {
    const browseSessionId = getBrowseSessionId();
    const key = workspaceNodeKey(browseSessionId, taskspaceId, relPath);
    const rows = entriesByDir[key] ?? [];
    const trunc = truncatedDirs[key];
    if (rows.length === 0) return null;
    const showMountBadge = depth === 0 && relPath === ".";
    return (
      <>
        {rows.map((item) => {
          const itemKey = workspaceNodeKey(browseSessionId, taskspaceId, item.path);
          const isExpanded = expandedDirs.has(itemKey);
          const paddingLeft = 8 + depth * 14;
          const badge = showMountBadge ? mountModeBadge(item.mount_mode) : null;
          const dangling = !!item.dangling;
          if (item.type === "dir") {
            return (
              <div key={item.path}>
                <div
                  className="flex min-w-0 items-center gap-1"
                  draggable={!dangling}
                  onDragStart={(e) =>
                    startWorkspaceEntryDrag(e, {
                      type: "dir",
                      taskspaceId,
                      relPath: item.path,
                      label: item.name,
                    })
                  }
                  onContextMenu={(e) => {
                    e.preventDefault();
                    const ts = taskspaces.find((t) => t.id === taskspaceId);
                    if (!ts) return;
                    setCtxMenu({
                      kind: "entry",
                      anchorRect: contextMenuAnchorFromEvent(e),
                      taskspace: ts,
                      entry: item,
                    });
                  }}
                >
                  <button
                    className={`flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-1 text-left text-[13px] hover:bg-surface-hover ${
                      dangling ? "text-text-faint" : "text-text-muted"
                    }`}
                    style={{ paddingLeft }}
                    onClick={() => {
                      if (dangling) {
                        setErrorText(t("panel.sourceDangling"));
                        return;
                      }
                      void toggleDir(taskspaceId, item.path);
                    }}
                    title={dangling ? t("panel.sourceDanglingTitle", { path: item.path }) : item.path}
                  >
                    <span className="inline-block w-3 shrink-0 text-center">{isExpanded ? "▾" : "▸"}</span>
                    <Folder className="h-3.5 w-3.5 shrink-0 text-text-faint" strokeWidth={1.7} />
                    <span className="min-w-0 truncate">{item.name}/</span>
                    {badge ? (
                      <span className={`ml-1 shrink-0 rounded px-1 py-0.5 text-[10px] ${badge.className}`}>
                        {badge.label}
                      </span>
                    ) : null}
                    {dangling ? (
                      <span className="ml-1 shrink-0 text-[10px] text-text-faint">{t("panel.sourceDanglingBadge")}</span>
                    ) : null}
                  </button>
                  <button
                    className="rounded px-1.5 py-0.5 text-xs text-text-faint transition hover:bg-surface-hover hover:text-text-muted"
                    onClick={() =>
                      onPickDirectoryForReference?.({
                        taskspaceId,
                        relPath: item.path,
                        label: item.name,
                      })
                    }
                    title={t("panel.quoteToInput")}
                  >
                    @
                  </button>
                </div>
                {isExpanded && !dangling ? renderDir(taskspaceId, item.path, depth + 1) : null}
              </div>
            );
          }
          return (
            <div
              key={item.path}
              className="flex min-w-0 items-center gap-1"
              draggable={!dangling}
              onDragStart={(e) =>
                startWorkspaceEntryDrag(e, {
                  type: "file",
                  taskspaceId,
                  relPath: item.path,
                  label: item.name,
                })
              }
              onContextMenu={(e) => {
                e.preventDefault();
                const ts = taskspaces.find((t) => t.id === taskspaceId);
                if (!ts) return;
                setCtxMenu({
                  kind: "entry",
                  anchorRect: contextMenuAnchorFromEvent(e),
                  taskspace: ts,
                  entry: item,
                });
              }}
            >
              <button
                className={`flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-1 text-left text-[13px] transition hover:bg-surface-hover ${
                  dangling
                    ? "text-text-faint"
                    : selectedFilePath === item.path
                      ? "text-text-strong"
                      : "text-text-subtle"
                }`}
                style={{ paddingLeft: paddingLeft + 16 }}
                title={dangling ? t("panel.sourceDanglingTitle", { path: item.path }) : item.path}
                onClick={() => void openFile(taskspaceId, item.path, item)}
              >
                <WorkspaceFileTypeIcon name={item.name} />
                <span className="min-w-0 truncate">{item.name}</span>
                {badge ? (
                  <span className={`ml-1 inline-block shrink-0 rounded px-1 py-0.5 text-[10px] ${badge.className}`}>
                    {badge.label}
                  </span>
                ) : null}
                {dangling ? (
                  <span className="ml-1 shrink-0 text-[10px] text-text-faint">{t("panel.sourceDanglingBadge")}</span>
                ) : null}
              </button>
              <button
                className="rounded px-1.5 py-0.5 text-xs text-text-faint transition hover:bg-surface-hover hover:text-text-muted"
                onClick={() => onPickFileForReference?.(taskspaceId, item.path)}
                title={t("panel.quoteToInput")}
              >
                @
              </button>
            </div>
          );
        })}
        {trunc?.truncated ? (
          <div className="px-2 py-1 text-[11px] text-text-faint">
            {t("panel.truncatedHint", { shown: rows.length, total: trunc.totalSeen })}
          </div>
        ) : null}
      </>
    );
  };

  const activeTab = terminalTabs.find((t) => t.id === activeTerminalTabId) ?? terminalTabs[0] ?? null;

  const addSameCwdTerminal = () => {
    const cwd = (activeTaskspace?.path ?? "").trim();
    if (!cwd) {
      setErrorText(t("panel.needWorkspace"));
      return;
    }
    addPaneTerminalTab(paneId, cwd, activeTaskspace?.label);
    onFocusTerminalTab?.();
  };

  const entryMountSwitch =
    ctxMenu?.kind === "entry" ? mountModeSwitchForEntry(ctxMenu.entry) : null;

  return (
    <div
      ref={panelRef}
      className={`relative flex h-full min-h-0 w-full flex-col ${
        useSidebarSurface
          ? "bg-surface-sidebar"
          : useWorkPanelSurface
            ? "bg-transparent"
            : "bg-surface-card"
      }`}
      style={!skipTintOverlay && tintColor ? { backgroundColor: tintColor } : undefined}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-col">
          <div className="flex items-center justify-between gap-1 px-2 py-2">
            {backAction ? (
              <button
                type="button"
                className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-text-faint transition-colors hover:bg-surface-hover hover:text-text-strong"
                onClick={backAction.onClick}
                aria-label={backAction.label}
              >
                <ArrowLeft className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                <span className="truncate">{backAction.label}</span>
              </button>
            ) : (
              <div className="flex items-center gap-1.5 px-1 text-[13px] font-medium text-text-strong">
                {t("workspace")}
              </div>
            )}
            {isSidebarEmbed ? (
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  ref={viewBtnRef}
                  type="button"
                  className="agx-topbar-btn !px-[5px]"
                  title={viewMode === "list" ? t("panel.listView") : t("panel.treeView")}
                  aria-label={t("panel.toggleView")}
                  onClick={() => {
                    const rect = viewBtnRef.current?.getBoundingClientRect();
                    if (rect) {
                      setViewMenuPos({ left: Math.max(8, rect.right - 160), top: rect.bottom + 4 });
                    }
                    setMoreMenuOpen(false);
                    setViewMenuOpen((v) => !v);
                  }}
                >
                  {viewMode === "list" ? (
                    <List className="h-4 w-4" strokeWidth={1.8} />
                  ) : (
                    <ListTree className="h-4 w-4" strokeWidth={1.8} />
                  )}
                </button>
                <div className="mx-0.5 h-3.5 w-px bg-border" />
                <button
                  ref={moreBtnRef}
                  type="button"
                  className="agx-topbar-btn !px-[5px]"
                  title={t("panel.more")}
                  aria-label={t("panel.more")}
                  onClick={() => {
                    const rect = moreBtnRef.current?.getBoundingClientRect();
                    if (rect) {
                      setMoreMenuPos({ left: Math.max(8, rect.right - 180), top: rect.bottom + 4 });
                    }
                    setViewMenuOpen(false);
                    setMoreMenuOpen((v) => !v);
                  }}
                >
                  <MoreHorizontal className="h-4 w-4" strokeWidth={1.8} />
                </button>
              </div>
            ) : (
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  className="agx-topbar-btn !px-[5px]"
                  onClick={() => {
                    setErrorText("");
                    void refreshListAndActiveTaskspace();
                  }}
                  title={t("panel.refreshList")}
                >
                  <RefreshCw className="h-4 w-4" strokeWidth={1.8} />
                </button>
                <button
                  className={`agx-topbar-btn !px-[5px] ${showAddForm ? "agx-topbar-btn--active" : ""}`}
                  onClick={() => {
                    setShowAddForm((prev) => !prev);
                    setErrorText("");
                  }}
                  title={t("panel.addToSession")}
                >
                  <FolderPlus className="h-4 w-4" strokeWidth={1.8} />
                </button>
                <button
                  type="button"
                  className="agx-topbar-btn !px-[5px]"
                  onClick={() => {
                    setErrorText("");
                    addSameCwdTerminal();
                  }}
                  title={t("panel.openEmbeddedTerminal")}
                >
                  <Terminal className="h-4 w-4" strokeWidth={1.8} />
                </button>
                {onClose && !hidePanelClose ? (
                  <button
                    className="agx-topbar-btn !px-[5px]"
                    onClick={onClose}
                    title={t("panel.closePanel")}
                  >
                    <PanelRight className="h-4 w-4" strokeWidth={1.8} />
                  </button>
                ) : null}
              </div>
            )}
          </div>
          {!showConversationEmpty ? (
            <div className="px-2 pb-1.5">
              <input
                type="search"
                value={fileSearchQuery}
                onChange={(e) => setFileSearchQuery(e.target.value)}
                placeholder={t("panel.searchFiles")}
                autoComplete="off"
                spellCheck={false}
                aria-label={t("panel.searchFilesAria")}
                className="w-full rounded-md border border-border bg-surface-hover px-2 py-2 text-[13px] text-text-primary placeholder:text-text-faint focus:border-[var(--ui-btn-primary-border,#3b82f6)] focus:outline-none focus:ring-1 focus:ring-[var(--ui-btn-primary-border,#3b82f6)]"
              />
            </div>
          ) : null}
          {showAddForm ? (
            <div
              className="border-b border-border px-3 py-2"
              style={!skipTintOverlay && tintColor ? { backgroundColor: tintColor } : undefined}
            >
              <div className="mb-2 flex items-center justify-between gap-2 text-[13px] font-medium text-text-subtle">
                <span>{t("panel.addToSessionTitle")}</span>
              </div>
              <div className="mb-2 text-[11px] leading-relaxed text-text-faint">
                {t("panel.addToSessionHint")}
              </div>
              <input
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
                placeholder={t("panel.absPathPlaceholder")}
                className="mb-1.5 w-full rounded border border-border bg-surface-hover px-2 py-1.5 text-[13px] text-text-primary outline-none focus:border-border-strong"
              />
              <div className="mb-1.5 flex justify-end">
                <button
                  type="button"
                  className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[13px] text-text-muted hover:bg-surface-hover"
                  onClick={() => void chooseDirectoryForTaskspace()}
                  title={t("panel.pickFromSystem")}
                >
                  <Folder className="h-3.5 w-3.5" strokeWidth={1.8} />
                  {t("panel.pickDirectory")}
                </button>
              </div>
              <input
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder={t("panel.displayNameOptional")}
                className="mb-2 w-full rounded border border-border bg-surface-hover px-2 py-1.5 text-[13px] text-text-primary outline-none focus:border-border-strong"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  className="rounded px-2 py-1 text-[13px] text-text-subtle hover:bg-surface-hover"
                  onClick={() => {
                    setShowAddForm(false);
                    setNewPath("");
                    setNewLabel("");
                  }}
                >
                  {t("cancel", { ns: "common" })}
                </button>
                <button
                  className="rounded px-2 py-1 text-[13px] transition disabled:opacity-50"
                  style={{ background: "var(--ui-btn-primary-bg)", color: "var(--ui-btn-primary-text)" }}
                  disabled={adding}
                  onClick={() => void addTaskspace(newPath, newLabel)}
                >
{adding ? t("panel.adding") : t("panel.confirmAdd")}
                </button>
              </div>
            </div>
          ) : null}
          {editingTaskspaceId ? (
            <div className="border-b border-border px-3 py-2">
              <input
                autoFocus
                value={editingLabel}
                onChange={(e) => setEditingLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitRenameTaskspace();
                  if (e.key === "Escape") {
                    setEditingTaskspaceId(null);
                    setEditingLabel("");
                  }
                }}
                placeholder={t("panel.displayNameOptional")}
                className="mb-2 w-full rounded border border-border bg-surface-hover px-2 py-1.5 text-[13px] text-text-primary outline-none focus:border-border-strong"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  className="rounded px-2 py-1 text-[13px] text-text-subtle hover:bg-surface-hover"
                  onClick={() => {
                    setEditingTaskspaceId(null);
                    setEditingLabel("");
                  }}
                >
                  {t("cancel", { ns: "common" })}
                </button>
                <button
                  className="rounded px-2 py-1 text-[13px] transition disabled:opacity-50"
                  style={{ background: "var(--ui-btn-primary-bg)", color: "var(--ui-btn-primary-text)" }}
                  disabled={!editingLabel.trim()}
                  onClick={() => void submitRenameTaskspace()}
                >
                  {t("panel.renameWorkspace")}
                </button>
              </div>
            </div>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {loading ||
          !workspaceLoadedOnce ||
          sidebarBootstrapping ||
          (!!defaultTaskspace && !defaultContentReady && !fileSearchQuery.trim()) ? (
            <div className="space-y-2 py-1">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-7 animate-pulse rounded-md bg-surface-hover" />
              ))}
            </div>
          ) : null}
          {showConversationEmpty ? (
            <div className="flex flex-col items-center justify-center gap-3 px-4 py-12 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-hover text-text-faint">
                <FilePlus className="h-7 w-7" strokeWidth={1.5} />
              </div>
              <div className="space-y-1">
                <div className="text-[14px] font-medium text-text-primary">{t("panel.sessionEmpty")}</div>
                <div className="text-[12px] leading-relaxed text-text-faint">
                  {t("panel.sessionEmptyHint")}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  className="rounded-lg border border-border bg-surface-hover px-3.5 py-1.5 text-[13px] text-text-primary transition-colors hover:bg-surface-card-strong"
                  onClick={() => void pickAndAttachFiles()}
                >
                  {t("panel.addFile")}
                </button>
                <button
                  type="button"
                  className="rounded-lg border border-border bg-surface-hover px-3.5 py-1.5 text-[13px] text-text-primary transition-colors hover:bg-surface-card-strong"
                  onClick={() => void pickAndAttachDirectory()}
                >
                  {t("panel.addFolder")}
                </button>
              </div>
            </div>
          ) : null}
          {!showConversationEmpty &&
          workspaceLoadedOnce &&
          !loading &&
          !sidebarBootstrapping &&
          !defaultTaskspace &&
          !getBrowseSessionId() ? (
            <div className="px-2 py-4 text-[13px] text-text-faint">
              {t("panel.needConversation")}
            </div>
          ) : null}
          {!showConversationEmpty && !loading && filteredFiles !== null ? (
            filteredFiles.length === 0 ? (
              <div className="text-[13px] text-text-faint">{t("panel.noMatch")}</div>
            ) : (
              filteredFiles.map(({ taskspaceId, file }) => {
                const ts = taskspaces.find((t) => t.id === taskspaceId);
                return (
                <div
                  key={`${taskspaceId}:${file.path}`}
                  className="flex min-w-0 items-center gap-1"
                  draggable
                  onDragStart={(e) =>
                    startWorkspaceEntryDrag(e, {
                      type: "file",
                      taskspaceId,
                      relPath: file.path,
                      label: file.name,
                    })
                  }
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!ts) return;
                    setCtxMenu({
                      kind: "entry",
                      anchorRect: contextMenuAnchorFromEvent(e),
                      taskspace: ts,
                      entry: file,
                    });
                  }}
                >
                  <button
                    className={`flex min-w-0 flex-1 items-center rounded px-1 py-1 text-left text-[13px] transition hover:bg-surface-hover ${
                      selectedFilePath === file.path ? "text-text-strong" : "text-text-subtle"
                    }`}
                    title={file.path}
                    onClick={() => void openFile(taskspaceId, file.path)}
                  >
                    <WorkspaceFileRowLabel
                      name={file.name}
                      extra={<span className="min-w-0 truncate text-[11px] text-text-faint">{file.path}</span>}
                    />
                  </button>
                  <button
                    className="rounded px-1.5 py-0.5 text-xs text-text-faint transition hover:bg-surface-hover hover:text-text-muted"
                    onClick={() => onPickFileForReference?.(taskspaceId, file.path)}
                    title={t("panel.quoteToInput")}
                  >
                    @
                  </button>
                </div>
              );
              })
            )
          ) : null}
          {!showConversationEmpty && !loading && filteredFiles === null && listViewFiles ? (
            listViewFiles.length === 0 ? (
              <div className="px-1 py-2 text-[13px] text-text-faint">{t("panel.dirEmpty")}</div>
            ) : (
              listViewFiles.map(({ taskspaceId, file }) => (
                <div key={`${taskspaceId}:${file.path}`} className="flex min-w-0 items-center gap-1">
                  <button
                    className={`flex min-w-0 flex-1 items-center rounded px-1 py-1 text-left text-[13px] transition hover:bg-surface-hover ${
                      selectedFilePath === file.path ? "text-text-strong" : "text-text-subtle"
                    }`}
                    title={file.path}
                    onClick={() => void openFile(taskspaceId, file.path)}
                  >
                    <WorkspaceFileRowLabel name={file.name} />
                  </button>
                  <button
                    className="rounded px-1.5 py-0.5 text-xs text-text-faint transition hover:bg-surface-hover hover:text-text-muted"
                    onClick={() => onPickFileForReference?.(taskspaceId, file.path)}
                    title={t("panel.quoteToInput")}
                  >
                    @
                  </button>
                </div>
              ))
            )
          ) : null}
          {!showConversationEmpty &&
          !loading &&
          !sidebarBootstrapping &&
          filteredFiles === null &&
          !listViewFiles &&
          defaultTaskspace &&
          defaultContentReady
            ? renderDir("default", ".", 0)
            : null}
        </div>
      </div>

      {!isSidebarEmbed && !hidePanelClose && terminalTabs.length > 0 ? (
        <>
          <div
            className="group relative min-h-[14px] shrink-0 cursor-row-resize px-2 py-2 touch-none"
            onMouseDown={startResizeTerminal}
            title={t("panel.resizeTerminal")}
          >
            <div className="pointer-events-none absolute left-0 right-0 top-1/2 h-px -translate-y-1/2 bg-[var(--border-strong)] transition-all duration-200 group-hover:h-[2px] group-hover:bg-[var(--ui-btn-primary-bg)]" />
          </div>

          <div className="flex min-h-0 shrink-0 flex-col border-t border-border" style={{ height: safeTerminalHeight }}>
            <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
              <span className="text-xs text-text-faint">{t("panel.terminal")}</span>
              <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
                {terminalTabs.map((tab) => (
                  <div key={tab.id} className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      className={`max-w-[120px] truncate rounded px-2 py-1 text-[13px] transition ${
                        tab.id === activeTerminalTabId
                          ? "bg-surface-hover text-text-strong"
                          : "text-text-subtle hover:bg-surface-hover"
                      }`}
                      onClick={() => setActivePaneTerminalTab(paneId, tab.id)}
                      title={tab.cwd}
                    >
                      {tab.label}
                    </button>
                    <button
                      type="button"
                      className="rounded px-1.5 py-0.5 text-xs text-text-faint hover:bg-surface-hover hover:text-rose-300"
                      onClick={() => removePaneTerminalTab(paneId, tab.id)}
                      title={t("panel.closeTerminal")}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="shrink-0 rounded bg-surface-hover px-2 py-1 text-[13px] text-text-muted hover:bg-surface-hover"
                onClick={addSameCwdTerminal}
                title={t("panel.newTerminalHere")}
              >
                +
              </button>
            </div>
            <div className="relative min-h-0 flex-1 bg-surface-card">
              {terminalTabs.map((tab) => {
                const isVisible = activeTab && tab.id === activeTab.id;
                return (
                  <div
                    key={tab.id}
                    className={`absolute inset-0 flex min-h-0 flex-col ${
                      isVisible ? "z-10" : "invisible pointer-events-none z-0"
                    }`}
                    aria-hidden={!isVisible}
                  >
                    <TerminalEmbed
                      tabId={tab.id}
                      cwd={tab.cwd}
                      shellOnly={tab.shellOnly}
                      ccBridgePty={tab.ccBridgePty}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </>
      ) : null}

      <ContextMenu
        open={!!ctxMenu}
        x={0}
        y={0}
        anchorRect={ctxMenu?.anchorRect}
        onClose={() => setCtxMenu(null)}
        items={
          ctxMenu
            ? ctxMenu.kind === "taskspace"
              ? [
                  {
                    label: t("panel.quoteToInput"),
                    onSelect: () =>
                      onPickDirectoryForReference?.({
                        taskspaceId: ctxMenu.taskspace.id,
                        relPath: ".",
                        label: taskspaceReferenceLabel(ctxMenu.taskspace),
                      }),
                  },
                  {
                    label: revealInFileManagerLabel,
                    onSelect: () => {
                      const rootPath = (ctxMenu.taskspace.path || "").trim();
                      if (!rootPath) {
                        setErrorText(t("panel.noDiskPath"));
                        return;
                      }
                      void revealInFileManager(rootPath);
                    },
                  },
                  {
                    label: t("panel.openTerminalHere"),
                    onSelect: () => openTerminalForPath(ctxMenu.taskspace.path, ctxMenu.taskspace.label),
                  },
                  {
                    label: t("panel.renameWorkspace"),
                    onSelect: () => startRenameTaskspace(ctxMenu.taskspace),
                  },
                  {
                    label: t("panel.removeWorkspace"),
                    danger: true,
                    onSelect: () => void removeTaskspace(ctxMenu.taskspace.id),
                  },
                ]
              : [
                  {
                    label: t("panel.quoteToInput"),
                    onSelect: () => {
                      if (ctxMenu.entry.type === "dir") {
                        onPickDirectoryForReference?.({
                          taskspaceId: ctxMenu.taskspace.id,
                          relPath: ctxMenu.entry.path,
                          label: ctxMenu.entry.name,
                        });
                        return;
                      }
                      onPickFileForReference?.(ctxMenu.taskspace.id, ctxMenu.entry.path);
                    },
                  },
                  {
                    label: revealInFileManagerLabel,
                    onSelect: () => {
                      const abs =
                        ctxMenu.entry.mount_mode === "reference" && ctxMenu.entry.source_path
                          ? ctxMenu.entry.source_path
                          : absoluteTaskspacePath(ctxMenu.taskspace.path, ctxMenu.entry.path);
                      void revealInFileManager(abs);
                    },
                  },
                  {
                    label: t("panel.openTerminalHere"),
                    onSelect: () => {
                      const cwd = terminalCwdForEntry(ctxMenu.taskspace, ctxMenu.entry);
                      openTerminalForPath(cwd, ctxMenu.entry.name);
                    },
                  },
                  ...(ctxMenu.entry.mount_mode === "copy"
                    ? [
                        {
                          label: t("panel.writebackTitle"),
                          onSelect: () => void applyCopyBack(ctxMenu.entry),
                        },
                      ]
                    : []),
                  ...(entryMountSwitch
                    ? [
                        { separator: true },
                        {
                          label: t(entryMountSwitch.labelKey),
                          danger: entryMountSwitch.next === "link",
                          onSelect: () =>
                            void changeEntryMountMode(ctxMenu.entry, entryMountSwitch.next),
                        },
                      ]
                    : []),
                ]
            : []
        }
      />

      {filePreview && previewAnchor ? (
        <WorkspaceFilePreview
          preview={filePreview}
          anchor={previewAnchor}
          copied={previewCopied}
          onCopy={handlePreviewCopy}
          onClose={() => {
            setFilePreview(null);
            setPreviewFocusLineRange(null);
          }}
          initialLineRange={previewFocusLineRange ?? undefined}
          onQuoteSnippet={onQuotePreviewSnippet}
          onOpenScratchSnippet={onOpenScratchSnippet}
          onRevealInFileManager={revealInFileManager}
          revealInFileManagerLabel={revealInFileManagerLabel}
          taskspaceRoot={previewTaskspaceRoot}
        />
      ) : null}

      {errorText ? (
        <div className="border-t border-border px-3 py-1.5 text-xs text-rose-300">{errorText}</div>
      ) : null}

      {pendingMountSources ? (
        <MountModeDialog
          sources={pendingMountSources}
          mode={pendingMountMode}
          adding={adding}
          onModeChange={setPendingMountMode}
          onCancel={() => setPendingMountSources(null)}
          onConfirm={() => void confirmMountModeAndAttach()}
        />
      ) : null}

      {viewMenuOpen && viewMenuPos
        ? createPortal(
            <div
              data-workspace-view-menu
              className="fixed z-[240] w-[160px] rounded-xl border border-border bg-surface-base p-1 shadow-2xl"
              style={{ left: viewMenuPos.left, top: viewMenuPos.top }}
              onClick={(e) => e.stopPropagation()}
            >
              {(
                [
                  { id: "list" as const, label: t("panel.listView"), icon: List },
                  { id: "tree" as const, label: t("panel.treeView"), icon: ListTree },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = viewMode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-text-primary hover:bg-surface-hover"
                    onClick={() => {
                      setViewMode(item.id);
                      setViewMenuOpen(false);
                    }}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 text-text-faint" strokeWidth={1.75} />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {active ? <Check className="h-3.5 w-3.5 shrink-0 text-text-strong" strokeWidth={2} /> : null}
                  </button>
                );
              })}
            </div>,
            document.body
          )
        : null}

      {moreMenuOpen && moreMenuPos
        ? createPortal(
            <div
              data-workspace-more-menu
              className="fixed z-[240] w-[180px] rounded-xl border border-border bg-surface-base p-1 shadow-2xl"
              style={{ left: moreMenuPos.left, top: moreMenuPos.top }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-text-primary hover:bg-surface-hover"
                onClick={() => void pickAndAttachFiles()}
              >
                <FilePlus className="h-3.5 w-3.5 shrink-0 text-text-faint" strokeWidth={1.75} />
                <span>{t("panel.addFile")}</span>
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-text-primary hover:bg-surface-hover"
                onClick={() => void pickAndAttachDirectory()}
              >
                <FolderPlus className="h-3.5 w-3.5 shrink-0 text-text-faint" strokeWidth={1.75} />
                <span>{t("panel.addFolder")}</span>
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-text-primary hover:bg-surface-hover"
                onClick={() => {
                  setMoreMenuOpen(false);
                  setErrorText("");
                  void refreshListAndActiveTaskspace();
                }}
              >
                <RefreshCw className="h-3.5 w-3.5 shrink-0 text-text-faint" strokeWidth={1.75} />
                <span>{t("panel.refresh")}</span>
              </button>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
