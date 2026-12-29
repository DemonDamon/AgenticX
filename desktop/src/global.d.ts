import type * as ReactNS from "react";
import type {
  CollabProjectSummary, CollabRoomListItem, TeamFlowShare, TeamFlowShareInput, TeamWorkspaceCommandInput,
} from "../electron/collab-room-client";

/**
 * @types/react 19 moved the JSX namespace onto React.JSX and removed the
 * global one. The ambient `namespace React` below does not merge with that
 * module, so alias the module types here. This keeps existing `JSX.Element`
 * return types and dependency .d.ts (dnd-kit, monaco) resolving.
 */
declare global {
  namespace JSX {
    type Element = ReactNS.JSX.Element;
    type ElementType = ReactNS.JSX.ElementType;
    type ElementClass = ReactNS.JSX.ElementClass;
    interface IntrinsicAttributes extends ReactNS.JSX.IntrinsicAttributes {}
    interface IntrinsicElements extends ReactNS.JSX.IntrinsicElements {}
  }
}

/** Electron <webview> in renderer (requires webPreferences.webviewTag). */
type NearElectronWebview = HTMLElement & {
  src: string;
  partition?: string;
  /** Rejects with ERR_ABORTED when a newer navigation supersedes this one. */
  loadURL: (url: string) => Promise<void> | void;
  reload: () => Promise<void> | void;
  getURL: () => string;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  goBack?: () => void;
  goForward?: () => void;
  /** Open Chromium DevTools for this guest (Trae-style HTML/browser preview). */
  openDevTools: () => void;
  /** Run script in the guest page (used for WorkPanel browser text selection). */
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>;
  getWebContentsId?: () => number;
  capturePage?: () => Promise<{ toPNG?: () => Uint8Array; toDataURL?: () => string }>;
};

declare namespace React {
  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement> & {
          src?: string;
          partition?: string;
          allowpopups?: string | boolean;
          webpreferences?: string;
          useragent?: string;
        },
        HTMLElement
      >;
    }
  }
}

type ProviderConfig = {
  api_key?: string;
  base_url?: string;
  model?: string;
  models?: string[];
  drop_params?: boolean;
};

type LoadConfigResult = {
  defaultProvider: string;
  providers: Record<string, ProviderConfig>;
  userMode?: "pro" | "lite";
  onboardingCompleted?: boolean;
  runMode?: "ask" | "allowlist" | "auto";
  activeProvider?: string;
  activeModel?: string;
  agxAccount?: {
    loggedIn: boolean;
    email: string;
    displayName: string;
  };
};

type ValidateKeyResult = { ok: boolean; error?: string; status?: number; warning?: string };
type FetchModelsResult = { ok: boolean; models: string[]; error?: string; warning?: string };
type HealthCheckResult = {
  ok: boolean;
  error?: string;
  latencyMs?: number;
  reason?: "unauthorized" | "error";
};
type EmailConfig = {
  enabled: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_username: string;
  smtp_password: string;
  smtp_use_tls: boolean;
  from_email: string;
  default_to_email: string;
};

type ComputerUseConfig = {
  enabled: boolean;
};
type BrowserControlConfig = {
  enabled: boolean;
};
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
type TrinityConfig = {
  skill_protocol: boolean;
  session_summary: boolean;
  learning_enabled: boolean;
  skill_manage_enabled: boolean;
  learning_nudge_interval: number;
  learning_min_tool_calls: number;
};

type TurnArchiveConfig = {
  enabled: boolean;
  min_chunk_chars: number;
  max_chunks_per_turn: number;
  recall_turns_limit: number;
  halflife_days: number;
};

type AutomationConfig = {
  prevent_sleep: boolean;
  open_at_login: boolean;
  desktop_notify: boolean;
  desktop_sound: boolean;
  notify_bootstrapped: boolean;
};

type RuntimeConfig = {
  max_tool_rounds: number;
  max_taskspaces: number;
  tool_search_mode?: "off" | "auto" | "always";
  tool_search_auto_schema_token_threshold?: number;
  tool_search_threshold_strategy?: "adaptive" | "manual";
  tool_search_context_budget_ratio?: number;
};

type AutomationFrequencyData =
  | { type: "daily"; time: string; days: number[] }
  | { type: "interval"; hours: number; days: number[] }
  | { type: "once"; time: string; date: string };

type AutomationTaskData = {
  id: string;
  name: string;
  prompt: string;
  workspace?: string;
  sessionId?: string;
  frequency: AutomationFrequencyData;
  effectiveDateRange?: { start?: string; end?: string };
  enabled: boolean;
  createdAt: string;
  lastRunAt?: string;
  lastRunStatus?: "success" | "error" | "interrupted";
  runningSince?: string;
  consecutiveFailures?: number;
  autoPausedReason?: string;
  autoPausedAt?: string;
  fromTemplate?: string;
  /** 运行团队流程；缺省 = 发送提示词的普通任务。形状与 components/automation/types.ts 的 AutomationFlowAction 等一致 */
  action?: { type: "run_flow"; team_id: string; flow_id: string; flow_name?: string };
  lastFlowRun?: { run_id: string; status: string; started_at: string };
  lastFlowFailure?: {
    code:
      | "flow_api_unavailable"
      | "team_not_found"
      | "flow_not_found"
      | "flow_forbidden"
      | "flow_run_limit_reached"
      | "flow_invalid_request"
      | "flow_storage_error"
      | "flow_api_error"
      | "network_error"
      | "bad_response";
    detail: string;
    at: string;
  };
};

type AutomationTaskProgress = {
  taskId: string;
  taskName: string;
  trigger: "schedule" | "manual";
  phase: "queued" | "running" | "success" | "error";
  sessionId?: string;
  message?: string;
  ts: number;
};

type SkillInstallPolicyConfig = {
  non_high_risk_auto_install: boolean;
};

type SkillScanPayload = {
  overall: string;
  skills: Array<{
    skill_name: string;
    verdict: string;
    findings: Array<{
      severity: string;
      pattern_name: string;
      matched_text: string;
      file_path: string;
      line_number: number;
    }>;
  }>;
  bundle_name?: string;
};
type AvatarItem = {
  id: string;
  name: string;
  role?: string;
  avatar_url?: string;
  pinned?: boolean;
  created_by?: string;
  system_prompt?: string;
  tools_enabled?: Record<string, boolean>;
  skills_enabled?: Record<string, boolean> | null;
  resident_skills?: string[];
  brains_enabled?: "*" | string[] | null;
  /** Default provider/model the avatar falls back to when a session has none. */
  default_provider?: string;
  default_model?: string;
  /** Empty = Meta default; else palette key (cyan/violet/…). */
  color?: string;
  workspace_dir?: string;
  description?: string;
  tags?: string[];
  portrait_style?: string;
};

type ToolStatusItem = {
  id: string;
  name: string;
  description: string;
  installed: boolean;
  version?: string;
  install_command?: string;
  auto_installable?: boolean;
};

type ToolInstallProgress = {
  requestId: string;
  tool_id: string;
  phase: string;
  percent: number;
  message: string;
  installed?: boolean;
  version?: string;
  install_command?: string;
};

type ToolsOptionsPayload = {
  bash_exec?: { default_timeout_sec?: number };
};

type ToolsPolicy = {
  tools_enabled: Record<string, boolean>;
  tools_options?: ToolsOptionsPayload;
};

