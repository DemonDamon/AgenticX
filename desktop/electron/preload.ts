import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { TeamFlowShareInput, TeamWorkspaceCommandInput } from "./collab-room-client";

type NearBrowserActPayload = {
  request_id: string;
  session_id: string;
  action: string;
  url?: unknown;
  index?: unknown;
  text?: unknown;
  key?: unknown;
  submit?: unknown;
  query?: unknown;
};

type NearBrowserActResult = {
  ok: boolean;
  request_id?: string;
  session_id?: string;
  error?: string;
  hint?: string;
  url?: string;
  title?: string;
  elements?: unknown;
  path?: string;
  text?: string;
};

function parseArgvFlag(prefix: string, fallback: string): string {
  for (const arg of process.argv) {
    if (arg.startsWith(prefix)) {
      try {
        return decodeURIComponent(arg.slice(prefix.length));
      } catch {
        return arg.slice(prefix.length);
      }
    }
  }
  return fallback;
}

const injectedBackendScope = parseArgvFlag("--agx-backend-scope=", "local");
const injectedConnectionMode =
  parseArgvFlag("--agx-connection-mode=", "local") === "remote" ? "remote" : "local";

/** Live query from main process (argv injection can be stale if window opened early). */
function queryBackendScopeSync(): string {
  try {
    const v = ipcRenderer.sendSync("agx-query-backend-scope") as unknown;
    if (typeof v === "string" && v.trim()) return v.trim();
  } catch {
    // fall through
  }
  return injectedBackendScope;
}

function queryConnectionModeSync(): "local" | "remote" {
  try {
    const v = ipcRenderer.sendSync("agx-query-connection-mode") as unknown;
    if (v === "remote" || v === "local") return v;
  } catch {
    // fall through
  }
  return injectedConnectionMode;
}

async function desktopApiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    const base = (await ipcRenderer.invoke("get-api-base")) as string;
    const token = (await ipcRenderer.invoke("get-api-auth-token")) as string;
    const resp = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        "x-agx-desktop-token": token,
        ...(init?.headers ?? {}),
      },
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` } as T;
    }
    return (await resp.json()) as T;
  } catch (error) {
    return { ok: false, error: String(error) } as T;
  }
}

contextBridge.exposeInMainWorld("agenticxDesktop", {
  version: "0.7.0",
  getApiBase: async (): Promise<string> => ipcRenderer.invoke("get-api-base"),
  getAgxHomeDir: async (): Promise<{
    ok: boolean;
    resolved?: string;
    defaultDir?: string;
    envOverride?: boolean;
    restartRequired?: boolean;
    error?: string;
  }> => ipcRenderer.invoke("get-agx-home-dir"),
  pickAgxHomeDir: async (): Promise<{ ok: boolean; path?: string; cancelled?: boolean; error?: string }> =>
    ipcRenderer.invoke("pick-agx-home-dir"),
  setAgxHomeDir: async (
    dataDir: string,
  ): Promise<{ ok: boolean; resolved?: string; restartRequired?: boolean; error?: string }> =>
    ipcRenderer.invoke("set-agx-home-dir", dataDir),
  waitForStudio: async (timeoutMs?: number): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke("wait-for-studio", timeoutMs),
  enterpriseSyncCapabilities: async (): Promise<{ ok: boolean; skipped?: boolean }> =>
    ipcRenderer.invoke("enterprise-sync-capabilities"),
  collabRoomList: async () => ipcRenderer.invoke("collab-room-list"),
  listTeamFlowShares: async () => ipcRenderer.invoke("team-flow-shares-list"),
  shareTeamFlow: async (input: TeamFlowShareInput) => ipcRenderer.invoke("team-flow-share", input),
  teamWorkspaceCommand: async (input: TeamWorkspaceCommandInput) =>
    ipcRenderer.invoke("team-workspace-command", input),
  collabRoomGet: async (roomId: string) => ipcRenderer.invoke("collab-room-get", roomId),
  collabRoomMessages: async (roomId: string, opts?: { afterSeq?: number; limit?: number }) =>
    ipcRenderer.invoke("collab-room-messages", roomId, opts),
  collabRoomSend: async (roomId: string, content: string, clientMsgId?: string) =>
    ipcRenderer.invoke("collab-room-send", roomId, content, clientMsgId),
  collabOutboxList: async (roomId: string) => ipcRenderer.invoke("collab-outbox-list", roomId),
  collabRoomWatch: async (roomId: string) => ipcRenderer.invoke("collab-room-watch", roomId),
  collabRoomUnwatch: async (roomId: string) => ipcRenderer.invoke("collab-room-unwatch", roomId),
  localSpacesList: async () => ipcRenderer.invoke("local-spaces-list"),
  localSpacesCreate: async (payload: { path: string; name?: string }) =>
    ipcRenderer.invoke("local-spaces-create", payload),
  localSpacesRemove: async (payload: { id: string }) => ipcRenderer.invoke("local-spaces-remove", payload),
  localSpacesAssign: async (payload: { sessionId: string; spaceId: string }) =>
    ipcRenderer.invoke("local-spaces-assign", payload),
  collabProjectList: async () => ipcRenderer.invoke("collab-project-list"),
  collabProjectCreate: async (input: {
    name: string;
    instructions?: string;
    settings?: { connectors: string[]; experts: string[]; skills: string[] };
    member_user_ids?: { user_id: string; display_name: string }[];
  }) => ipcRenderer.invoke("collab-project-create", input),
  collabProjectGet: async (projectId: string) => ipcRenderer.invoke("collab-project-get", projectId),
  collabProjectAddMember: async (projectId: string, input: { user_id: string; display_name: string }) =>
    ipcRenderer.invoke("collab-project-add-member", projectId, input),
  collabProjectOpenDirect: async (
    projectId: string,
    input: { peer_user_id: string; peer_display_name: string },
  ) => ipcRenderer.invoke("collab-project-open-direct", projectId, input),
  collabRoomCreateSub: async (
    parentRoomId: string,
    input: {
      title: string;
      member_user_ids: { user_id: string; display_name: string }[];
      agent_ids?: string[];
      seed_message_ids?: string[];
    },
  ) => ipcRenderer.invoke("collab-room-create-sub", parentRoomId, input),
  collabRoomMerge: async (
    roomId: string,
    input: {
      target_room_id: string;
      mode: "all" | "selected" | "summary";
      message_ids?: string[];
      summary_text?: string;
    },
  ) => ipcRenderer.invoke("collab-room-merge", roomId, input),
  collabRoomApproveMerge: async (roomId: string, seq: number) =>
    ipcRenderer.invoke("collab-room-approve-merge", roomId, seq),
  collabRoomSummarize: async (roomId: string, input?: { message_ids?: string[] }) =>
    ipcRenderer.invoke("collab-room-summarize", roomId, input),
  collabDirectorySearch: async (q: string) => ipcRenderer.invoke("collab-directory-search", q),
  desktopShareCreate: async (payload: {
    granteeId: string;
    allowDownload?: boolean;
    title?: string;
    desktopSourceSessionId?: string;
    granteeDisplayName?: string;
    messages: Array<{ role: "user" | "assistant"; content: string; created_at?: string }>;
    artifactWorkspacePaths?: string[];
    artifactSinceMs?: number;
  }) => ipcRenderer.invoke("desktop-share-create", payload),
  desktopShareRevoke: async (shareId: string) => ipcRenderer.invoke("desktop-share-revoke", shareId),
  desktopShareList: async (sessionId: string) => ipcRenderer.invoke("desktop-share-list", sessionId),
  onCollabRoomEvent: (cb: (payload: { roomId: string; event: { type: string; [k: string]: unknown } }) => void) => {
    const listener = (_e: unknown, payload: never) => cb(payload);
    ipcRenderer.on("collab-room-event", listener as never);
    return () => ipcRenderer.removeListener("collab-room-event", listener as never);
  },
  getApiAuthToken: async (): Promise<string> => ipcRenderer.invoke("get-api-auth-token"),
  platform: async (): Promise<string> => ipcRenderer.invoke("get-platform"),
  getSystemLocale: async (): Promise<string> => ipcRenderer.invoke("get-system-locale"),
  syncTitleBarOverlay: async (theme: "dark" | "light" | "dim") =>
    ipcRenderer.invoke("sync-title-bar-overlay", theme) as Promise<{ ok: boolean; skipped?: boolean; error?: string }>,
  getConnectionMode: async (): Promise<"local" | "remote"> => ipcRenderer.invoke("get-connection-mode"),
  getBackendScopeSync: (): string => queryBackendScopeSync(),
  getConnectionModeSync: (): "local" | "remote" => queryConnectionModeSync(),
  onConnectionModeChanged: (callback: () => void): (() => void) => {
    const handler = () => callback();
    ipcRenderer.on("agx-connection-mode-changed", handler);
    return () => ipcRenderer.removeListener("agx-connection-mode-changed", handler);
  },
  onStudioReady: (callback: () => void): (() => void) => {
    const handler = () => callback();
    ipcRenderer.on("agx-studio-ready", handler);
    return () => ipcRenderer.removeListener("agx-studio-ready", handler);
  },
  appRelaunch: async (): Promise<{ ok: boolean }> => ipcRenderer.invoke("app-relaunch"),
  focusModeEnter: async (): Promise<{ ok: boolean; alreadyActive?: boolean; error?: string }> =>
    ipcRenderer.invoke("focus-mode-enter"),
  focusModeExit: async (): Promise<{ ok: boolean; alreadyInactive?: boolean; error?: string }> =>
    ipcRenderer.invoke("focus-mode-exit"),
  toggleWindowZoom: async (): Promise<{ ok: boolean; maximized?: boolean }> =>
    ipcRenderer.invoke("window-toggle-zoom"),
  windowDragStart: async (): Promise<{ ok: boolean }> => ipcRenderer.invoke("window-drag-start"),
  windowDragEnd: async (): Promise<{ ok: boolean }> => ipcRenderer.invoke("window-drag-end"),
  loadRemoteServer: async () =>
    ipcRenderer.invoke("load-remote-server") as Promise<{ enabled: boolean; url: string; token: string }>,
  saveRemoteServer: async (payload: { enabled: boolean; url: string; token: string }) =>
    ipcRenderer.invoke("save-remote-server", payload),
  testRemoteServer: async (payload: { url: string; token: string }) =>
    ipcRenderer.invoke("test-remote-server", payload),
  loadGatewayIm: async () =>
    ipcRenderer.invoke("load-gateway-im") as Promise<{
      enabled: boolean;
      url: string;
      deviceId: string;
      token: string;
      studioBaseUrl: string;
    }>,
  saveGatewayIm: async (payload: {
    enabled: boolean;
    url: string;
    deviceId: string;
    token: string;
    studioBaseUrl: string;
  }) => ipcRenderer.invoke("save-gateway-im", payload),
  loadFeishuConfig: async () =>
    ipcRenderer.invoke("load-feishu-config") as Promise<{
      enabled: boolean;
      appId: string;
      appSecret: string;
    }>,
  saveFeishuConfig: async (payload: {
    enabled: boolean;
    appId: string;
    appSecret: string;
  }) => ipcRenderer.invoke("save-feishu-config", payload),
  loadGatewayAdapters: async () =>
    ipcRenderer.invoke("load-gateway-adapters") as Promise<import("./gateway-adapter-config").GatewayAdapterForm>,
  saveGatewayAdapters: async (payload: import("./gateway-adapter-config").GatewayAdapterForm) =>
    ipcRenderer.invoke("save-gateway-adapters", payload),
  loadFeishuBinding: async () =>
    ipcRenderer.invoke("load-feishu-binding") as Promise<{ ok: boolean; bindings: Record<string, unknown> }>,
  saveFeishuDesktopBinding: async (payload: {
    sessionId: string | null;
    avatarId?: string | null;
    avatarName?: string | null;
    provider?: string | null;
    model?: string | null;
  }) => ipcRenderer.invoke("save-feishu-desktop-binding", payload),

  loadWechatBinding: async () =>
    ipcRenderer.invoke("load-wechat-binding") as Promise<{ ok: boolean; bindings: Record<string, unknown> }>,
  saveWechatDesktopBinding: async (payload: {
    sessionId: string | null;
    avatarId?: string | null;
    avatarName?: string | null;
    provider?: string | null;
    model?: string | null;
  }) => ipcRenderer.invoke("save-wechat-desktop-binding", payload),

  wechatSidecarStart: async () =>
    ipcRenderer.invoke("wechat-sidecar-start") as Promise<{ ok: boolean; port: number }>,
  wechatSidecarStop: async () =>
    ipcRenderer.invoke("wechat-sidecar-stop") as Promise<{ ok: boolean }>,
  wechatSidecarPort: async () =>
    ipcRenderer.invoke("wechat-sidecar-port") as Promise<{ port: number; running: boolean }>,
  wechatClearCredentials: async () =>
    ipcRenderer.invoke("wechat-clear-credentials") as Promise<{ ok: boolean }>,

  /** 连接器网关（内置 sidecar）：确保已启动并返回端口与 runtime token（写入 mcp.json 用）。 */
  connectorRuntimeEnsure: async () =>
    ipcRenderer.invoke("connector-runtime-ensure") as Promise<
      { ok: true; port: number; runtimeToken: string } | { ok: false; error: string }
    >,
  connectorRuntimeStatus: async () =>
    ipcRenderer.invoke("connector-runtime-status") as Promise<{ running: boolean; port: number }>,
  /** 管理面代理（admin token 只留主进程）。 */
  connectorRuntimeAdmin: async (payload: { method: string; path: string; body?: unknown }) =>
    ipcRenderer.invoke("connector-runtime-admin", payload) as Promise<{
      ok: boolean;
      status: number;
      body?: unknown;
      error?: string;
    }>,

  onOpenSettings: (cb: () => void): void => {
    ipcRenderer.on("open-settings", () => cb());
  },
  onSkillsChanged: (cb: () => void): (() => void) => {
    const handler = () => cb();
    ipcRenderer.on("skills-changed", handler);
    return () => ipcRenderer.removeListener("skills-changed", handler);
  },
  onAutomationTaskProgress: (
    cb: (payload: {
      taskId: string;
      taskName: string;
      trigger: "schedule" | "manual";
      phase: "queued" | "running" | "success" | "error";
      sessionId?: string;
      message?: string;
      ts: number;
    }) => void
  ): (() => void) => {
    const handler = (
      _event: unknown,
      payload: {
        taskId: string;
        taskName: string;
        trigger: "schedule" | "manual";
        phase: "queued" | "running" | "success" | "error";
        sessionId?: string;
        message?: string;
        ts: number;
      }
    ) => cb(payload);
    ipcRenderer.on("automation-task-progress", handler);
    return () => ipcRenderer.removeListener("automation-task-progress", handler);
  },

  diagnoseBackendDeps: async () => ipcRenderer.invoke("diagnose-backend-deps"),
  repairBackendDeps: async () => ipcRenderer.invoke("repair-backend-deps"),
  onBackendDepsProgress: (
    cb: (payload: { phase: string; line?: string; pct?: number }) => void,
  ) => {
    const handler = (
      _e: unknown,
      payload: { phase: string; line?: string; pct?: number },
    ) => cb(payload);
    ipcRenderer.on("backend-deps-progress", handler);
    return () => ipcRenderer.removeListener("backend-deps-progress", handler);
  },

  listAvatars: async () => ipcRenderer.invoke("list-avatars"),
  createAvatar: async (payload: {
    name: string;
    role?: string;
    avatar_url?: string;
    system_prompt?: string;
    description?: string;
    tags?: string[];
    created_by?: string;
    tools_enabled?: Record<string, boolean>;
    skills_enabled?: Record<string, boolean> | null;
    resident_skills?: string[];
    default_provider?: string;
    default_model?: string;
    workspace_dir?: string;
    portrait_style?: string;
  }) =>
    ipcRenderer.invoke("create-avatar", payload),
  updateAvatar: async (payload: {
    id: string;
    name?: string;
    role?: string;
    avatar_url?: string;
    pinned?: boolean;
    system_prompt?: string;
    description?: string;
    tags?: string[];
    tools_enabled?: Record<string, boolean>;
    skills_enabled?: Record<string, boolean> | null;
    resident_skills?: string[];
    brains_enabled?: "*" | string[] | null;
    default_provider?: string;
    default_model?: string;
    color?: string;
    portrait_style?: string;
  }) =>
    ipcRenderer.invoke("update-avatar", payload),
  deleteAvatar: async (id: string) => ipcRenderer.invoke("delete-avatar", id),
  getToolsStatus: async () => ipcRenderer.invoke("get-tools-status"),
  getToolsRegistry: async () => ipcRenderer.invoke("get-tools-registry"),
  getToolsPolicy: async () => ipcRenderer.invoke("get-tools-policy"),
  saveToolsPolicy: async (payload: {
    tools_enabled: Record<string, boolean>;
    tools_options?: Record<string, unknown>;
  }) => ipcRenderer.invoke("save-tools-policy", payload),
  installTool: async (payload: { requestId: string; toolId: string }) =>
    ipcRenderer.invoke("install-tool", payload),
  onToolInstallProgress: (cb: (payload: {
    requestId: string;
    tool_id: string;
    phase: string;
    percent: number;
    message: string;
    installed?: boolean;
    version?: string;
    install_command?: string;
  }) => void): (() => void) => {
    const handler = (_event: unknown, payload: {
      requestId: string;
      tool_id: string;
      phase: string;
      percent: number;
      message: string;
      installed?: boolean;
      version?: string;
      install_command?: string;
    }) => cb(payload);
    ipcRenderer.on("tool-install-progress", handler);
    return () => ipcRenderer.removeListener("tool-install-progress", handler);
  },

  listSessions: async (avatarId?: string) => ipcRenderer.invoke("list-sessions", avatarId),
  getSessionLoopReview: async (sessionId: string, refresh?: boolean) =>
    ipcRenderer.invoke("get-session-loop-review", sessionId, refresh),
  interruptSession: async (sessionId: string) => ipcRenderer.invoke("interrupt-session", sessionId),
  loadRuntimeConfig: async () => ipcRenderer.invoke("load-runtime-config"),
  saveRuntimeConfig: async (payload: {
    max_tool_rounds?: number;
    max_taskspaces?: number;
    auto_resume_on_exhaustion?: boolean;
    max_auto_resumes?: number;
    tool_search_mode?: "off" | "auto" | "always";
    tool_search_auto_schema_token_threshold?: number;
    tool_search_threshold_strategy?: "adaptive" | "manual";
    tool_search_context_budget_ratio?: number;
    ops_tools_enabled?: boolean;
  }) =>
    ipcRenderer.invoke("save-runtime-config", payload),
  searchSessions: async (payload: { q: string; avatarId?: string }) => {
    const params = new URLSearchParams();
    params.set("q", (payload.q || "").trim());
    if (payload.avatarId) params.set("avatar_id", payload.avatarId);
    return desktopApiFetch<{ ok: boolean; hits?: Array<{ session_id: string; snippet: string }>; error?: string }>(
      `/api/sessions/search?${params.toString()}`
    );
  },
  createSession: async (payload: {
    avatar_id?: string;
    name?: string;
    inherit_from_session_id?: string;
    session_mode?: "code_dev" | "daily_office";
    provider?: string;
    model?: string;
  }) =>
    ipcRenderer.invoke("create-session", payload),
  renameSession: async (payload: { sessionId: string; name: string }) =>
    ipcRenderer.invoke("rename-session", payload),
  deleteSession: async (sessionId: string) =>
    ipcRenderer.invoke("delete-session", sessionId),
  deleteSessionsBatch: async (sessionIds: string[]) =>
    ipcRenderer.invoke("delete-sessions-batch", sessionIds),
  pinSession: async (payload: { sessionId: string; pinned: boolean }) =>
    ipcRenderer.invoke("pin-session", payload),
  setSessionModel: async (payload: { sessionId: string; provider: string; model: string }) =>
    ipcRenderer.invoke("set-session-model", payload),
  setSessionHarness: async (payload: {
    sessionId: string;
    harnessId: string | null;
    options?: Record<string, unknown>;
  }) => ipcRenderer.invoke("set-session-harness", payload),
  switchSessionHarness: async (payload: {
    sessionId: string;
    harnessId: string;
    strategy?: string;
    manualContext?: string;
  }) => ipcRenderer.invoke("switch-session-harness", payload),
  loadLayout: async () => ipcRenderer.invoke("layout-get"),
  saveUiPrefs: async (payload: { theme?: "dark" | "light" | "dim"; locale?: "zh" | "en" }) =>
    ipcRenderer.invoke("ui-prefs-set", payload) as Promise<{ ok: boolean; error?: string }>,
  saveLayout: async (payload: {
    panes?: Array<{
      id: string;
      avatarId: string | null;
      sessionId: string;
      modelProvider: string;
      modelName: string;
    }>;
    activePaneId?: string;
  }) => ipcRenderer.invoke("layout-set", payload),
  forkSession: async (payload: { sessionId: string }) =>
    ipcRenderer.invoke("fork-session", payload),
  continueFromMessage: async (payload: { sessionId: string; messageId: string }) =>
    ipcRenderer.invoke("continue-from-message", payload),
  archiveSessions: async (payload: { sessionId: string; avatarId?: string | null }) =>
    ipcRenderer.invoke("archive-sessions", payload),
  listTaskspaces: async (sessionId: string) =>
    desktopApiFetch(`/api/taskspace/workspaces?session_id=${encodeURIComponent(sessionId)}`),
  addTaskspace: async (payload: { sessionId: string; path?: string; label?: string }) =>
    desktopApiFetch("/api/taskspace/workspaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: payload.sessionId,
        path: payload.path,
        label: payload.label,
      }),
    }),
  removeTaskspace: async (payload: { sessionId: string; taskspaceId: string }) =>
    desktopApiFetch("/api/taskspace/workspaces", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: payload.sessionId,
        taskspace_id: payload.taskspaceId,
      }),
    }),
  renameTaskspace: async (payload: { sessionId: string; taskspaceId: string; label: string }) =>
    desktopApiFetch("/api/taskspace/workspaces", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: payload.sessionId,
        taskspace_id: payload.taskspaceId,
        label: payload.label,
      }),
    }),
  chooseDirectory: async () => ipcRenderer.invoke("choose-directory"),
  chooseFiles: async (options?: { filters?: { name: string; extensions: string[] }[] }) =>
    ipcRenderer.invoke("choose-files", options),
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  listTaskspaceFiles: async (payload: { sessionId: string; taskspaceId: string; path?: string }) =>
    desktopApiFetch(
      `/api/taskspace/files?session_id=${encodeURIComponent(payload.sessionId)}&taskspace_id=${encodeURIComponent(payload.taskspaceId)}&path=${encodeURIComponent(payload.path || ".")}`
    ),
  readTaskspaceFile: async (payload: { sessionId: string; taskspaceId: string; path: string }) =>
    desktopApiFetch(
      `/api/taskspace/file?session_id=${encodeURIComponent(payload.sessionId)}&taskspace_id=${encodeURIComponent(payload.taskspaceId)}&path=${encodeURIComponent(payload.path)}`
    ),
  loadSessionMessages: async (sessionId: string) =>
    ipcRenderer.invoke("load-session-messages", sessionId),
  loadSessionMessagesPage: async (
    sessionId: string,
    options: { tailRounds?: number; tailLimit?: number; beforeIndex?: number; limit?: number } = {}
  ) => ipcRenderer.invoke("load-session-messages-page", sessionId, options),
  forkAvatar: async (payload: { sessionId: string; name: string; role?: string }) =>
    ipcRenderer.invoke("fork-avatar", payload),
  generateAvatar: async (payload: { description: string }) =>
    ipcRenderer.invoke("generate-avatar", payload),

  listGroups: async () => ipcRenderer.invoke("list-groups"),
  createGroup: async (payload: { name: string; avatar_ids: string[]; routing?: string }) =>
    ipcRenderer.invoke("create-group", payload),
  updateGroup: async (payload: { id: string; name?: string; avatar_ids?: string[]; routing?: string }) =>
    ipcRenderer.invoke("update-group", payload),
  deleteGroup: async (id: string) => ipcRenderer.invoke("delete-group", id),

  loadConfig: async () => ipcRenderer.invoke("load-config"),
  loadWorkspaceConfig: async () => ipcRenderer.invoke("load-workspace-config"),
  saveWorkspaceConfig: async (payload: { workspaceDir: string }) =>
    ipcRenderer.invoke("save-workspace-config", payload),
  loadMetaSoul: async () => ipcRenderer.invoke("load-meta-soul"),
  saveMetaSoul: async (payload: { content: string }) => ipcRenderer.invoke("save-meta-soul", payload),
  loadMetaIdentity: async () => ipcRenderer.invoke("load-meta-identity"),
  saveMetaIdentity: async (payload: { content: string }) => ipcRenderer.invoke("save-meta-identity", payload),
  aiAssistComplete: async (payload: {
    systemPrompt: string;
    userPrompt: string;
    provider?: string;
    apiKey?: string;
    baseUrl?: string;
    model?: string;
  }) => ipcRenderer.invoke("ai-assist-complete", payload),
  listMetaWorkspaceHistory: async (payload: { kind: "identity" | "soul" }) =>
    ipcRenderer.invoke("list-meta-workspace-history", payload),
  restoreMetaWorkspaceHistory: async (payload: { kind: "identity" | "soul"; id: string }) =>
    ipcRenderer.invoke("restore-meta-workspace-history", payload),
  openMetaWorkspaceFile: async (payload: { kind: "identity" | "soul" }) =>
    ipcRenderer.invoke("open-meta-workspace-file", payload),
  loadUserMd: async () => ipcRenderer.invoke("load-user-md"),
  saveUserMd: async (payload: { content: string }) => ipcRenderer.invoke("save-user-md", payload),
  loadAvatarSoul: async (payload: { avatarId: string }) => ipcRenderer.invoke("load-avatar-soul", payload),
  saveAvatarSoul: async (payload: { avatarId: string; content: string }) =>
    ipcRenderer.invoke("save-avatar-soul", payload),
  loadComputerUseConfig: async () => ipcRenderer.invoke("load-computer-use-config"),
  saveComputerUseConfig: async (payload: { enabled: boolean }) =>
    ipcRenderer.invoke("save-computer-use-config", payload),
  loadBrowserControlConfig: async () => ipcRenderer.invoke("load-browser-control-config"),
  saveBrowserControlConfig: async (payload: { enabled: boolean }) =>
    ipcRenderer.invoke("save-browser-control-config", payload),
  loadCodeIndexConfig: async () => ipcRenderer.invoke("load-code-index-config"),
  saveCodeIndexConfig: async (payload: Record<string, unknown>) =>
    ipcRenderer.invoke("save-code-index-config", payload),
  openCodeIndexModelCache: async () => ipcRenderer.invoke("open-code-index-model-cache"),
  loadTrinityConfig: async () => ipcRenderer.invoke("load-trinity-config"),
  saveTrinityConfig: async (payload: {
    skill_protocol: boolean;
    session_summary: boolean;
    learning_enabled: boolean;
    skill_manage_enabled: boolean;
    learning_nudge_interval: number;
    learning_min_tool_calls: number;
  }) => ipcRenderer.invoke("save-trinity-config", payload),
  loadTurnArchiveConfig: async () => ipcRenderer.invoke("load-turn-archive-config"),
  saveTurnArchiveConfig: async (payload: {
    enabled: boolean;
    min_chunk_chars: number;
    max_chunks_per_turn: number;
    recall_turns_limit: number;
    halflife_days: number;
  }) => ipcRenderer.invoke("save-turn-archive-config", payload),
  loadAutomationConfig: async () => ipcRenderer.invoke("load-automation-config"),
  saveAutomationConfig: async (payload: {
    prevent_sleep?: boolean;
    open_at_login?: boolean;
    desktop_notify?: boolean;
    desktop_sound?: boolean;
    notify_bootstrapped?: boolean;
  }) => ipcRenderer.invoke("save-automation-config", payload),
  notifyTaskComplete: async (payload: {
    title: string;
    body: string;
    paneId?: string;
    sessionId?: string;
    showBanner: boolean;
    playSound: boolean;
  }) => ipcRenderer.invoke("notify-task-complete", payload),
  onDesktopNotifyActivate: (cb: (payload: { paneId?: string; sessionId?: string }) => void) => {
    const listener = (_e: unknown, payload: { paneId?: string; sessionId?: string }) => cb(payload);
    ipcRenderer.on("desktop-notify:activate", listener);
    return () => ipcRenderer.removeListener("desktop-notify:activate", listener);
  },
  writeWorkspacePerfLog: async (payload: unknown) =>
    ipcRenderer.invoke("workspace-perf-log", payload) as Promise<{ ok: boolean; path?: string }>,
  confirmDialog: async (payload: {
    title?: string;
    message: string;
    detail?: string;
    confirmText?: string;
    cancelText?: string;
    destructive?: boolean;
  }) =>
    ipcRenderer.invoke("confirm-dialog", payload) as Promise<{
      ok: boolean;
      confirmed: boolean;
      error?: string;
    }>,
  exportMessagesPdf: async (payload: { html: string; defaultFileName?: string }) =>
    ipcRenderer.invoke("export-messages-pdf", payload) as Promise<{
      ok: boolean;
      canceled?: boolean;
      path?: string;
      error?: string;
    }>,
  loadAutomationTasks: async () =>
    ipcRenderer.invoke("load-automation-tasks") as Promise<{
      ok: boolean;
      tasks: Array<Record<string, unknown>>;
      error?: string;
    }>,
  saveAutomationTask: async (task: Record<string, unknown>) =>
    ipcRenderer.invoke("save-automation-task", task) as Promise<{ ok: boolean; error?: string }>,
  deleteAutomationTask: async (
    taskIdOrOpts: string | { taskId: string; removeCrontaskDir?: boolean },
  ) =>
    ipcRenderer.invoke("delete-automation-task", taskIdOrOpts) as Promise<{
      ok: boolean;
      error?: string;
    }>,
  automationCrontaskDirInfo: async (taskId: string) =>
    ipcRenderer.invoke("automation-crontask-dir-info", taskId) as Promise<{
      ok: boolean;
      path: string;
      exists: boolean;
    }>,
  cancelAutomationTaskRun: async (taskId: string) =>
    ipcRenderer.invoke("cancel-automation-task-run", taskId) as Promise<{ ok: boolean; error?: string }>,
  readAutomationTaskLog: async (payload: string | { taskId: string; tail?: number }) =>
    ipcRenderer.invoke("read-automation-task-log", payload) as Promise<{
      ok: boolean;
      error?: string;
      path: string;
      lines: string[];
      truncated?: boolean;
      empty?: boolean;
    }>,
  runAutomationTaskNow: async (payload: string | { taskId: string; sessionId?: string }) =>
    ipcRenderer.invoke("run-automation-task-now", payload) as Promise<{ ok: boolean; error?: string }>,
  loadSkillInstallPolicy: async () => ipcRenderer.invoke("load-skill-install-policy"),
  saveSkillInstallPolicy: async (payload: { non_high_risk_auto_install: boolean }) =>
    ipcRenderer.invoke("save-skill-install-policy", payload),
  loadEmailConfig: async () => ipcRenderer.invoke("load-email-config"),
  loadMcpStatus: async (sessionId: string) => ipcRenderer.invoke("load-mcp-status", sessionId),
  importMcpConfig: async (payload: { sessionId: string; sourcePath: string }) =>
    ipcRenderer.invoke("import-mcp-config", payload),
  getMcpSettings: async () => ipcRenderer.invoke("get-mcp-settings"),
  putMcpSettings: async (payload: {
    extraSearchPaths: string[];
    disabledTools?: Record<string, string[]>;
    skipDefaultNames?: string[];
  }) =>
    ipcRenderer.invoke("put-mcp-settings", payload),
  mcpDiscover: async () => ipcRenderer.invoke("mcp-discover"),
  mcpGetRaw: async (payload?: { path?: string }) => ipcRenderer.invoke("mcp-get-raw", payload),
  mcpPutRaw: async (payload: { path: string; text: string }) => ipcRenderer.invoke("mcp-put-raw", payload),
  mcpGatewayRegistry: async (payload: { baseUrl: string; token: string }) =>
    ipcRenderer.invoke("mcp-gateway-registry", payload),
  mcpMarketplaceList: async (payload?: {
    category?: string;
    search?: string;
    page?: number;
    pageSize?: number;
    isHosted?: boolean;
    isVerified?: boolean;
  }) => ipcRenderer.invoke("mcp-marketplace-list", payload),
  mcpMarketplaceDetail: async (payload: { serverId: string }) =>
    ipcRenderer.invoke("mcp-marketplace-detail", payload),
  mcpMarketplaceInstall: async (payload: { serverId: string; env?: Record<string, string> }) =>
    ipcRenderer.invoke("mcp-marketplace-install", payload),
  nativeConnectorStatus: async (id: string) =>
    ipcRenderer.invoke("native-connector-status", { id }),
  nativeConnectorTmeetLogin: async () =>
    ipcRenderer.invoke("native-connector-tmeet-login"),
  nativeConnectorTmeetLogout: async () =>
    ipcRenderer.invoke("native-connector-tmeet-logout"),
  nativeConnectorGithubLogin: async () =>
    ipcRenderer.invoke("native-connector-github-login"),
  nativeConnectorGithubLogout: async () =>
    ipcRenderer.invoke("native-connector-github-logout"),
  nativeConnectorGithubCancel: async () =>
    ipcRenderer.invoke("native-connector-github-cancel"),
  nativeConnectorFeishuLogin: async () =>
    ipcRenderer.invoke("native-connector-feishu-login"),
  nativeConnectorFeishuLogout: async () =>
    ipcRenderer.invoke("native-connector-feishu-logout"),
  nativeConnectorFeishuCancel: async () =>
    ipcRenderer.invoke("native-connector-feishu-cancel"),
  nativeConnectorWecomLogin: async (payload: {
    mode?: "qrcode" | "manual";
    botId?: string;
    botSecret?: string;
  }) => ipcRenderer.invoke("native-connector-wecom-login", payload),
  nativeConnectorWecomLogout: async () =>
    ipcRenderer.invoke("native-connector-wecom-logout"),
  nativeConnectorWecomCancel: async () =>
    ipcRenderer.invoke("native-connector-wecom-cancel"),
  nativeConnectorQqmailLogin: async () =>
    ipcRenderer.invoke("native-connector-qqmail-login"),
  nativeConnectorQqmailLogout: async () =>
    ipcRenderer.invoke("native-connector-qqmail-logout"),
  nativeConnectorQqmailCancel: async () =>
    ipcRenderer.invoke("native-connector-qqmail-cancel"),
  nativeConnectorTapdConfigure: async (payload: { sessionId: string; accessToken: string }) =>
    ipcRenderer.invoke("native-connector-tapd-configure", payload),
  onNativeConnectorTmeetProgress: (
    callback: (payload: {
      phase: "installing" | "opening_browser" | "waiting" | "success" | "disconnected" | "error";
    }) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        phase: "installing" | "opening_browser" | "waiting" | "success" | "disconnected" | "error";
      },
    ) => callback(payload);
    ipcRenderer.on("native-connector-tmeet-progress", handler);
    return () => ipcRenderer.removeListener("native-connector-tmeet-progress", handler);
  },
  onNativeConnectorGithubProgress: (
    callback: (payload: {
      phase:
        | "installing"
        | "code_ready"
        | "opening_browser"
        | "waiting"
        | "success"
        | "disconnected"
        | "error";
      oneTimeCode?: string;
    }) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        phase:
          | "installing"
          | "code_ready"
          | "opening_browser"
          | "waiting"
          | "success"
          | "disconnected"
          | "error";
        oneTimeCode?: string;
      },
    ) => callback(payload);
    ipcRenderer.on("native-connector-github-progress", handler);
    return () => ipcRenderer.removeListener("native-connector-github-progress", handler);
  },
  onNativeConnectorFeishuProgress: (
    callback: (payload: {
      phase:
        | "installing"
        | "config_setup"
        | "config_done"
        | "auth_setup"
        | "waiting"
        | "success"
        | "disconnected"
        | "error";
      verificationUrl?: string;
    }) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        phase:
          | "installing"
          | "config_setup"
          | "config_done"
          | "auth_setup"
          | "waiting"
          | "success"
          | "disconnected"
          | "error";
        verificationUrl?: string;
      },
    ) => callback(payload);
    ipcRenderer.on("native-connector-feishu-progress", handler);
    return () => ipcRenderer.removeListener("native-connector-feishu-progress", handler);
  },
  onNativeConnectorWecomProgress: (
    callback: (payload: {
      phase:
        | "installing"
        | "initializing"
        | "waiting_scan"
        | "probing"
        | "success"
        | "disconnected"
        | "error";
      loginUrl?: string;
    }) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        phase:
          | "installing"
          | "initializing"
          | "waiting_scan"
          | "probing"
          | "success"
          | "disconnected"
          | "error";
        loginUrl?: string;
      },
    ) => callback(payload);
    ipcRenderer.on("native-connector-wecom-progress", handler);
    return () => ipcRenderer.removeListener("native-connector-wecom-progress", handler);
  },
  onNativeConnectorQqmailProgress: (
    callback: (payload: {
      phase: "installing" | "opening_browser" | "waiting" | "success" | "disconnected" | "error";
      authUrl?: string;
    }) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        phase: "installing" | "opening_browser" | "waiting" | "success" | "disconnected" | "error";
        authUrl?: string;
      },
    ) => callback(payload);
    ipcRenderer.on("native-connector-qqmail-progress", handler);
    return () => ipcRenderer.removeListener("native-connector-qqmail-progress", handler);
  },
  resolveLocalPath: async (path: string) => ipcRenderer.invoke("resolve-local-path", path),
  shellOpenPath: async (path: string) => ipcRenderer.invoke("shell-open-path", path),
  shellShowItemInFolder: async (path: string) => ipcRenderer.invoke("shell-show-item-in-folder", path),
  copyLocalFileAs: async (payload: { sourcePath: string }) =>
    ipcRenderer.invoke("copy-local-file-as", payload),
  connectMcp: async (payload: { sessionId: string; name: string }) =>
    ipcRenderer.invoke("connect-mcp", payload),
  disconnectMcp: async (payload: { sessionId: string; name: string }) =>
    ipcRenderer.invoke("disconnect-mcp", payload),
  mcpOauthState: async (payload: { names: string[] }) => ipcRenderer.invoke("mcp-oauth-state", payload),
  mcpOauthReset: async (payload: { name: string }) => ipcRenderer.invoke("mcp-oauth-reset", payload),
  saveUserMode: async (mode: "pro" | "lite") => ipcRenderer.invoke("save-user-mode", mode),
  saveOnboardingCompleted: async (completed: boolean) =>
    ipcRenderer.invoke("save-onboarding-completed", completed),
  saveRunMode: async (mode: "ask" | "allowlist" | "auto") =>
    ipcRenderer.invoke("save-run-mode", mode),
  saveEmailConfig: async (payload: {
    enabled: boolean;
    smtp_host: string;
    smtp_port: number;
    smtp_username: string;
    smtp_password: string;
    smtp_use_tls: boolean;
    from_email: string;
    default_to_email: string;
  }) => ipcRenderer.invoke("save-email-config", payload),
  testEmailConfig: async (payload: {
    config: {
      enabled: boolean;
      smtp_host: string;
      smtp_port: number;
      smtp_username: string;
      smtp_password: string;
      smtp_use_tls: boolean;
      from_email: string;
      default_to_email: string;
    };
    toEmail?: string;
  }) => ipcRenderer.invoke("test-email-config", payload),
  saveProvider: async (payload: {
    name: string;
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    models?: string[];
    enabled?: boolean;
    dropParams?: boolean;
    displayName?: string;
    interface?: "openai" | "ollama";
  }) => ipcRenderer.invoke("save-provider", payload),
  setDefaultProvider: async (name: string) => ipcRenderer.invoke("set-default-provider", name),
  deleteProvider: async (name: string) => ipcRenderer.invoke("delete-provider", name),
  validateKey: async (payload: { provider: string; apiKey: string; baseUrl?: string }) =>
    ipcRenderer.invoke("validate-key", payload),
  fetchModels: async (payload: { provider: string; apiKey: string; baseUrl?: string }) =>
    ipcRenderer.invoke("fetch-models", payload),
  fetchFavicon: async (payload: { url?: string; domain?: string; size?: number }) =>
    ipcRenderer.invoke("fetch-favicon", payload),
  healthCheckModel: async (payload: {
    provider: string;
    apiKey: string;
    baseUrl?: string;
    model: string;
  }) => ipcRenderer.invoke("health-check-model", payload),

  // Legacy
  saveConfig: async (payload: { provider?: string; model?: string; apiKey?: string; activeProvider?: string; activeModel?: string }) =>
    ipcRenderer.invoke("save-config", payload),
  nativeSay: async (text: string) => ipcRenderer.invoke("native-say", text),

  // Skills
  loadSkills: async () => ipcRenderer.invoke("load-skills"),
  loadSkillDetail: async (args: { name: string }) => ipcRenderer.invoke("load-skill-detail", args),
  refreshSkills: async () => ipcRenderer.invoke("refresh-skills"),
  getSkillSettings: async () => ipcRenderer.invoke("get-skill-settings"),
  getGuardSettings: async () => ipcRenderer.invoke("get-guard-settings"),
  putGuardSettings: async (payload: {
    version?: number;
    scan_mode?: string;
    llm_verify?: boolean;
    ignored?: string[];
    add_ignore?: string;
    remove_ignore?: string;
  }) => ipcRenderer.invoke("put-guard-settings", payload),
  guardScanSkill: async (payload: {
    skill_path?: string;
    markdown?: string;
    skill_name?: string;
    mode?: string;
  }) => ipcRenderer.invoke("guard-scan-skill", payload),
  guardScanAll: async (payload?: { include_ignored?: boolean }) =>
    ipcRenderer.invoke("guard-scan-all", payload ?? {}),
  skillSnapshot: async (payload: {
    base_dir: string;
    trigger?: string;
    skill_name?: string;
  }) => ipcRenderer.invoke("skill-snapshot", payload),
  skillSnapshotsList: async (payload: { base_dir: string }) =>
    ipcRenderer.invoke("skill-snapshots-list", payload),
  skillSnapshotRestore: async (payload: { base_dir: string; snapshot_id: string }) =>
    ipcRenderer.invoke("skill-snapshot-restore", payload),
  putSkillSettings: async (payload: {
    presetPaths: Array<{ id: string; enabled: boolean }>;
    customPaths: Array<{ path: string; enabled: boolean } | string>;
    preferredSources?: Record<string, string>;
    disabledSkills?: string[];
    residentSkills?: string[];
  }) => ipcRenderer.invoke("put-skill-settings", payload),

  // Bundles
  loadBundles: async () => ipcRenderer.invoke("load-bundles"),
  installBundle: async (args: {
    sourcePath: string;
    acknowledgeHighRisk?: boolean;
    confirmNonHighRisk?: boolean;
  }) => ipcRenderer.invoke("install-bundle", args),
  installBundlePreview: async (args: { sourcePath: string }) =>
    ipcRenderer.invoke("install-bundle-preview", args),
  uninstallBundle: async (args: { name: string }) => ipcRenderer.invoke("uninstall-bundle", args),

  // Registry marketplace
  searchRegistry: async (args: { q: string }) => ipcRenderer.invoke("search-registry", args),
  searchSkillHub: async (args: { q: string }) => ipcRenderer.invoke("search-skillhub", args),
  loadLocalImageDataUrl: async (path: string) => ipcRenderer.invoke("load-local-image-data-url", path),
  exportCanvasFrameImage: async (payload: {
    html: string;
    width: number;
    height: number;
    format: "png" | "jpeg";
    scale: number;
    baseName: string;
    savePath?: string;
  }) => ipcRenderer.invoke("export-canvas-frame-image", payload),
  exportCanvasZip: async (payload: {
    files: { path: string; zipName?: string }[];
    extraText?: { name: string; content: string }[];
    baseName: string;
    savePath?: string;
  }) => ipcRenderer.invoke("export-canvas-zip", payload),
  exportSourceZip: async (payload: {
    action?: "plan" | "export";
    source?: "dialog" | "workspace";
    rootPath?: string;
    workspaceRoot?: string;
    releasedPaths?: string[];
    savePath?: string;
  }) => ipcRenderer.invoke("export-source-zip", payload),
  importCanvasPackage: async () =>
    ipcRenderer.invoke("import-canvas-package") as Promise<{
      ok: boolean;
      canceled?: boolean;
      rootDir?: string;
      manifest?: unknown;
      error?: string;
    }>,
  listEnterpriseCases: async () =>
    ipcRenderer.invoke("list-enterprise-cases") as Promise<{
      ok: boolean;
      cases?: { id: string; title: string; summary: string; sourceRepo: string; status: string }[];
      error?: string;
    }>,
  fetchEnterpriseCase: async (caseId: string) =>
    ipcRenderer.invoke("fetch-enterprise-case", caseId) as Promise<{
      ok: boolean;
      rootDir?: string;
      manifest?: unknown;
      error?: string;
    }>,
  submitEnterpriseCase: async (payload: {
    title: string;
    summary: string;
    sourceRepo: string;
    manifest: unknown;
    files: { path: string; zipName: string }[];
  }) =>
    ipcRenderer.invoke("submit-enterprise-case", payload) as Promise<{
      ok: boolean;
      id?: string;
      status?: string;
      error?: string;
    }>,
  writeLocalTextFile: async (payload: {
    path: string;
    content: string;
    expectedMtimeMs?: number;
    eol?: "lf" | "crlf";
  }) =>
    ipcRenderer.invoke("write-local-text-file", payload) as Promise<{
      ok: boolean;
      size?: number;
      mtimeMs?: number;
      error?: string;
      code?: string;
    }>,
  readLocalTextFile: async (path: string) => ipcRenderer.invoke("read-local-text-file", path),
  statLocalPath: async (path: string) =>
    ipcRenderer.invoke("stat-local-path", path) as Promise<{
      ok: boolean;
      size?: number;
      isDirectory?: boolean;
      mtimeMs?: number;
      error?: string;
    }>,
  linkIntoSessionWorkspace: async (payload: {
    sessionId: string;
    sources: string[];
    mode?: "reference" | "copy" | "link";
    explicit?: boolean;
  }) =>
    ipcRenderer.invoke("link-into-session-workspace", payload) as Promise<{
      ok: boolean;
      defaultDir?: string;
      homeDir?: string;
      linked?: number;
      created?: string[];
      failed?: string[];
      mode?: "reference" | "copy" | "link";
      error?: string;
    }>,
  unlinkFromSessionWorkspace: async (payload: { sessionId: string; sources: string[] }) =>
    ipcRenderer.invoke("unlink-from-session-workspace", payload) as Promise<{
      ok: boolean;
      defaultDir?: string;
      unlinked?: number;
      failed?: string[];
      error?: string;
    }>,
  copyIntoSessionWorkspace: async (payload: { sessionId: string; sources: string[] }) =>
    ipcRenderer.invoke("copy-into-session-workspace", payload) as Promise<{
      ok: boolean;
      defaultDir?: string;
      linked?: number;
      created?: string[];
      failed?: string[];
      error?: string;
    }>,
  diffSessionWorkspaceCopy: async (payload: { sessionId: string; name: string }) =>
    ipcRenderer.invoke("diff-session-workspace-copy", payload) as Promise<{
      ok: boolean;
      name?: string;
      source_path?: string;
      added?: string[];
      modified?: string[];
      deleted?: string[];
      source_drifted?: boolean;
      error?: string;
    }>,
  applySessionWorkspaceCopy: async (payload: {
    sessionId: string;
    name: string;
    force?: boolean;
  }) =>
    ipcRenderer.invoke("apply-session-workspace-copy", payload) as Promise<{
      ok: boolean;
      applied?: string[];
      source_drifted?: boolean;
      error?: string;
    }>,
  materializeSessionAttachments: async (payload: {
    sessionId: string;
    files: Array<{ name?: string; path?: string; dataBase64?: string; dataUrl?: string }>;
  }) =>
    ipcRenderer.invoke("materialize-session-attachments", payload) as Promise<{
      ok: boolean;
      defaultDir?: string;
      attachDir?: string;
      files?: Array<{ name: string; path: string }>;
      error?: string;
    }>,
  stageSessionArtifacts: async (payload: { sessionId: string; paths: string[] }) =>
    ipcRenderer.invoke("stage-session-artifacts", payload) as Promise<{
      ok: boolean;
      stagingDir?: string;
      homeDir?: string;
      linked?: number;
      error?: string;
    }>,
  loadLocalFileDataUrl: async (path: string) => ipcRenderer.invoke("load-local-file-data-url", path),
  resolveLocalMediaUrl: async (path: string) => ipcRenderer.invoke("resolve-local-media-url", path),
  installFromSkillHub: async (args: { slug: string }) =>
    ipcRenderer.invoke("install-from-skillhub", args),
  installFromRegistry: async (args: {
    source: string;
    name: string;
    owner?: string;
    acknowledgeHighRisk?: boolean;
    confirmNonHighRisk?: boolean;
  }) => ipcRenderer.invoke("install-from-registry", args),
  installFromRegistryPreview: async (args: { source: string; name: string; owner?: string }) =>
    ipcRenderer.invoke("install-from-registry-preview", args),
  installSkillFromRepo: async (args: {
    repo: string;
    skill: string;
    branch?: string;
    overwrite?: boolean;
    acknowledgeHighRisk?: boolean;
  }) => ipcRenderer.invoke("install-repo-skill", args),
  uninstallSkill: async (args: { name: string; source?: string }) =>
    ipcRenderer.invoke("uninstall-skill", args),

  terminalSpawn: async (payload: {
    id: string;
    cwd: string;
    cols?: number;
    rows?: number;
    tabId?: string;
    shellOnly?: boolean;
  }) =>
    ipcRenderer.invoke("terminal-spawn", payload) as Promise<{ ok: boolean; id?: string; error?: string }>,
  terminalBridgeAttach: async (payload: {
    id: string;
    sessionId: string;
    baseUrl: string;
    token: string;
    cols?: number;
    rows?: number;
  }) =>
    ipcRenderer.invoke("terminal-bridge-attach", payload) as Promise<{
      ok: boolean;
      id?: string;
      error?: string;
    }>,
  terminalWrite: async (payload: { id: string; data: string }) =>
    ipcRenderer.invoke("terminal-write", payload) as Promise<{ ok: boolean }>,
  terminalWriteByTab: async (payload: { tabId: string; data: string }) =>
    ipcRenderer.invoke("terminal-write-by-tab", payload) as Promise<{ ok: boolean; id?: string }>,
  terminalWritePtyByTab: async (payload: {
    tabId: string;
    data: string;
    requireRegistered?: boolean;
  }) =>
    ipcRenderer.invoke("terminal-write-pty-by-tab", payload) as Promise<{
      ok: boolean;
      id?: string;
      error?: string;
    }>,
  terminalHasPtyForTab: async (payload: { tabId: string; requireRegistered?: boolean }) =>
    ipcRenderer.invoke("terminal-has-pty-for-tab", payload) as Promise<{ ok: boolean; id?: string }>,
  terminalResize: async (payload: { id: string; cols: number; rows: number }) =>
    ipcRenderer.invoke("terminal-resize", payload) as Promise<{ ok: boolean }>,
  terminalKill: async (id: string) => ipcRenderer.invoke("terminal-kill", id) as Promise<{ ok: boolean }>,
  onTerminalData: (cb: (payload: { id: string; data: string }) => void): (() => void) => {
    const handler = (_e: unknown, payload: { id: string; data: string }) => cb(payload);
    ipcRenderer.on("terminal-data", handler);
    return () => ipcRenderer.removeListener("terminal-data", handler);
  },
  onTerminalExit: (cb: (payload: { id: string }) => void): (() => void) => {
    const handler = (_e: unknown, payload: { id: string }) => cb(payload);
    ipcRenderer.on("terminal-exit", handler);
    return () => ipcRenderer.removeListener("terminal-exit", handler);
  },

  agxAccountLoginStart: async () =>
    ipcRenderer.invoke("agx-account-login-start") as Promise<{
      ok: boolean;
      device_id?: string;
      open_url?: string;
      error?: string;
    }>,
  agxAccountLoginCancel: async () =>
    ipcRenderer.invoke("agx-account-login-cancel") as Promise<{ ok: boolean }>,
  agxAccountLogout: async () => ipcRenderer.invoke("agx-account-logout") as Promise<{ ok: boolean }>,
  loadAgxAccount: async () =>
    ipcRenderer.invoke("load-agx-account") as Promise<{
      ok: boolean;
      loggedIn?: boolean;
      email?: string;
      displayName?: string;
    }>,
  onAgxAccountChanged: (cb: (payload: { email: string; displayName: string }) => void): (() => void) => {
    const handler = (_e: unknown, payload: { email: string; displayName: string }) => cb(payload);
    ipcRenderer.on("agx-account-changed", handler);
    return () => ipcRenderer.removeListener("agx-account-changed", handler);
  },
  onAgxAccountLoginTimeout: (cb: () => void): (() => void) => {
    const handler = () => cb();
    ipcRenderer.on("agx-account-login-timeout", handler);
    return () => ipcRenderer.removeListener("agx-account-login-timeout", handler);
  },

  loadEnterpriseAccount: async () =>
    ipcRenderer.invoke("load-enterprise-account") as Promise<{
      ok: boolean;
      loggedIn?: boolean;
      email?: string;
      displayName?: string;
      portalUrl?: string;
      traceUpload?: boolean;
      traceContent?: boolean;
    }>,
  setEnterpriseTraceUpload: async (payload: { enabled: boolean }) =>
    ipcRenderer.invoke("set-enterprise-trace-upload", payload) as Promise<{
      ok: boolean;
      traceUpload?: boolean;
      error?: string;
    }>,
  enterpriseLoginStart: async (payload: { portalUrl?: string }) =>
    ipcRenderer.invoke("enterprise-login-start", payload) as Promise<{
      ok: boolean;
      verification_url?: string;
      error?: string;
    }>,
  enterpriseLoginCancel: async () =>
    ipcRenderer.invoke("enterprise-login-cancel") as Promise<{ ok: boolean }>,
  enterpriseLogout: async () => ipcRenderer.invoke("enterprise-logout") as Promise<{ ok: boolean }>,
  onEnterpriseAccountChanged: (
    cb: (payload: {
      loggedIn: boolean;
      email: string;
      displayName: string;
      portalUrl: string;
    }) => void,
  ): (() => void) => {
    const handler = (_e: unknown, payload: never) => cb(payload);
    ipcRenderer.on("enterprise-account-changed", handler as never);
    return () => ipcRenderer.removeListener("enterprise-account-changed", handler as never);
  },
  onEnterpriseLoginFailed: (cb: (payload: { error: string }) => void): (() => void) => {
    const handler = (_e: unknown, payload: never) => cb(payload);
    ipcRenderer.on("enterprise-login-failed", handler as never);
    return () => ipcRenderer.removeListener("enterprise-login-failed", handler as never);
  },
  onEnterpriseLoginTimeout: (cb: () => void): (() => void) => {
    const handler = () => cb();
    ipcRenderer.on("enterprise-login-timeout", handler);
    return () => ipcRenderer.removeListener("enterprise-login-timeout", handler);
  },
  maGetSession: (sessionId: string) => ipcRenderer.invoke("ma-get-session", { sessionId }),
  maCreateSession: (payload: { agentId: string; environmentId?: string; title?: string }) =>
    ipcRenderer.invoke("ma-create-session", payload),
  maListEvents: (sessionId: string, afterSeq?: number, limit?: number) =>
    ipcRenderer.invoke("ma-list-events", { sessionId, afterSeq, limit }),
  maPostEvents: (sessionId: string, events: unknown[]) => ipcRenderer.invoke("ma-post-events", { sessionId, events }),
  maStreamOpen: (streamId: string, sessionId: string, afterSeq: number) =>
    ipcRenderer.invoke("ma-stream-open", { streamId, sessionId, afterSeq }),
  maStreamClose: (streamId: string) => ipcRenderer.invoke("ma-stream-close", { streamId }),
  onMaStreamFrame: (cb: (payload: { streamId: string; id: number | null; event: string; data: unknown }) => void) => {
    const handler = (_event: unknown, payload: { streamId: string; id: number | null; event: string; data: unknown }) => cb(payload);
    ipcRenderer.on("ma-stream-frame", handler as never);
    return () => ipcRenderer.removeListener("ma-stream-frame", handler as never);
  },
  onMaStreamState: (cb: (payload: { streamId: string; state: string; code?: string; message?: string }) => void) => {
    const handler = (_event: unknown, payload: { streamId: string; state: string; code?: string; message?: string }) => cb(payload);
    ipcRenderer.on("ma-stream-state", handler as never);
    return () => ipcRenderer.removeListener("ma-stream-state", handler as never);
  },
  updateSplashStage: async (stage: string) =>
    ipcRenderer.invoke("update-splash-stage", stage) as Promise<{ ok: boolean }>,
  getSplashPreloadEnabled: async () =>
    ipcRenderer.invoke("get-splash-preload-enabled") as Promise<{ enabled: boolean }>,
  preloadCoreData: async (payload: { avatarId?: string; sessionId?: string }) =>
    ipcRenderer.invoke("preload-core-data", payload),
  startupRendererReady: async (): Promise<{ ok: boolean; duplicate?: boolean }> =>
    ipcRenderer.invoke("startup:renderer-ready") as Promise<{ ok: boolean; duplicate?: boolean }>,

  systemSearch: async (payload: {
    query: string;
    category?: "all" | "documents" | "applications" | "images" | "folders" | "videos";
  }) =>
    ipcRenderer.invoke("system-search", payload) as Promise<{
      ok: boolean;
      items: Array<{
        path: string;
        name: string;
        ext: string;
        kind: "folder" | "document" | "application" | "image" | "video" | "other";
        size: number;
        mtime: number;
      }>;
      error?: string;
      warning?: string;
      timedOut?: boolean;
      engine?: string;
    }>,
  systemSearchPreview: async (filePath: string) =>
    ipcRenderer.invoke("system-search:preview", filePath) as Promise<{
      ok: boolean;
      kind: "text" | "image" | "metadata";
      content?: string;
      fileUrl?: string;
      truncated?: boolean;
      error?: string;
    }>,
  systemSearchOpen: async (filePath: string) =>
    ipcRenderer.invoke("system-search:open", filePath) as Promise<{ ok: boolean; error?: string }>,
  systemSearchReveal: async (filePath: string) =>
    ipcRenderer.invoke("system-search:reveal", filePath) as Promise<{ ok: boolean; error?: string }>,
  systemSearchGetInfo: async (filePath: string) =>
    ipcRenderer.invoke("system-search:get-info", filePath) as Promise<{ ok: boolean; error?: string }>,
  systemSearchOpenWith: async (filePath: string) =>
    ipcRenderer.invoke("system-search:open-with", filePath) as Promise<{
      ok: boolean;
      hint?: string;
      error?: string;
    }>,
  openExternal: async (url: string) =>
    ipcRenderer.invoke("open-external", url) as Promise<{ ok: boolean; error?: string }>,
  openHtmlPreviewDevTools: async (payload: { path?: string; url?: string }) =>
    ipcRenderer.invoke("html-preview-open-devtools", payload) as Promise<{
      ok: boolean;
      error?: string;
    }>,
  /** WorkPanel in-app browser: main denied window.open / will-navigate → navigate here. */
  onInAppBrowserOpen: (cb: (url: string) => void): (() => void) => {
    const handler = (_event: unknown, url: string) => {
      if (typeof url === "string" && url.trim()) cb(url);
    };
    ipcRenderer.on("in-app-browser-open", handler);
    return () => ipcRenderer.removeListener("in-app-browser-open", handler);
  },
  onNearBrowserAct: (cb: (payload: NearBrowserActPayload) => void): (() => void) => {
    const handler = (_event: unknown, payload: NearBrowserActPayload) => cb(payload);
    ipcRenderer.on("near-browser-act", handler);
    return () => ipcRenderer.removeListener("near-browser-act", handler);
  },
  replyNearBrowserAct: async (payload: NearBrowserActResult) =>
    ipcRenderer.invoke("near-browser-act-result", payload),
  saveNearBrowserScreenshot: async (payload: { dataUrl: string }) =>
    ipcRenderer.invoke("save-near-browser-screenshot", payload),
  extractNearBrowserFrames: async (payload: { webContentsId: number; query?: string }) =>
    ipcRenderer.invoke("extract-near-browser-frames", payload),
  listChromeCookieProfiles: async () => ipcRenderer.invoke("list-chrome-cookie-profiles"),
  importChromeCookies: async (payload: { profileId: string }) =>
    ipcRenderer.invoke("import-chrome-cookies", payload),
  cuaHelperStatus: async () => ipcRenderer.invoke("cua-helper:status"),
  cuaHelperAction: async (payload: unknown) => ipcRenderer.invoke("cua-helper:action", payload),
  cuaHelperPreempt: async (payload?: unknown) => ipcRenderer.invoke("cua-helper:preempt", payload),
  cuaHelperTrustApp: async (payload: unknown) => ipcRenderer.invoke("cua-helper:trust-app", payload),
  cuaOverlayShow: async (payload: unknown) => ipcRenderer.invoke("cua-overlay:show", payload),
  cuaOverlayClear: async () => ipcRenderer.invoke("cua-overlay:clear"),
  copyPngToClipboard: async (buffer: ArrayBuffer) =>
    ipcRenderer.invoke("clipboard-write-png", buffer) as Promise<{ ok: boolean; error?: string }>,
  downloadPngToDownloads: async (payload: { buffer: ArrayBuffer; defaultFileName?: string }) =>
    ipcRenderer.invoke("download-png-to-downloads", payload) as Promise<{
      ok: boolean;
      path?: string;
      error?: string;
    }>,
});

let syncAgxHome = "";
try {
  syncAgxHome = String(ipcRenderer.sendSync("get-agx-home-dir-sync") ?? "");
} catch {
  syncAgxHome = "";
}
contextBridge.exposeInMainWorld("__AGX_HOME__", syncAgxHome);