type GroupItem = {
  id: string;
  name: string;
  avatar_ids: string[];
  routing?: string;
  team_id?: string;
  group_kind?: string;
  human_members?: Array<{
    id: string;
    platform: string;
    external_id: string;
    display_name: string;
    joined_at?: string;
  }>;
};
type ForwardedHistoryItem = {
  sender: string;
  role: string;
  content: string;
  avatar_url?: string;
  timestamp?: number;
  attachments?: Array<{
    name?: string;
    mime_type?: string;
    size?: number;
    data_url?: string;
    source_path?: string;
    storage_path?: string;
  }>;
};
type ForwardedHistoryCard = {
  title: string;
  source_session: string;
  items: ForwardedHistoryItem[];
};
type TaskspaceMountMode = "reference" | "copy" | "link";
type TaskspaceItem = {
  id: string;
  label: string;
  path: string;
  mount_mode?: TaskspaceMountMode;
  source_path?: string;
  linked_at?: number;
};
type TaskspaceFileItem = {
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

type McpServerItem = {
  name: string;
  connected: boolean;
  command?: string;
  /** Remote URL for streamable-http / sse transports (empty for stdio entries). */
  url?: string;
  /** Transport kind: "stdio" | "streamable_http" | "sse". Defaults to "stdio". */
  transport?: string;
  connection_state?: "healthy" | "error" | "disconnected";
  tool_count?: number;
  /** Original tool names registered by this server (available when connected & healthy). */
  tool_names?: string[];
  error_detail?: string;
  op_phase?: string;
  op_message?: string;
  op_updated_at?: number;
};
type McpStatusResult = {
  ok: boolean;
  count?: number;
  connected_count?: number;
  servers: McpServerItem[];
  error?: string;
};

type SkillItem = {
  skill_id?: string;
  name: string;
  description: string;
  location: string;
  base_dir?: string;
  source?: string;
  tag?: string;
  icon?: string;
  content_hash?: string;
  globally_disabled?: boolean;
  conflict_count?: number;
  variants?: Array<{
    skill_id?: string;
    source?: string;
    base_dir?: string;
    location?: string;
    content_hash?: string;
  }>;
};
type SkillListResult = { ok: boolean; items: SkillItem[]; count: number; error?: string };
type SkillScanPresetRow = { id: string; label: string; path: string; enabled: boolean };
type SkillScanCustomRow = { path: string; enabled: boolean };
type SkillSettingsResult = {
  ok: boolean;
  preset_paths?: SkillScanPresetRow[];
  custom_paths?: Array<string | SkillScanCustomRow>;
  preferred_sources?: Record<string, string>;
  disabled_skills?: string[];
  resident_skills?: string[];
  error?: string;
};
type GuardSettingsResult = {
  ok: boolean;
  version?: number;
  scan_mode?: string;
  llm_verify?: boolean;
  scan_timeout_seconds?: number;
  ignored?: string[];
  error?: string;
};
type GuardScanAllItem = {
  skill_name: string;
  verdict: string;
  score?: number;
  grade?: string;
  tier?: string;
  source?: string;
  base_dir?: string;
  can_fix?: boolean;
  ignored?: boolean;
  findings?: Array<{
    pattern_name: string;
    severity?: string;
    matched_text?: string;
    file_path?: string;
    line_number?: number;
    category?: string;
  }>;
};
type GuardScanAllResult = {
  ok: boolean;
  results?: GuardScanAllItem[];
  ignored?: string[];
  scanned?: number;
  error?: string;
};
type SkillSnapshotEntry = {
  id: string;
  ts: string;
  files_count: number;
  trigger?: string;
};
type SkillSnapshotCreateResult = {
  ok: boolean;
  snapshot_id?: string;
  timestamp?: string;
  files_count?: number;
  error?: string;
};
type SkillSnapshotsListResult = {
  ok: boolean;
  snapshots?: SkillSnapshotEntry[];
  error?: string;
};
type SkillSnapshotRestoreResult = {
  ok: boolean;
  restored_files?: string[];
  error?: string;
};
type GuardScanResult = {
  ok: boolean;
  scan?: {
    skill_name?: string;
    verdict?: string;
    score?: number;
    grade?: string;
    tier?: string;
    pattern_set_version?: string;
    findings?: Array<{
      pattern_name: string;
      severity?: string;
      matched_text?: string;
      file_path?: string;
      line_number?: number;
      category?: string;
    }>;
  };
  error?: string;
};
type SkillDetailResult = {
  ok: boolean;
  name: string;
  description: string;
  location: string;
  source?: string;
  content: string;
  error?: string;
};
type SkillRefreshResult = { ok: boolean; count: number; error?: string };

type BundleItem = {
  name: string;
  version: string;
  description: string;
  author: string;
  installed_at: string;
  source_dir: string;
  skills: string[];
  mcp_servers: string[];
  avatars: string[];
  memory_templates: string[];
};
type BundleListResult = { ok: boolean; items: BundleItem[]; count: number; error?: string };
type BundleInstallResult = {
  ok: boolean;
  name?: string;
  version?: string;
  skills_installed?: string[];
  mcp_servers_installed?: string[];
  avatars_installed?: string[];
  memory_templates_installed?: string[];
  error?: string;
  error_code?: string;
  scan_summary?: SkillScanPayload;
};
type BundleUninstallResult = { ok: boolean; name?: string; error?: string };

type RegistrySearchItem = {
  name: string;
  description: string;
  version: string;
  author: string;
  source: string;
  source_type: string;
  install_hint: string;
  owner?: string;
};
type RegistrySearchResult = {
  ok: boolean;
  items: RegistrySearchItem[];
  count: number;
  error?: string;
  hint?: string;
  using_default_clawhub?: boolean;
};

type SkillHubSearchItem = {
  slug: string;
  name: string;
  description: string;
  version: string;
  author: string;
  downloads?: string | number;
};
type SkillHubSearchResult = {
  ok: boolean;
  items: SkillHubSearchItem[];
  count?: number;
  source?: string;
  hint?: string;
  error?: string;
};

type RegistryInstallResult = {
  ok: boolean;
  name?: string;
  installed_path?: string;
  error?: string;
  error_code?: string;
  scan_summary?: SkillScanPayload;
};
type BundleInstallPreviewResult = {
  ok: boolean;
  scan?: SkillScanPayload;
  error?: string;
};
type RegistryInstallPreviewResult = {
  ok: boolean;
  scan?: SkillScanPayload;
  error?: string;
};
type RepoSkillInstallResult = {
  ok: boolean;
  name?: string;
  installed?: string[];
  skipped_existing?: string[];
  errors?: string[];
  rejected_by_guard?: Array<{ name: string; reason?: string }>;
  scan_summary?: SkillScanPayload;
  error?: string;
  error_code?: string;
};
type SkillUninstallResult = {
  ok: boolean;
  name?: string;
  error?: string;
};

declare global {
  interface Window {
    agenticxDesktop: {
      version: string;
      getApiBase: () => Promise<string>;
      getAgxHomeDir: () => Promise<{
        ok: boolean;
        resolved?: string;
        defaultDir?: string;
        envOverride?: boolean;
        restartRequired?: boolean;
        error?: string;
      }>;
      pickAgxHomeDir: () => Promise<{ ok: boolean; path?: string; cancelled?: boolean; error?: string }>;
      setAgxHomeDir: (
        dataDir: string,
      ) => Promise<{ ok: boolean; resolved?: string; restartRequired?: boolean; error?: string }>;
      waitForStudio: (timeoutMs?: number) => Promise<{ ok: boolean }>;
      enterpriseSyncCapabilities: () => Promise<{ ok: boolean; skipped?: boolean }>;
      collabRoomList: () => Promise<{ ok: boolean; data?: { rooms: CollabRoomListItem[] }; error?: string }>;
      listTeamFlowShares: () => Promise<{ ok: boolean; data?: { shares: TeamFlowShare[] }; error?: string }>;
      shareTeamFlow: (
        input: TeamFlowShareInput,
      ) => Promise<{ ok: boolean; data?: { id: string }; error?: string }>;
      teamWorkspaceCommand: (
        input: TeamWorkspaceCommandInput,
      ) => Promise<{ ok: boolean; data?: { team_id: string }; error?: string }>;
      collabRoomGet: (
        roomId: string,
      ) => Promise<{
        ok: boolean;
        data?: { room: unknown; members: unknown[]; viewer_user_id?: string };
        error?: string;
      }>;
      collabRoomMessages: (
        roomId: string,
        opts?: { afterSeq?: number; limit?: number },
      ) => Promise<{ ok: boolean; data?: { messages: unknown[]; from_cache?: boolean }; error?: string }>;
      collabRoomSend: (
        roomId: string,
        content: string,
        clientMsgId?: string,
      ) => Promise<{
        ok: boolean;
        data?: { message?: unknown; pending?: boolean; client_msg_id?: string };
        error?: string;
      }>;
      collabOutboxList: (roomId: string) => Promise<{
        ok: boolean;
        data?: {
          items: Array<{
            client_msg_id: string;
            room_id: string;
            content: string;
            created_at: number;
            attempts: number;
            last_error?: string;
          }>;
        };
        error?: string;
      }>;
      collabRoomWatch: (roomId: string) => Promise<{ ok: boolean; error?: string }>;
      collabRoomUnwatch: (roomId: string) => Promise<{ ok: boolean; error?: string }>;
      localSpacesList: () => Promise<{
        version: 1;
        spaces: Array<{ id: string; name: string; path: string; created_at: number }>;
        session_space: Record<string, string>;
      }>;
      localSpacesCreate: (payload: { path: string; name?: string }) => Promise<
        | { ok: true; space: { id: string; name: string; path: string; created_at: number } }
        | { ok: false; error: string }
      >;
      localSpacesRemove: (payload: { id: string }) => Promise<{ ok: true }>;
      localSpacesAssign: (payload: { sessionId: string; spaceId: string }) => Promise<{ ok: true }>;
      collabProjectList: () => Promise<{
        ok: boolean;
        data?: {
          projects: CollabProjectSummary[];
          from_cache?: boolean;
        };
        error?: string;
      }>;
      collabProjectCreate: (input: {
        name: string;
        instructions?: string;
        settings?: { connectors: string[]; experts: string[]; skills: string[] };
        member_user_ids?: { user_id: string; display_name: string }[];
      }) => Promise<{
        ok: boolean;
        data?: {
          project: {
            id: string;
            name: string;
            instructions: string;
            main_room_id: string;
            member_count: number;
            created_at: string;
            updated_at: string;
          };
        };
        error?: string;
      }>;
      collabProjectGet: (projectId: string) => Promise<{
        ok: boolean;
        data?: {
          project: {
            id: string;
            name: string;
            instructions: string;
            main_room_id: string;
            member_count: number;
            owner_user_id: string;
            created_at: string;
            updated_at: string;
          };
          rooms: Array<{
            id: string;
            title: string;
            parent_room_id: string | null;
            room_kind: string;
            member_count: number;
            last_seq: number;
            created_at: string;
          }>;
          from_cache?: boolean;
        };
        error?: string;
      }>;
      collabProjectAddMember: (
        projectId: string,
        input: { user_id: string; display_name: string },
      ) => Promise<{ ok: boolean; data?: { member: unknown }; error?: string }>;
      collabProjectOpenDirect: (
        projectId: string,
        input: { peer_user_id: string; peer_display_name: string },
      ) => Promise<{ ok: boolean; data?: { room: { id: string; title: string } }; error?: string }>;
      collabRoomCreateSub: (
        parentRoomId: string,
        input: {
          title: string;
          member_user_ids: { user_id: string; display_name: string }[];
          agent_ids?: string[];
          seed_message_ids?: string[];
        },
      ) => Promise<{ ok: boolean; data?: { room: { id: string; title: string } }; error?: string }>;
      collabRoomMerge: (
        roomId: string,
        input: {
          target_room_id: string;
          mode: "all" | "selected" | "summary";
          message_ids?: string[];
          summary_text?: string;
        },
      ) => Promise<{
        ok: boolean;
        data?: { pending: true; request_seq: number } | { pending: false; message: unknown };
        error?: string;
      }>;
      collabRoomApproveMerge: (
        roomId: string,
        seq: number,
      ) => Promise<{ ok: boolean; data?: { message: unknown }; error?: string }>;
      collabRoomSummarize: (
        roomId: string,
        input?: { message_ids?: string[] },
      ) => Promise<{ ok: boolean; data?: { summary: string }; error?: string }>;
      collabDirectorySearch: (q: string) => Promise<{
        ok: boolean;
        data?: { users: Array<{ id: string; display_name: string; email: string; dept_name: string }> };
        error?: string;
      }>;
      desktopShareCreate: (payload: {
        granteeId: string;
        allowDownload?: boolean;
        title?: string;
        desktopSourceSessionId?: string;
        granteeDisplayName?: string;
        messages: Array<{ role: "user" | "assistant"; content: string; created_at?: string }>;
        artifactWorkspacePaths?: string[];
        artifactSinceMs?: number;
      }) => Promise<{
        ok: boolean;
        status?: number;
        error?: string;
        data?: {
          shareId: string;
          granteeId: string;
          allowDownload: boolean;
          expiresAt: string;
          artifactCount: number;
          containsArtifacts: boolean;
          toolSummarySource: string;
          sourceSessionId: string;
          desktopSourceSessionId: string | null;
        };
      }>;
      desktopShareRevoke: (shareId: string) => Promise<{
        ok: boolean;
        status?: number;
        error?: string;
        data?: { shareId: string; downloadedCopiesReclaimable: boolean };
      }>;
      desktopShareList: (sessionId: string) => Promise<{
        ok: boolean;
        data?: {
          shares: Array<{
            shareId: string;
            desktopSourceSessionId: string;
            granteeId: string;
            granteeDisplayName: string;
            title: string;
            createdAt: string;
            expiresAt: string;
          }>;
        };
        error?: string;
      }>;
      onCollabRoomEvent: (
        cb: (payload: { roomId: string; event: { type: string; [k: string]: unknown } }) => void,
      ) => () => void;
      getApiAuthToken: () => Promise<string>;
      platform: () => Promise<string>;
      syncTitleBarOverlay: (theme: "dark" | "light" | "dim") => Promise<{ ok: boolean; skipped?: boolean; error?: string }>;
      getConnectionMode: () => Promise<"local" | "remote">;
      getBackendScopeSync: () => string;
      getConnectionModeSync: () => "local" | "remote";
      onConnectionModeChanged: (callback: () => void) => () => void;
      onStudioReady: (callback: () => void) => () => void;
      appRelaunch: () => Promise<{ ok: boolean }>;
      focusModeEnter: () => Promise<{ ok: boolean; alreadyActive?: boolean; error?: string }>;
      focusModeExit: () => Promise<{ ok: boolean; alreadyInactive?: boolean; error?: string }>;
      toggleWindowZoom: () => Promise<{ ok: boolean; maximized?: boolean }>;
      windowDragStart: () => Promise<{ ok: boolean }>;
      windowDragEnd: () => Promise<{ ok: boolean }>;
      loadRemoteServer: () => Promise<{ enabled: boolean; url: string; token: string }>;
      saveRemoteServer: (payload: { enabled: boolean; url: string; token: string }) => Promise<{
        ok: boolean;
        restart_required?: boolean;
        mode_changed?: boolean;
      }>;
      testRemoteServer: (payload: { url: string; token: string }) => Promise<{ ok: boolean; status?: number; error?: string }>;
      loadGatewayIm: () => Promise<{
        enabled: boolean;
        url: string;
        deviceId: string;
        token: string;
        studioBaseUrl: string;
      }>;
      saveGatewayIm: (payload: {
        enabled: boolean;
        url: string;
        deviceId: string;
        token: string;
        studioBaseUrl: string;
      }) => Promise<{ ok: boolean; restart_required?: boolean }>;
      loadFeishuConfig: () => Promise<{ enabled: boolean; appId: string; appSecret: string }>;
      saveFeishuConfig: (payload: { enabled: boolean; appId: string; appSecret: string }) => Promise<{ ok: boolean }>;
      loadGatewayAdapters: () => Promise<import("../electron/gateway-adapter-config").GatewayAdapterForm>;
      saveGatewayAdapters: (
        payload: import("../electron/gateway-adapter-config").GatewayAdapterForm,
      ) => Promise<{ ok: boolean }>;
      loadFeishuBinding: () => Promise<{ ok: boolean; bindings: Record<string, unknown> }>;
      saveFeishuDesktopBinding: (payload: {
        sessionId: string | null;
        avatarId?: string | null;
        avatarName?: string | null;
        provider?: string | null;
        model?: string | null;
      }) => Promise<{ ok: boolean }>;

      loadWechatBinding: () => Promise<{ ok: boolean; bindings: Record<string, unknown> }>;
      saveWechatDesktopBinding: (payload: {
        sessionId: string | null;
        avatarId?: string | null;
        avatarName?: string | null;
        provider?: string | null;
        model?: string | null;
      }) => Promise<{ ok: boolean }>;

      wechatSidecarStart: () => Promise<{ ok: boolean; port: number }>;
      wechatSidecarStop: () => Promise<{ ok: boolean }>;
      wechatSidecarPort: () => Promise<{ port: number; running: boolean }>;
      wechatClearCredentials: () => Promise<{ ok: boolean }>;

      /** 连接器网关（内置 sidecar） */
      connectorRuntimeEnsure: () => Promise<
        { ok: true; port: number; runtimeToken: string } | { ok: false; error: string }
      >;
      connectorRuntimeStatus: () => Promise<{ running: boolean; port: number }>;
      connectorRuntimeAdmin: (payload: {
        method: string;
        path: string;
        body?: unknown;
      }) => Promise<{ ok: boolean; status: number; body?: unknown; error?: string }>;

      onOpenSettings: (cb: () => void) => void;
      onSkillsChanged: (cb: () => void) => () => void;
      onAutomationTaskProgress: (cb: (payload: AutomationTaskProgress) => void) => () => void;

      diagnoseBackendDeps: () => Promise<{
        ok: boolean;
        usingBundled?: boolean;
        pythonPath?: string;
        missing?: string[];
        detail?: string;
        error?: string;
      }>;
      repairBackendDeps: () => Promise<{ ok: boolean; venvPython?: string; error?: string }>;
      onBackendDepsProgress: (
        cb: (payload: { phase: string; line?: string; pct?: number }) => void,
      ) => () => void;

      listAvatars: () => Promise<{ ok: boolean; avatars: AvatarItem[] }>;
      createAvatar: (payload: {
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
      }) => Promise<{ ok: boolean; avatar?: AvatarItem; error?: string }>;
      updateAvatar: (payload: {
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
      }) => Promise<{ ok: boolean; avatar?: AvatarItem; error?: string }>;
      deleteAvatar: (id: string) => Promise<{ ok: boolean; error?: string }>;
      getToolsStatus: () => Promise<{ ok: boolean; tools: ToolStatusItem[]; error?: string }>;
      getToolsRegistry: () => Promise<{ ok: boolean; tools: Array<{ name: string; description: string; category: string; is_meta: boolean }>; error?: string }>;
      getToolsPolicy: () => Promise<{
        ok: boolean;
        tools_enabled: Record<string, boolean>;
        tools_options?: ToolsOptionsPayload;
        error?: string;
      }>;
      saveToolsPolicy: (payload: ToolsPolicy) => Promise<{
        ok: boolean;
        tools_enabled?: Record<string, boolean>;
        tools_options?: ToolsOptionsPayload;
        error?: string;
      }>;
      installTool: (payload: { requestId: string; toolId: string }) => Promise<{ ok: boolean; error?: string }>;
      onToolInstallProgress: (cb: (payload: ToolInstallProgress) => void) => () => void;

      listSessions: (avatarId?: string) => Promise<{
        ok: boolean;
        sessions: Array<{
          session_id: string;
          avatar_id: string | null;
          avatar_name?: string | null;
          session_name: string | null;
          updated_at: number;
          created_at?: number;
          pinned?: boolean;
          archived?: boolean;
          execution_state?: "idle" | "running" | "interrupted" | "failed";
          provider?: string;
          model?: string;
          session_mode?: "code_dev" | "daily_office";
          harness_phase?: "explore" | "read" | "author";
          read_files_count?: number;
        }>;
      }>;
      getSessionLoopReview: (sessionId: string, refresh?: boolean) => Promise<{
        ok: boolean;
        review?: {
          session_id: string;
          generated_at: string;
          schema_version: number;
          overall: number;
          dimensions: Array<{
            key: string; label: string; raw_score: number;
            score: number; evidence: string; rationale: string;
          }>;
          findings: Array<{ key: string; impact: string; repair: string; verification: string }>;
          observations_available?: boolean;
          messages_available?: boolean;
        };
        error?: string;
      }>;
      interruptSession: (sessionId: string) => Promise<{ ok: boolean; session_id?: string; error?: string }>;
      loadRuntimeConfig: () => Promise<{
        ok: boolean;
        max_tool_rounds: number;
        max_taskspaces: number;
        auto_resume_on_exhaustion: boolean;
        max_auto_resumes: number;
        tool_search_mode?: "off" | "auto" | "always";
        tool_search_auto_schema_token_threshold?: number;
        tool_search_threshold_strategy?: "adaptive" | "manual";
        tool_search_context_budget_ratio?: number;
        stall_detect_silence_seconds?: number;
        stall_auto_nudge_enabled?: boolean;
        stall_auto_nudge_after_seconds?: number;
        stall_auto_nudge_max_per_session?: number;
        llm_stall_patience_enabled?: boolean;
        llm_stall_patience_max_attempts?: number;
        llm_stall_patience_budget_seconds?: number;
        unattended_enabled?: boolean;
        unattended_max_continuations_per_session?: number;
        unattended_max_wall_clock_hours?: number;
        unattended_stall_continue_after_seconds?: number;
        unattended_auto_resume_exhausted?: boolean;
        unattended_auto_resume_interrupted?: boolean;
        max_tokens_per_session?: number;
        max_tokens_per_turn?: number;
        live_reattach_enabled?: boolean;
        ops_tools_enabled?: boolean;
        async_tools_enabled?: boolean;
        async_patience?: "immediate" | "10s" | "15s" | "30s" | "never";
        async_tool_patience?: Record<string, "immediate" | "10s" | "15s" | "30s" | "never">;
        error?: string;
      }>;
      saveRuntimeConfig: (payload: {
        max_tool_rounds?: number;
        max_taskspaces?: number;
        auto_resume_on_exhaustion?: boolean;
        max_auto_resumes?: number;
        tool_search_mode?: "off" | "auto" | "always";
        tool_search_auto_schema_token_threshold?: number;
        tool_search_threshold_strategy?: "adaptive" | "manual";
        tool_search_context_budget_ratio?: number;
        max_tokens_per_session?: number;
        max_tokens_per_turn?: number;
        stall_detect_silence_seconds?: number;
        stall_auto_nudge_enabled?: boolean;
        stall_auto_nudge_after_seconds?: number;
        stall_auto_nudge_max_per_session?: number;
        llm_stall_patience_enabled?: boolean;
        llm_stall_patience_max_attempts?: number;
        llm_stall_patience_budget_seconds?: number;
        unattended_enabled?: boolean;
        unattended_max_continuations_per_session?: number;
        unattended_max_wall_clock_hours?: number;
        unattended_stall_continue_after_seconds?: number;
        unattended_auto_resume_exhausted?: boolean;
        unattended_auto_resume_interrupted?: boolean;
        ops_tools_enabled?: boolean;
        async_tools_enabled?: boolean;
        async_patience?: "immediate" | "10s" | "15s" | "30s" | "never";
        async_tool_patience?: Record<string, "immediate" | "10s" | "15s" | "30s" | "never">;
      }) => Promise<{ ok: boolean; error?: string }>;
      searchSessions: (payload: { q: string; avatarId?: string }) => Promise<{
        ok: boolean;
        hits?: Array<{ session_id: string; snippet: string }>;
        error?: string;
      }>;
      createSession: (payload: {
        avatar_id?: string;
        name?: string;
        inherit_from_session_id?: string;
        session_mode?: "code_dev" | "daily_office";
        provider?: string;
        model?: string;
      }) => Promise<{
        ok: boolean;
        session_id?: string;
        inherited?: boolean;
        session_mode?: "code_dev" | "daily_office";
        error?: string;
      }>;
      renameSession: (payload: { sessionId: string; name: string }) => Promise<{ ok: boolean; error?: string }>;
      deleteSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
      deleteSessionsBatch: (sessionIds: string[]) => Promise<{ ok: boolean; deleted?: string[]; failed?: string[]; error?: string }>;
      pinSession: (payload: { sessionId: string; pinned: boolean }) => Promise<{ ok: boolean; pinned?: boolean; error?: string }>;
      setSessionModel: (payload: { sessionId: string; provider: string; model: string }) => Promise<{ ok: boolean; provider?: string; model?: string; error?: string }>;
      setSessionHarness: (payload: {
        sessionId: string;
        harnessId: string | null;
        options?: Record<string, unknown>;
      }) => Promise<{
        ok: boolean;
        harness_id?: string | null;
        harness_thread_id?: string | null;
        error?: string;
      }>;
      switchSessionHarness: (payload: {
        sessionId: string;
        harnessId: string;
        strategy?: string;
        manualContext?: string;
      }) => Promise<{
        ok: boolean;
        session_id?: string;
        switch?: {
          ok?: boolean;
          from?: string | null;
          to?: string;
          strategy?: string;
          handoff_id?: string | null;
          native_thread_id?: string | null;
          notes?: string | null;
        };
        error?: string;
      }>;
      loadLayout: () => Promise<{
        ok: boolean;
        panes: Array<{
          id: string;
          avatarId: string | null;
          sessionId: string;
          modelProvider: string;
          modelName: string;
        }>;
        activePaneId: string;
        theme?: string;
        locale?: string;
      }>;
      saveUiPrefs: (payload: {
        theme?: "dark" | "light" | "dim";
        locale?: "zh" | "en";
      }) => Promise<{ ok: boolean; error?: string }>;
      getSystemLocale: () => Promise<string>;
      saveLayout: (payload: {
        panes?: Array<{
          id: string;
          avatarId: string | null;
          sessionId: string;
          modelProvider: string;
          modelName: string;
        }>;
        activePaneId?: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      forkSession: (payload: { sessionId: string }) => Promise<{ ok: boolean; session_id?: string; session_name?: string; error?: string }>;
      continueFromMessage: (payload: { sessionId: string; messageId: string }) => Promise<{ ok: boolean; session_id?: string; session_name?: string; workspace_mode?: string; error?: string; detail?: string }>;
      archiveSessions: (payload: { sessionId: string; avatarId?: string | null }) => Promise<{ ok: boolean; archived_count?: number; error?: string }>;
      listTaskspaces: (sessionId: string) => Promise<{ ok: boolean; workspaces: TaskspaceItem[]; error?: string }>;
      addTaskspace: (payload: { sessionId: string; path?: string; label?: string }) => Promise<{ ok: boolean; workspace?: TaskspaceItem; error?: string }>;
      removeTaskspace: (payload: { sessionId: string; taskspaceId: string }) => Promise<{ ok: boolean; error?: string }>;
      renameTaskspace: (payload: { sessionId: string; taskspaceId: string; label: string }) => Promise<{ ok: boolean; workspace?: TaskspaceItem; error?: string }>;
      chooseDirectory: () => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
      chooseFiles: (options?: { filters?: { name: string; extensions: string[] }[] }) => Promise<{ ok: boolean; paths?: string[]; canceled?: boolean; error?: string }>;
      getPathForFile: (file: File) => string;
      listTaskspaceFiles: (payload: { sessionId: string; taskspaceId: string; path?: string }) => Promise<{
        ok: boolean;
        files: TaskspaceFileItem[];
        truncated?: boolean;
        total_seen?: number;
        error?: string;
      }>;
      readTaskspaceFile: (payload: { sessionId: string; taskspaceId: string; path: string }) => Promise<{
        ok: boolean;
        name?: string;
        path?: string;
        absolute_path?: string;
        content?: string;
        truncated?: boolean;
        size?: number;
        mime_type?: string;
        preview_kind?: "text" | "markdown" | "code" | "image" | "pdf" | "office" | "video" | "binary";
        is_binary?: boolean;
        preview_supported?: boolean;
        error?: string;
      }>;
      loadSessionMessages: (sessionId: string) => Promise<{
        ok: boolean;
        messages: Array<{
          id?: string;
          role: "user" | "assistant" | "tool" | "system";
          content: string;
          agent_id?: string;
          avatar_name?: string;
          avatar_url?: string;
          provider?: string;
          model?: string;
          quoted_message_id?: string;
          quoted_content?: string;
          timestamp?: number;
          attachments?: Array<{ name?: string; mime_type?: string; size?: number; data_url?: string }>;
          forwarded_history?: ForwardedHistoryCard;
          system_notice?: boolean;
          metadata?: Record<string, unknown>;
        }>;
        error?: string;
      }>;
      loadSessionMessagesPage: (
        sessionId: string,
        options?: { tailRounds?: number; tailLimit?: number; beforeIndex?: number; limit?: number }
      ) => Promise<{
        ok: boolean;
        messages: Array<{
          id?: string;
          role: "user" | "assistant" | "tool" | "system";
          content: string;
          agent_id?: string;
          avatar_name?: string;
          avatar_url?: string;
          provider?: string;
          model?: string;
          quoted_message_id?: string;
          quoted_content?: string;
          timestamp?: number;
          attachments?: Array<{ name?: string; mime_type?: string; size?: number; data_url?: string }>;
          forwarded_history?: ForwardedHistoryCard;
          system_notice?: boolean;
          metadata?: Record<string, unknown>;
        }>;
        start_index?: number;
        total_count?: number;
        has_older?: boolean;
        error?: string;
      }>;
      forkAvatar: (payload: { sessionId: string; name: string; role?: string }) => Promise<{ ok: boolean; avatar?: AvatarItem; error?: string }>;
      generateAvatar: (payload: { description: string }) => Promise<{ ok: boolean; avatar?: AvatarItem; error?: string }>;

      listGroups: () => Promise<{ ok: boolean; groups: GroupItem[] }>;
      createGroup: (payload: { name: string; avatar_ids: string[]; routing?: string }) => Promise<{ ok: boolean; group?: GroupItem; error?: string }>;
      updateGroup: (payload: { id: string; name?: string; avatar_ids?: string[]; routing?: string }) => Promise<{ ok: boolean; group?: GroupItem; error?: string }>;
      deleteGroup: (id: string) => Promise<{ ok: boolean; error?: string }>;

      loadConfig: () => Promise<LoadConfigResult>;
      loadWorkspaceConfig: () => Promise<{
        ok: boolean;
        workspaceDir?: string;
        resolvedPath?: string;
        error?: string;
      }>;
      saveWorkspaceConfig: (payload: {
        workspaceDir: string;
      }) => Promise<{
        ok: boolean;
        workspaceDir?: string;
        resolvedPath?: string;
        changed?: boolean;
        error?: string;
      }>;
      agxAccountLoginStart: () => Promise<{
        ok: boolean;
        device_id?: string;
        open_url?: string;
        error?: string;
      }>;
      agxAccountLoginCancel: () => Promise<{ ok: boolean }>;
      agxAccountLogout: () => Promise<{ ok: boolean }>;
      loadAgxAccount: () => Promise<{
        ok: boolean;
        loggedIn?: boolean;
        email?: string;
        displayName?: string;
      }>;
      onAgxAccountChanged: (cb: (payload: { email: string; displayName: string }) => void) => () => void;
      onAgxAccountLoginTimeout: (cb: () => void) => () => void;
      loadEnterpriseAccount: () => Promise<{
        ok: boolean;
        loggedIn?: boolean;
        email?: string;
        displayName?: string;
        portalUrl?: string;
        traceUpload?: boolean;
        traceContent?: boolean;
      }>;
      setEnterpriseTraceUpload: (payload: { enabled: boolean }) => Promise<{
        ok: boolean;
        traceUpload?: boolean;
        error?: string;
      }>;
      enterpriseLoginStart: (payload: { portalUrl?: string }) => Promise<{
        ok: boolean;
        verification_url?: string;
        error?: string;
      }>;
      enterpriseLoginCancel: () => Promise<{ ok: boolean }>;
      enterpriseLogout: () => Promise<{ ok: boolean }>;
      onEnterpriseAccountChanged: (
        cb: (payload: {
          loggedIn: boolean;
          email: string;
          displayName: string;
          portalUrl: string;
        }) => void,
      ) => () => void;
      onEnterpriseLoginFailed: (cb: (payload: { error: string }) => void) => () => void;
      onEnterpriseLoginTimeout: (cb: () => void) => () => void;
      maGetSession: (sessionId: string) => Promise<
        | { ok: true; status: number; data: Record<string, unknown> }
        | { ok: false; status: number; code: string; message: string }
      >;
      maCreateSession: (payload: { agentId: string; environmentId?: string; title?: string }) => Promise<
        | { ok: true; status: number; data: Record<string, unknown> }
        | { ok: false; status: number; code: string; message: string }
      >;
      maListEvents: (sessionId: string, afterSeq?: number, limit?: number) => Promise<
        | { ok: true; status: number; data: { data: unknown[]; has_more: boolean; next_after_seq: number } }
        | { ok: false; status: number; code: string; message: string }
      >;
      maPostEvents: (sessionId: string, events: unknown[]) => Promise<
        | { ok: true; status: number; data: unknown }
        | { ok: false; status: number; code: string; message: string }
      >;
      maStreamOpen: (
        streamId: string,
        sessionId: string,
        afterSeq: number,
      ) => Promise<{ ok: true } | { ok: false; code: string }>;
      maStreamClose: (streamId: string) => Promise<{ ok: true }>;
      onMaStreamFrame: (
        cb: (payload: { streamId: string; id: number | null; event: string; data: unknown }) => void,
      ) => () => void;
      onMaStreamState: (
        cb: (payload: { streamId: string; state: string; code?: string; message?: string }) => void,
      ) => () => void;
      updateSplashStage: (
        stage:
          | "initializing"
          | "backend-starting"
          | "backend-waiting"
          | "pinging-remote"
          | "loading-ui"
          | "preloading-core"
          | "restoring-session"
          | "ready"
      ) => Promise<{ ok: boolean }>;
      getSplashPreloadEnabled: () => Promise<{ enabled: boolean }>;
      preloadCoreData: (payload: {
        avatarId?: string;
        sessionId?: string;
      }) => Promise<{
        ok: boolean;
        avatars: { ok: boolean; avatars: AvatarItem[] };
        sessions: { ok: boolean; sessions: Array<Record<string, unknown>> };
        groups: { ok: boolean; groups: Array<Record<string, unknown>> };
        taskspaces: { ok: boolean; workspaces: TaskspaceItem[]; error?: string };
        messages: { ok: boolean; messages: Array<Record<string, unknown>>; error?: string };
      }>;
      startupRendererReady: () => Promise<{ ok: boolean; duplicate?: boolean }>;
      loadMetaSoul: () => Promise<{ ok: boolean; content: string; error?: string }>;
      saveMetaSoul: (payload: { content: string }) => Promise<{ ok: boolean; error?: string }>;
      loadMetaIdentity: () => Promise<{ ok: boolean; content: string; error?: string }>;
      saveMetaIdentity: (payload: { content: string }) => Promise<{ ok: boolean; error?: string }>;
      aiAssistComplete: (payload: {
        systemPrompt: string;
        userPrompt: string;
        provider?: string;
        apiKey?: string;
        baseUrl?: string;
        model?: string;
      }) => Promise<{ ok: boolean; content?: string; error?: string }>;
      listMetaWorkspaceHistory: (payload: {
        kind: "identity" | "soul";
      }) => Promise<{
        ok: boolean;
        items?: Array<{ id: string; savedAt: string; preview: string }>;
        error?: string;
      }>;
      restoreMetaWorkspaceHistory: (payload: {
        kind: "identity" | "soul";
        id: string;
      }) => Promise<{ ok: boolean; content?: string; error?: string }>;
      openMetaWorkspaceFile: (payload: { kind: "identity" | "soul" }) => Promise<{ ok: boolean; error?: string }>;
      loadUserMd: () => Promise<{ ok: boolean; content: string; error?: string }>;
      saveUserMd: (payload: { content: string }) => Promise<{ ok: boolean; error?: string }>;
      loadAvatarSoul: (payload: { avatarId: string }) => Promise<{ ok: boolean; content: string; error?: string }>;
      saveAvatarSoul: (payload: {
        avatarId: string;
        content: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      loadComputerUseConfig: () => Promise<{ ok: boolean; config?: ComputerUseConfig; error?: string }>;
      saveComputerUseConfig: (payload: ComputerUseConfig) => Promise<{ ok: boolean; error?: string }>;
      loadBrowserControlConfig: () => Promise<{ ok: boolean; config?: BrowserControlConfig; error?: string }>;
      saveBrowserControlConfig: (payload: BrowserControlConfig) => Promise<{ ok: boolean; error?: string }>;
      loadCodeIndexConfig: () => Promise<{
        ok: boolean;
        config?: {
          enabled: boolean;
          backend: string;
          preload_model: boolean;
          max_index_memory_mb: number;
          semble: {
            search_mode: string;
            default_top_k: number;
            include_text_files: boolean;
            model: string;
          };
        };
        error?: string;
      }>;
      saveCodeIndexConfig: (payload: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
      openCodeIndexModelCache: () => Promise<{ ok: boolean; path?: string; error?: string }>;
      loadTrinityConfig: () => Promise<{ ok: boolean; config?: TrinityConfig; error?: string }>;
      saveTrinityConfig: (payload: TrinityConfig) => Promise<{ ok: boolean; error?: string }>;
      loadTurnArchiveConfig: () => Promise<{ ok: boolean; config?: TurnArchiveConfig; error?: string }>;
      saveTurnArchiveConfig: (payload: TurnArchiveConfig) => Promise<{ ok: boolean; error?: string }>;
      loadAutomationConfig: () => Promise<{ ok: boolean; config?: AutomationConfig; error?: string }>;
      saveAutomationConfig: (payload: Partial<AutomationConfig>) => Promise<{ ok: boolean; error?: string }>;
      notifyTaskComplete: (payload: {
        title: string;
        body: string;
        paneId?: string;
        sessionId?: string;
        showBanner: boolean;
        playSound: boolean;
      }) => Promise<{ ok: boolean; skipped?: boolean; error?: string }>;
      onDesktopNotifyActivate: (cb: (payload: { paneId?: string; sessionId?: string }) => void) => () => void;
      writeWorkspacePerfLog: (payload: unknown) => Promise<{ ok: boolean; path?: string }>;
      confirmDialog: (payload: {
        title?: string;
        message: string;
        detail?: string;
        confirmText?: string;
        cancelText?: string;
        destructive?: boolean;
      }) => Promise<{ ok: boolean; confirmed: boolean; error?: string }>;
      exportMessagesPdf: (payload: {
        html: string;
        defaultFileName?: string;
      }) => Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>;
      loadAutomationTasks: () => Promise<{ ok: boolean; tasks: AutomationTaskData[]; error?: string }>;
      saveAutomationTask: (task: AutomationTaskData) => Promise<{ ok: boolean; error?: string }>;
      deleteAutomationTask: (
        taskIdOrOpts: string | { taskId: string; removeCrontaskDir?: boolean },
      ) => Promise<{ ok: boolean; error?: string }>;
      automationCrontaskDirInfo: (
        taskId: string,
      ) => Promise<{ ok: boolean; path: string; exists: boolean }>;
      cancelAutomationTaskRun: (taskId: string) => Promise<{ ok: boolean; error?: string }>;
      readAutomationTaskLog: (
        payload: string | { taskId: string; tail?: number },
      ) => Promise<{
        ok: boolean;
        error?: string;
        path: string;
        lines: string[];
        truncated?: boolean;
        empty?: boolean;
      }>;
      runAutomationTaskNow: (
        payload: string | { taskId: string; sessionId?: string },
      ) => Promise<{ ok: boolean; error?: string }>;
      loadSkillInstallPolicy: () => Promise<{ ok: boolean; config?: SkillInstallPolicyConfig; error?: string }>;
      saveSkillInstallPolicy: (payload: SkillInstallPolicyConfig) => Promise<{ ok: boolean; error?: string }>;
      loadEmailConfig: () => Promise<{ ok: boolean; config: EmailConfig; error?: string }>;
      loadMcpStatus: (sessionId: string) => Promise<McpStatusResult>;
      importMcpConfig: (payload: { sessionId: string; sourcePath: string }) => Promise<{
        ok: boolean;
        imported?: string[];
        skipped?: string[];
        total_imported?: number;
        total_servers?: number;
        error?: string;
      }>;
      getMcpSettings: () => Promise<{
        ok: boolean;
        extra_search_paths?: string[];
        auto_connect?: string[];
        disabled_tools?: Record<string, string[]>;
        skip_default_names?: string[];
        default_entry_names?: string[];
        error?: string;
      }>;
      putMcpSettings: (payload: {
        extraSearchPaths: string[];
        disabledTools?: Record<string, string[]>;
        skipDefaultNames?: string[];
      }) => Promise<{
        ok: boolean;
        extra_search_paths?: string[];
        skip_default_names?: string[];
        default_entry_names?: string[];
        error?: string;
      }>;
      mcpDiscover: () => Promise<{
        ok: boolean;
        count?: number;
        hits?: Array<Record<string, unknown>>;
        error?: string;
      }>;
      mcpGetRaw: (payload?: { path?: string }) => Promise<{
        ok: boolean;
        path?: string;
        format?: string;
        text?: string;
        parse_ok?: boolean;
        parse_error?: string;
        line?: number | null;
        column?: number | null;
        error?: string;
      }>;
      mcpPutRaw: (payload: { path: string; text: string }) => Promise<{
        ok: boolean;
        path?: string;
        format?: string;
        error?: string;
      }>;
      mcpGatewayRegistry: (payload: { baseUrl: string; token: string }) => Promise<{
        ok: boolean;
        data?: unknown;
        error?: string;
      }>;
      mcpMarketplaceList: (payload?: {
        category?: string;
        search?: string;
        page?: number;
        pageSize?: number;
        isHosted?: boolean;
        isVerified?: boolean;
      }) => Promise<{
        ok: boolean;
        page?: number;
        page_size?: number;
        total_count?: number;
        items?: Array<Record<string, unknown>>;
        error?: string;
      }>;
      mcpMarketplaceDetail: (payload: { serverId: string }) => Promise<{
        ok: boolean;
        item?: Record<string, unknown>;
        error?: string;
      }>;
      mcpMarketplaceInstall: (payload: { serverId: string; env?: Record<string, string> }) => Promise<{
        ok: boolean;
        installed?: string[];
        updated?: string[];
        error?: string;
      }>;
      nativeConnectorStatus: (id: string) => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
        account?: string;
        health?: "connected" | "degraded" | "disconnected";
        mcpConfigured?: boolean;
        mcpAuthOk?: boolean;
      }>;
      nativeConnectorTmeetLogin: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
      }>;
      nativeConnectorTmeetLogout: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
      }>;
      nativeConnectorGithubLogin: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
        account?: string;
        health?: "connected" | "degraded" | "disconnected";
        mcpConfigured?: boolean;
        mcpAuthOk?: boolean;
      }>;
      nativeConnectorGithubLogout: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
        account?: string;
        health?: "connected" | "degraded" | "disconnected";
        mcpConfigured?: boolean;
        mcpAuthOk?: boolean;
      }>;
      nativeConnectorGithubCancel: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
      }>;
      nativeConnectorFeishuLogin: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
        account?: string;
      }>;
      nativeConnectorFeishuLogout: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
        account?: string;
      }>;
      nativeConnectorFeishuCancel: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
      }>;
      nativeConnectorWecomLogin: (payload: {
        mode?: "qrcode" | "manual";
        botId?: string;
        botSecret?: string;
      }) => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
      }>;
      nativeConnectorWecomLogout: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
      }>;
      nativeConnectorWecomCancel: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
      }>;
      nativeConnectorQqmailLogin: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
        account?: string;
      }>;
      nativeConnectorQqmailLogout: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
        account?: string;
      }>;
      nativeConnectorQqmailCancel: () => Promise<{
        ok: boolean;
        available: boolean;
        connected: boolean;
        label: string;
        error?: string;
      }>;
      nativeConnectorTapdConfigure: (payload: {
        sessionId: string;
        accessToken: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      onNativeConnectorTmeetProgress: (
        callback: (payload: {
          phase: "installing" | "opening_browser" | "waiting" | "success" | "disconnected" | "error";
        }) => void,
      ) => () => void;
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
      ) => () => void;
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
      ) => () => void;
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
      ) => () => void;
      onNativeConnectorQqmailProgress: (
        callback: (payload: {
          phase: "installing" | "opening_browser" | "waiting" | "success" | "disconnected" | "error";
          authUrl?: string;
        }) => void,
      ) => () => void;
      resolveLocalPath: (path: string) => Promise<{
        ok: boolean;
        resolvedPath?: string;
        isDirectory?: boolean;
        isFile?: boolean;
        error?: string;
      }>;
      shellOpenPath: (path: string) => Promise<{ ok: boolean; error?: string }>;
      shellShowItemInFolder: (path: string) => Promise<{ ok: boolean; error?: string }>;
      copyLocalFileAs: (payload: { sourcePath: string }) => Promise<{
        ok: boolean;
        canceled?: boolean;
        path?: string;
        error?: string;
      }>;
      connectMcp: (payload: { sessionId: string; name: string }) => Promise<{ ok: boolean; error?: string }>;
      disconnectMcp: (payload: { sessionId: string; name: string }) => Promise<{ ok: boolean; error?: string }>;
      /** MCP OAuth：server 名 → 是否已有令牌（仅布尔，令牌不出主进程）。旧主进程可能缺失。 */
      mcpOauthState?: (payload: { names: string[] }) => Promise<{
        ok: boolean;
        authorized: Record<string, boolean>;
        error?: string;
      }>;
      /** MCP OAuth：清除令牌以便重新授权（保留 DCR 客户端）。 */
      mcpOauthReset?: (payload: { name: string }) => Promise<{ ok: boolean; reset?: boolean; error?: string }>;
      saveUserMode: (mode: "pro" | "lite") => Promise<{ ok: boolean }>;
      saveOnboardingCompleted: (completed: boolean) => Promise<{ ok: boolean }>;
      saveRunMode: (mode: "ask" | "allowlist" | "auto") => Promise<{ ok: boolean }>;
      saveEmailConfig: (payload: EmailConfig) => Promise<{ ok: boolean; error?: string }>;
      testEmailConfig: (payload: {
        config: EmailConfig;
        toEmail?: string;
      }) => Promise<{ ok: boolean; error?: string; message?: string }>;
      saveProvider: (payload: {
        name: string;
        apiKey?: string;
        baseUrl?: string;
        model?: string;
        models?: string[];
        enabled?: boolean;
        dropParams?: boolean;
        displayName?: string;
        interface?: "openai" | "ollama";
      }) => Promise<{ ok: boolean }>;
      setDefaultProvider: (name: string) => Promise<{ ok: boolean }>;
      deleteProvider: (name: string) => Promise<{ ok: boolean }>;
      validateKey: (payload: {
        provider: string;
        apiKey: string;
        baseUrl?: string;
      }) => Promise<ValidateKeyResult>;
      fetchModels: (payload: {
        provider: string;
        apiKey: string;
        baseUrl?: string;
      }) => Promise<FetchModelsResult>;
      /** Main-process favicon fetch (honors HTTPS_PROXY; renderer <img> does not). */
      fetchFavicon: (payload: {
        url?: string;
        domain?: string;
        size?: number;
      }) => Promise<
        | { ok: true; dataUrl: string; host: string }
        | { ok: false; error: string }
      >;
      healthCheckModel: (payload: {
        provider: string;
        apiKey: string;
        baseUrl?: string;
        model: string;
      }) => Promise<HealthCheckResult>;

      saveConfig: (payload: {
        provider?: string;
        model?: string;
        apiKey?: string;
        activeProvider?: string;
        activeModel?: string;
      }) => Promise<{ ok: boolean; path: string }>;
      nativeSay: (text: string) => Promise<{ ok: boolean; reason?: string }>;

      loadSkills: () => Promise<SkillListResult>;
      loadSkillDetail: (args: { name: string }) => Promise<SkillDetailResult>;
      refreshSkills: () => Promise<SkillRefreshResult>;
      getSkillSettings: () => Promise<SkillSettingsResult>;
      getGuardSettings: () => Promise<GuardSettingsResult>;
      putGuardSettings: (payload: {
        version?: number;
        scan_mode?: string;
        llm_verify?: boolean;
        ignored?: string[];
        add_ignore?: string;
        remove_ignore?: string;
      }) => Promise<GuardSettingsResult>;
      guardScanSkill: (payload: {
        skill_path?: string;
        markdown?: string;
        skill_name?: string;
        mode?: string;
      }) => Promise<GuardScanResult>;
      guardScanAll: (payload?: { include_ignored?: boolean }) => Promise<GuardScanAllResult>;
      skillSnapshot: (payload: {
        base_dir: string;
        trigger?: string;
        skill_name?: string;
      }) => Promise<SkillSnapshotCreateResult>;
      skillSnapshotsList: (payload: { base_dir: string }) => Promise<SkillSnapshotsListResult>;
      skillSnapshotRestore: (payload: {
        base_dir: string;
        snapshot_id: string;
      }) => Promise<SkillSnapshotRestoreResult>;
      putSkillSettings: (payload: {
        presetPaths: Array<{ id: string; enabled: boolean }>;
        customPaths: Array<{ path: string; enabled: boolean } | string>;
        preferredSources?: Record<string, string>;
        disabledSkills?: string[];
        residentSkills?: string[];
      }) => Promise<SkillSettingsResult>;

      loadBundles: () => Promise<BundleListResult>;
      installBundle: (args: {
        sourcePath: string;
        acknowledgeHighRisk?: boolean;
        confirmNonHighRisk?: boolean;
      }) => Promise<BundleInstallResult>;
      installBundlePreview: (args: { sourcePath: string }) => Promise<BundleInstallPreviewResult>;
      uninstallBundle: (args: { name: string }) => Promise<BundleUninstallResult>;

      searchRegistry: (args: { q: string }) => Promise<RegistrySearchResult>;
      searchSkillHub: (args: { q: string }) => Promise<SkillHubSearchResult>;
      loadLocalImageDataUrl: (path: string) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
      exportCanvasFrameImage: (payload: {
        html: string;
        width: number;
        height: number;
        format: "png" | "jpeg";
        scale: number;
        baseName: string;
        savePath?: string;
      }) => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
      exportCanvasZip: (payload: {
        files: { path: string; zipName?: string }[];
        extraText?: { name: string; content: string }[];
        baseName: string;
        savePath?: string;
      }) => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
      exportSourceZip: (payload: {
        action?: "plan" | "export";
        source?: "dialog" | "workspace";
        rootPath?: string;
        workspaceRoot?: string;
        releasedPaths?: string[];
        savePath?: string;
      }) => Promise<{
        ok: boolean;
        canceled?: boolean;
        error?: string;
        rootPath?: string;
        rootLabel?: string;
        path?: string;
        packageSha256?: string;
        entryCount?: number;
        totalBytes?: number;
        releasedPaths?: string[];
        skipped?: { relativePath: string; reason: string }[];
        plan?: {
          included: { zipName: string; relativePath: string; sizeBytes: number; released?: boolean }[];
          skipped: { relativePath: string; reason: string }[];
          totalBytes: number;
          releasedPaths: string[];
        };
      }>;
      importCanvasPackage: () => Promise<{
        ok: boolean;
        canceled?: boolean;
        rootDir?: string;
        manifest?: unknown;
        error?: string;
      }>;
      listEnterpriseCases: () => Promise<{
        ok: boolean;
        cases?: { id: string; title: string; summary: string; sourceRepo: string; status: string }[];
        error?: string;
      }>;
      fetchEnterpriseCase: (caseId: string) => Promise<{
        ok: boolean;
        rootDir?: string;
        manifest?: unknown;
        error?: string;
      }>;
      submitEnterpriseCase: (payload: {
        title: string;
        summary: string;
        sourceRepo: string;
        manifest: unknown;
        files: { path: string; zipName: string }[];
      }) => Promise<{ ok: boolean; id?: string; status?: string; error?: string }>;
      writeLocalTextFile: (payload: {
        path: string;
        content: string;
        expectedMtimeMs?: number;
        eol?: "lf" | "crlf";
      }) => Promise<{ ok: boolean; size?: number; mtimeMs?: number; error?: string; code?: string }>;
      readLocalTextFile: (path: string) => Promise<{ ok: boolean; content?: string; size?: number; error?: string }>;
      /** Stat a local path for size/mtime without reading file contents. */
      statLocalPath: (path: string) => Promise<{
        ok: boolean;
        size?: number;
        isDirectory?: boolean;
        mtimeMs?: number;
        error?: string;
      }>;
      /** Mount external paths into the session default workspace (reference/copy/link). */
      linkIntoSessionWorkspace: (payload: {
        sessionId: string;
        sources: string[];
        mode?: TaskspaceMountMode;
        /** When true, skip covering-reference guard for mode=link (user-initiated). */
        explicit?: boolean;
      }) => Promise<{
        ok: boolean;
        defaultDir?: string;
        homeDir?: string;
        linked?: number;
        created?: string[];
        failed?: string[];
        mode?: TaskspaceMountMode;
        error?: string;
      }>;
      unlinkFromSessionWorkspace: (payload: {
        sessionId: string;
        sources: string[];
      }) => Promise<{
        ok: boolean;
        defaultDir?: string;
        unlinked?: number;
        failed?: string[];
        error?: string;
      }>;
      copyIntoSessionWorkspace: (payload: {
        sessionId: string;
        sources: string[];
      }) => Promise<{
        ok: boolean;
        defaultDir?: string;
        linked?: number;
        created?: string[];
        failed?: string[];
        error?: string;
      }>;
      diffSessionWorkspaceCopy: (payload: {
        sessionId: string;
        name: string;
      }) => Promise<{
        ok: boolean;
        name?: string;
        source_path?: string;
        added?: string[];
        modified?: string[];
        deleted?: string[];
        source_drifted?: boolean;
        error?: string;
      }>;
      applySessionWorkspaceCopy: (payload: {
        sessionId: string;
        name: string;
        force?: boolean;
      }) => Promise<{
        ok: boolean;
        applied?: string[];
        source_drifted?: boolean;
        error?: string;
      }>;
      /** Write chat attachments as real files under <default>/attachments/. */
      materializeSessionAttachments: (payload: {
        sessionId: string;
        files: Array<{
          name?: string;
          path?: string;
          dataBase64?: string;
          dataUrl?: string;
        }>;
      }) => Promise<{
        ok: boolean;
        defaultDir?: string;
        attachDir?: string;
        files?: Array<{ name: string; path: string }>;
        error?: string;
      }>;
      /** Legacy: symlink artifact paths into the session default workspace. */
      stageSessionArtifacts: (payload: {
        sessionId: string;
        paths: string[];
      }) => Promise<{
        ok: boolean;
        stagingDir?: string;
        homeDir?: string;
        linked?: number;
        error?: string;
      }>;
      loadLocalFileDataUrl: (path: string) => Promise<{
        ok: boolean;
        dataUrl?: string;
        mime?: string;
        size?: number;
        error?: string;
      }>;
      resolveLocalMediaUrl: (path: string) => Promise<{
        ok: boolean;
        url?: string;
        mime?: string;
        error?: string;
      }>;
      installFromSkillHub: (args: { slug: string }) => Promise<{
        ok: boolean;
        name?: string;
        slug?: string;
        installed_path?: string;
        source?: string;
        error?: string;
        error_code?: string;
        fallback_to_agent?: boolean;
        scan_summary?: unknown;
      }>;
      installFromRegistry: (args: {
        source: string;
        name: string;
        owner?: string;
        acknowledgeHighRisk?: boolean;
        confirmNonHighRisk?: boolean;
      }) => Promise<RegistryInstallResult>;
      installFromRegistryPreview: (args: { source: string; name: string; owner?: string }) => Promise<RegistryInstallPreviewResult>;
      /** Deterministic full-directory skill install from a GitHub repo tarball. */
      installSkillFromRepo: (args: {
        repo: string;
        skill: string;
        branch?: string;
        overwrite?: boolean;
        acknowledgeHighRisk?: boolean;
      }) => Promise<RepoSkillInstallResult>;
      /** One-click skill uninstall (only under ~/.agenticx/skills). */
      uninstallSkill: (args: { name: string; source?: string }) => Promise<SkillUninstallResult>;

      terminalSpawn: (payload: {
        id: string;
        cwd: string;
        cols?: number;
        rows?: number;
        tabId?: string;
        shellOnly?: boolean;
      }) => Promise<{ ok: boolean; id?: string; error?: string }>;
      terminalBridgeAttach: (payload: {
        id: string;
        sessionId: string;
        baseUrl: string;
        token: string;
        cols?: number;
        rows?: number;
      }) => Promise<{ ok: boolean; id?: string; error?: string }>;
      terminalWrite: (payload: { id: string; data: string }) => Promise<{ ok: boolean }>;
      terminalWriteByTab: (payload: { tabId: string; data: string }) => Promise<{ ok: boolean; id?: string }>;
      terminalWritePtyByTab: (payload: {
        tabId: string;
        data: string;
        requireRegistered?: boolean;
      }) => Promise<{ ok: boolean; id?: string; error?: string }>;
      terminalHasPtyForTab: (payload: {
        tabId: string;
        requireRegistered?: boolean;
      }) => Promise<{ ok: boolean; id?: string }>;
      terminalResize: (payload: { id: string; cols: number; rows: number }) => Promise<{ ok: boolean }>;
      terminalKill: (id: string) => Promise<{ ok: boolean }>;
      onTerminalData: (cb: (payload: { id: string; data: string }) => void) => () => void;
      onTerminalExit: (cb: (payload: { id: string }) => void) => () => void;

      systemSearch: (payload: {
        query: string;
        category?: "all" | "documents" | "applications" | "images" | "folders" | "videos";
      }) => Promise<{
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
      }>;
      systemSearchPreview: (filePath: string) => Promise<{
        ok: boolean;
        kind: "text" | "image" | "metadata";
        content?: string;
        fileUrl?: string;
        truncated?: boolean;
        mtimeMs?: number;
        error?: string;
      }>;
      systemSearchOpen: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
      systemSearchReveal: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
      systemSearchGetInfo: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
      systemSearchOpenWith: (filePath: string) => Promise<{
        ok: boolean;
        hint?: string;
        error?: string;
      }>;
      openExternal: (url: string) => Promise<{ ok: boolean; error?: string }>;
      /** Local HTML preview: open file/url in a window + detached Chromium DevTools. */
      openHtmlPreviewDevTools: (payload: {
        path?: string;
        url?: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      /** Popup / top-level http(s) from iframe → navigate WorkPanel browser in-app. */
      onInAppBrowserOpen: (cb: (url: string) => void) => () => void;
      onNearBrowserAct: (cb: (payload: NearBrowserActPayload) => void) => () => void;
      replyNearBrowserAct: (payload: NearBrowserActResult) => Promise<{ ok: boolean; error?: string }>;
      saveNearBrowserScreenshot: (payload: { dataUrl: string }) => Promise<{
        ok: boolean;
        path?: string;
        error?: string;
      }>;
      extractNearBrowserFrames: (payload: { webContentsId: number; query?: string }) => Promise<{
        ok: boolean;
        text?: string;
        frame_count?: number;
        error?: string;
      }>;
      listChromeCookieProfiles: () => Promise<{
        ok: boolean;
        profiles?: Array<{ id: string; name: string; cookiePath: string }>;
        error?: string;
      }>;
      importChromeCookies: (payload: { profileId: string }) => Promise<{
        ok: boolean;
        imported?: number;
        skipped?: number;
        error?: string;
      }>;
      cuaHelperStatus: () => Promise<{
        ok: boolean;
        result?: Record<string, unknown>;
        error?: string;
        detail?: string;
        degraded?: boolean;
      }>;
      cuaHelperAction: (payload: unknown) => Promise<{
        ok: boolean;
        result?: Record<string, unknown>;
        error?: string;
        detail?: string;
        degraded?: boolean;
      }>;
      cuaHelperPreempt: (payload?: unknown) => Promise<{
        ok: boolean;
        result?: Record<string, unknown>;
        error?: string;
        detail?: string;
        degraded?: boolean;
      }>;
      cuaHelperTrustApp: (payload: unknown) => Promise<{
        ok: boolean;
        result?: Record<string, unknown>;
        error?: string;
        detail?: string;
        degraded?: boolean;
      }>;
      cuaOverlayShow: (payload: unknown) => Promise<{
        ok: boolean;
        count?: number;
        error?: string;
      }>;
      cuaOverlayClear: () => Promise<{ ok: boolean; error?: string }>;
      copyPngToClipboard: (buffer: ArrayBuffer) => Promise<{ ok: boolean; error?: string }>;
      downloadPngToDownloads: (payload: {
        buffer: ArrayBuffer;
        defaultFileName?: string;
      }) => Promise<{ ok: boolean; path?: string; error?: string }>;
    };
  }
}
