import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  MenuItemConstructorOptions,
  nativeImage,
  Notification,
  powerSaveBlocker,
  screen,
  session,
  net as electronNet,
  protocol,
  shell,
  Tray
} from "electron";
import { spawn, ChildProcess, execFile, execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  mergeGatewayAdapters,
  readGatewayAdapterForm,
  type GatewayAdapterForm,
} from "./gateway-adapter-config";
import {
  agxHomeEnvForChildProcess,
  applyConfiguredDataDir,
  defaultAgenticxHomeDir,
  expandAgxVirtualPath,
  getAgxHomeDir,
} from "./agx-home";

// Before app.ready: mitigate Chromium paint corruption (smearing/ghosting) on
// some Windows + NVIDIA (or hybrid GPU) stacks.
// Policy: disable GPU by default on Windows; AGX_DISABLE_GPU=1 also forces it on other OSes.
if (process.platform === "win32" || process.env.AGX_DISABLE_GPU === "1") {
  app.commandLine.appendSwitch("disable-gpu");
  app.disableHardwareAcceleration();
}

// 渲染进程 fetch → 本机 agx（127.0.0.1）若走系统 HTTP/SOCKS 代理，常表现为 TypeError: network error；
// 主进程直连公网的健康检测仍可能成功。Chromium：对环回地址绕过代理。
app.commandLine.appendSwitch("proxy-bypass-list", "<-loopback>");
import path from "node:path";
import net from "node:net";
import os from "node:os";
import fs from "node:fs";
import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import yaml from "js-yaml";
import { extract as extractTar } from "tar";
import { writeStoreZip } from "./zip-store";
import { planSourceExportFromDisk, writeSourceExportPackage } from "./source-export";
import {
  downloadEnterpriseCase,
  extractStoreZip,
  listPublishedEnterpriseCases,
  submitEnterpriseCase,
} from "./canvas-case";
import { isAppLocale, localeFromOsTag, type AppLocale } from "./app-locale";
import {
  closeSplash,
  configureSplashLayoutThemeReader,
  createSplashWindow,
  focusSplashIfOpen,
  onMainWindowDidFinishLoad,
  registerSplashIpcHandlers,
  scheduleSplashForceShowFallback,
  updateSplashStage,
} from "./splash";
import {
  getSystemSearchInfo,
  openSystemSearchPath,
  openSystemSearchWith,
  previewSystemSearchFile,
  revealSystemSearchPath,
  runSystemSearch,
  type SystemSearchCategory,
} from "./system-search";
import { proxyAwareFetch, logProxyConfig } from "./proxy-fetch";
import { MaStreamRegistry, buildCreateSessionBody, maRequest, resolveMaEndpoint } from "./ma-session-client";
import { flushActionAuditOnce, startActionAuditUploader } from "./action-audit-uploader";
import {
  buildLoginItemSettings,
  deliverTaskCompleteNotification,
  isMainWindowActive,
  parseTaskCompleteNotifyPayload,
  planTaskCompleteDelivery,
  playCompletionSound,
  resolveBannerTransport,
  resolveTaskCompleteBanner,
  showOsascriptNotification,
  shouldStartHidden,
  welcomeNotificationCopy,
} from "./desktop-notify";
import { applyRunOutcome, applyUserEnableToggle, markInterruptedOnStartup, markRunStarted } from "./automation-run-health";
import { applyFlowTriggerFailed, applyFlowTriggerStarted, readAutomationFlowAction, triggerAutomationFlowRun, type AutomationFlowAction, type AutomationFlowFailure, type AutomationFlowRunRef } from "./automation-flow-run";
import { startNearBrowserBridge, stopNearBrowserBridge } from "./browser-bridge";
import { installNmHost } from "./native-messaging-host";
import { registerChromeCookieImportIpc } from "./chrome-cookie-import";
import { registerCuaIpcHandlers } from "./cua-helper-bridge";
import { pickLocalFsPathCandidate } from "./local-fs-path";
import {
  addProjectMember as addCollabProjectMember,
  approveMerge as approveCollabMerge,
  createProject as createCollabProject,
  createSubRoom as createCollabSubRoom,
  createTeamFlowBridge,
  getProject as fetchCollabProject,
  getRoom as fetchCollabRoom,
  listMessages as fetchCollabRoomMessages,
  listProjects as fetchCollabProjects,
  listRooms as fetchCollabRooms,
  mergeBack as mergeCollabRoom,
  normalizePortalBase,
  openDirectRoom as openCollabDirectRoom,
  isCollabClientStatus,
  isCollabUnavailableError,
  searchDirectoryUsers as searchCollabDirectory,
  sendMessage as sendCollabRoomMessage,
  streamRoomEvents,
  summarizeRoom as summarizeCollabRoom,
  teamWorkspaceCommand,
  updateTeamProjectLinks,
  type TeamFlowShareInput,
  type TeamWorkspaceCommandInput,
} from "./collab-room-client";
import {
  createDesktopShare,
  revokeDesktopShare,
  revokeSharesForLocalSessions,
  type DesktopShareCreateInput,
} from "./desktop-share-client";
import { collectShareArtifacts } from "./desktop-share-artifacts";
import {
  listDesktopSharesForSession,
  recordDesktopShare,
  removeDesktopShare,
} from "./desktop-share-registry";
import {
  appendRoomMessages,
  enqueueOutbox,
  isCachedProjectDetail,
  isCachedRoomMessage,
  listOutbox,
  maxCachedSeq,
  markOutboxFailed,
  readProjectCache,
  readProjectsCache,
  readRoomMessages,
  removeOutbox,
  writeProjectCache,
  writeProjectsCache,
} from "./collab-cache";
import { requestOutboxFlush, startOutboxFlusher, stopOutboxFlusher } from "./collab-outbox-flusher";
import {
  assignSessionToSpace,
  createLocalSpace,
  readLocalSpaces,
  removeLocalSpace,
} from "./local-spaces";
import {
  cancelEnterpriseDeviceAuth,
  pollEnterpriseDeviceAuth,
  startEnterpriseDeviceAuth,
} from "./enterprise-device-login";
import { normalizeEnterpriseCapabilities } from "./enterprise-capabilities";
import { normalizeAgentActionPolicy } from "./enterprise-agent-policy";
import {
  applyEnterpriseCapabilitiesToDisk,
  digestSkillBundle,
  hasEnterprisePat,
  readMcpDocumentViaStudio,
  removeManagedSkill,
  writeManagedSkill,
  writeMcpDocumentViaStudio,
} from "./enterprise-capabilities-sync";
import { fetchFaviconDataUrl } from "./fetch-favicon";
import { classifyModelHealthFailure } from "./model-health";
import { isRealpathUnder, safeRealpath } from "./path-guard";
import {
  getServeStartupTimeoutMs,
  LOCAL_BACKEND_STARTUP_ENV,
  SERVE_READY_PROBE_TIMEOUT_MS,
} from "./local-backend-startup";
import {
  readSessionMessagesFromDisk,
  readSessionMessagesTailFromDisk,
} from "./session-messages-disk";
import { writeLocalTextFileAtomic } from "./write-local-text-file";
import {
  isBareCodebuddyReplLoginPayload,
  isBridgeTerminalSessionId,
  isLikelyCodebuddyLoginPayload,
  registerShellTabPty,
  resolveNativeShellPtySessionId,
  resolveRegisteredShellPtySessionId,
  resolveTabWriteSessionId,
  shellTabPtyByTabId,
  unregisterShellTabPtyForSession,
} from "./terminal-shell-routing";
import {
  previewLimitExceededMessage,
  previewMaxBytesForHost,
} from "./preview-file-limit";
import {
  LOCAL_MEDIA_SCHEME,
  LOCAL_MEDIA_SCHEME_PRIVILEGES,
  buildLocalMediaUrl,
  localVideoMime,
  parseLocalMediaPath,
  resolveAllowedLocalVideoFile,
} from "./local-media-protocol";
import {
  applySessionWorkspaceCopy,
  copySourceIntoWorkspace,
  createWorkspaceLink,
  diffSessionWorkspaceCopy,
  findCoveringNonLinkMount,
  findMountForSource,
  type MountMode,
  removeMountForSource,
  upsertMount,
  uniqueLinkName as uniqueMountName,
} from "./workspace-mounts";
import {
  listMetaWorkspaceHistory,
  parseMetaWorkspaceHistoryKind,
  restoreMetaWorkspaceHistory,
  resolveMetaWorkspaceMainPath,
  snapshotMetaWorkspaceBeforeSave,
  type MetaWorkspaceHistoryKind,
} from "./meta-workspace-history";
import {
  assertManagedSkillDirectory,
  buildQqmailManagedSkill,
  buildTapdMcpEntry,
  buildTmeetManagedSkill,
  extractAuthorizationUrl,
  extractFeishuDeviceFlow,
  applyGithubMcpPatToDocument,
  detectGithubCliLoginSuccess,
  extractGithubDeviceCode,
  extractGithubDeviceUrl,
  githubTokenFingerprint,
  nextGithubAuthStdin,
  extractQqmailAuthUrl,
  isTapdValidationSuccess,
  extractWecomLoginUrl,
  isWecomProbeSuccessful,
  wecomInitLooksExpired,
  wecomInitLooksSuccess,
  mergeTapdMcpDocument,
  parseFeishuAuthStatus,
  parseGithubAuthStatus,
  parseQqmailAuthStatus,
  parseQqmailMeAccount,
  parseTmeetAuthStatus,
  qqmailNpmPlatformPackage,
  readBodyWithLimit,
  wecomNpmPlatformPackage,
} from "./native-connectors-core";
import { readMcpOauthAuthorized, resetMcpOauthTokens } from "./mcp-oauth-store";

protocol.registerSchemesAsPrivileged([...LOCAL_MEDIA_SCHEME_PRIVILEGES]);

/** Node fetch honors HTTP_PROXY; localhost cc-bridge POSTs then fail (e.g. 502) and PTY input never reaches Claude. */
function ccBridgeUrlIsLoopback(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    const h = (u.hostname || "").toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1";
  } catch {
    return false;
  }
}

async function ccBridgeHttpPostJson(
  fullUrl: string,
  token: string,
  jsonBody: Record<string, unknown>,
  signal?: AbortSignal
): Promise<boolean> {
  const payload = JSON.stringify(jsonBody);
  if (!ccBridgeUrlIsLoopback(fullUrl)) {
    try {
      const resp = await fetch(fullUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: payload,
        signal,
      });
      return resp.ok;
    } catch {
      return false;
    }
  }
  const buf = Buffer.from(payload, "utf8");
  let u: URL;
  try {
    u = new URL(fullUrl);
  } catch {
    return false;
  }
  return await new Promise((resolve) => {
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === "https:" ? 443 : 80),
        path: u.pathname + u.search,
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Content-Length": String(buf.length),
        },
      },
      (res) => {
        res.resume();
        const c = res.statusCode || 0;
        resolve(c >= 200 && c < 300);
      }
    );
    req.on("error", () => resolve(false));
    if (signal) {
      const onAbort = () => {
        req.destroy();
        resolve(false);
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    req.write(buf);
    req.end();
  });
}

async function ccBridgeHttpGetStreamLoopback(
  fullUrl: string,
  token: string,
  signal: AbortSignal,
  onData: (chunk: Buffer) => void
): Promise<boolean> {
  let u: URL;
  try {
    u = new URL(fullUrl);
  } catch {
    return false;
  }
  return await new Promise((resolve, reject) => {
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === "https:" ? 443 : 80),
        path: u.pathname + u.search,
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      },
      (res) => {
        const code = res.statusCode || 0;
        if (code < 200 || code >= 300) {
          res.resume();
          resolve(false);
          return;
        }
        res.on("data", (chunk: Buffer) => {
          onData(chunk);
        });
        res.on("end", () => resolve(true));
        res.on("error", reject);
      }
    );
    req.on("error", reject);
    const onAbort = () => {
      req.destroy();
      reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    req.end();
  });
}

type ProviderConfig = {
  api_key?: string;
  base_url?: string;
  model?: string;
  models?: string[];
  enabled?: boolean;
  drop_params?: boolean;
  display_name?: string;
  interface?: "openai" | "ollama";
};

type RemoteServerConfig = {
  enabled?: boolean;
  url?: string;
  token?: string;
};

type ResolvedRemoteConfig = {
  url: string;
  token: string;
};

type AgxConfig = {
  version?: string;
  default_provider?: string;
  providers?: Record<string, ProviderConfig>;
  user_mode?: "pro" | "lite";
  onboarding_completed?: boolean;
  confirm_strategy?: "manual" | "semi-auto" | "auto" | "ask" | "allowlist";
  run_mode?: "ask" | "allowlist" | "auto";
  active_provider?: string;
  active_model?: string;
  remote_server?: RemoteServerConfig;
  gateway?: {
    enabled?: boolean;
    url?: string;
    device_id?: string;
    token?: string;
    studio_base_url?: string;
    adapters?: Record<string, Record<string, unknown>>;
  };
  feishu_longconn?: {
    enabled?: boolean;
    app_id?: string;
    app_secret?: string;
  };
  runtime?: Record<string, unknown>;
  async_tools?: {
    enabled?: boolean | string | number;
    [key: string]: unknown;
  };
  notifications?: {
    email?: {
      enabled?: boolean;
      smtp_host?: string;
      smtp_port?: number;
      smtp_username?: string;
      smtp_password?: string;
      smtp_use_tls?: boolean;
      from_email?: string;
      default_to_email?: string;
    };
  };
  computer_use?: Record<string, unknown>;
  browser_control?: Record<string, unknown>;
  code_index?: Record<string, unknown>;
  agent_harness_trinity?: {
    skill_protocol?: boolean;
    session_summary?: boolean;
    learning_enabled?: boolean;
    skill_manage_enabled?: boolean;
    learning_nudge_interval?: number;
    learning_min_tool_calls?: number;
  };
  automation?: {
    prevent_sleep?: boolean;
    open_at_login?: boolean;
    desktop_notify?: boolean;
    desktop_sound?: boolean;
    notify_bootstrapped?: boolean;
  };
  skills?: { non_high_risk_auto_install?: boolean };
  ops?: Record<string, unknown>;
  /** Meta-agent default workspace root (supports ~); mirrors config.yaml workspace_dir */
  workspace_dir?: string;
  enterprise?: {
    enabled?: boolean;
    base_url?: string;
    token?: string;
    capabilities?: unknown;
    managed_mcp_servers?: string[];
    managed_skills?: string[];
    agent_action_policy?: unknown;
    /** 上次使用/预置的门户地址；登出后保留，用于下次登录预填。 */
    default_portal_url?: string;
    /** 仅用于设置页展示当前登录者，非鉴权依据。 */
    user_email?: string;
    user_display_name?: string;
    /** 员工本人对运行记录回流的开关；缺省视为开启，仅显式 false 暂停。 */
    trace_upload?: boolean;
  };
  /** Near 官网 / Supabase 账号（桌面端轮询写入，勿在日志中打印 token） */
  agx_account?: {
    user_email?: string;
    user_display_name?: string;
    access_token?: string;
    refresh_token?: string;
    supabase_url?: string;
    updated_at?: string;
  };
  /** Desktop-local bootstrap: custom AgenticX data root (mirrors ~/.agenticx/data_root.json). */
  near?: {
    data_dir?: string;
  };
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

type TrinityConfig = {
  skill_protocol: boolean;
  session_summary: boolean;
  learning_enabled: boolean;
  skill_manage_enabled: boolean;
  learning_nudge_interval: number;
  learning_min_tool_calls: number;
};

type AutomationConfig = {
  prevent_sleep: boolean;
  open_at_login: boolean;
  desktop_notify: boolean;
  desktop_sound: boolean;
  notify_bootstrapped: boolean;
};

type TurnArchiveConfig = {
  enabled: boolean;
  min_chunk_chars: number;
  max_chunks_per_turn: number;
  recall_turns_limit: number;
  halflife_days: number;
};

type SkillInstallPolicyConfig = {
  non_high_risk_auto_install: boolean;
};

function configPath(...segments: string[]): string {
  return path.join(getAgxHomeDir(), ...segments);
}

function normalizeDesktopRunMode(raw: unknown): "ask" | "allowlist" | "auto" {
  const text = String(raw ?? "").trim().toLowerCase();
  if (text === "auto") return "auto";
  if (text === "allowlist" || text === "semi-auto") return "allowlist";
  if (text === "ask" || text === "manual") return "ask";
  return "ask";
}

function expandDesktopLocalPath(input: string): string {
  return expandAgxVirtualPath(input);
}

function resolveConfigWorkspaceDirRaw(cfg?: AgxConfig): string {
  const raw = String(cfg?.workspace_dir ?? "").trim();
  if (raw && !["none", "null"].includes(raw.toLowerCase())) return raw;
  return "~/.agenticx/workspace";
}

function resolveMetaWorkspaceDir(cfg?: AgxConfig): string {
  const expanded = expandDesktopLocalPath(resolveConfigWorkspaceDirRaw(cfg ?? loadAgxConfig()));
  if (!expanded) return configPath("workspace");
  return path.resolve(expanded);
}

function metaWorkspaceMarkdownPath(filename: string, cfg?: AgxConfig): string {
  return path.join(resolveMetaWorkspaceDir(cfg), filename);
}

function automationLogPath(taskId: string): string {
  const id = String(taskId ?? "").trim() || "unknown";
  return path.join(configPath("logs", "automation"), `${id}.log`);
}

/** Append a line to the task's persistent log file. Rotates when >2 MB. */
function appendAutomationLog(taskId: string, line: string): void {
  try {
    fs.mkdirSync(configPath("logs", "automation"), { recursive: true });
    const file = automationLogPath(taskId);
    try {
      const st = fs.statSync(file);
      if (st.size > 2 * 1024 * 1024) {
        fs.renameSync(file, `${file}.1`);
      }
    } catch { /* first write */ }
    const ts = new Date().toISOString();
    fs.appendFileSync(file, `[${ts}] ${line.replace(/\s+$/,"")}\n`, "utf-8");
  } catch { /* best-effort */ }
}

/** Append renderer workspace timing data to a local diagnostic log. */
function appendWorkspacePerfLog(payload: unknown): void {
  try {
    const line = typeof payload === "string" ? payload : JSON.stringify(payload);
    fs.mkdirSync(path.dirname(configPath("logs", "workspace-perf.log")), { recursive: true });
    try {
      if (fs.statSync(configPath("logs", "workspace-perf.log")).size > 2 * 1024 * 1024) {
        fs.renameSync(configPath("logs", "workspace-perf.log"), `${configPath("logs", "workspace-perf.log")}.1`);
      }
    } catch {
      /* first write */
    }
    fs.appendFileSync(
      configPath("logs", "workspace-perf.log"),
      `[${new Date().toISOString()}] ${line}\n`,
      "utf-8",
    );
  } catch {
    /* best-effort diagnostics */
  }
}
/** 默认定时任务根目录：~/.agenticx/crontask/<taskId>/，与用户指定 workspace 二选一；venv/脚本均应落在任务根下 */

function defaultAutomationCrontaskPath(taskId: string): string {
  return path.join(configPath("crontask"), String(taskId ?? "").trim());
}

type LayoutBounds = {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  isMaximized?: boolean;
};

type LayoutPaneSnapshot = {
  id: string;
  avatarId: string | null;
  sessionId: string;
  modelProvider: string;
  modelName: string;
};

type LayoutTheme = "dark" | "light" | "dim";

function normalizeLayoutTheme(raw: unknown): LayoutTheme | undefined {
  return raw === "light" || raw === "dark" || raw === "dim" ? raw : undefined;
}

function normalizeLayoutLocale(raw: unknown): AppLocale | undefined {
  return isAppLocale(raw) ? raw : undefined;
}

type LayoutFile = {
  mainWindow?: LayoutBounds;
  panes?: LayoutPaneSnapshot[];
  activePaneId?: string;
  theme?: LayoutTheme;
  locale?: AppLocale;
};

/** Disk read for the pane/window layout. Returns an empty object on any error
 *  so first-launch / corrupted-file paths fall back to defaults. */
function loadLayoutData(): LayoutFile {
  try {
    const raw = fs.readFileSync(configPath("layout.json"), "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as LayoutFile;
  } catch {
    return {};
  }
}

/** Partial save that preserves fields we don't manage in this call. */
function saveLayoutData(patch: Partial<LayoutFile>): void {
  try {
    const prev = loadLayoutData();
    const merged: LayoutFile = { ...prev, ...patch };
    fs.mkdirSync(getAgxHomeDir(), { recursive: true });
    fs.writeFileSync(configPath("layout.json"), JSON.stringify(merged, null, 2), "utf-8");
  } catch {
    // best effort; layout persistence is not critical enough to crash the app
  }
}
const FEISHU_DESKTOP_BINDING_KEY = "_desktop";
const WECHAT_DESKTOP_BINDING_KEY = "_desktop";

function clearWechatDesktopBindingIfDeleted(sessionIds: string[]): void {
  const deletedIds = new Set(sessionIds.map((sid) => String(sid || "").trim()).filter(Boolean));
  if (deletedIds.size === 0) return;
  let data: Record<string, unknown> = {};
  try {
    const raw = fs.readFileSync(configPath("wechat_binding.json"), "utf-8");
    data = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return;
  }
  const desktopBinding = data[WECHAT_DESKTOP_BINDING_KEY];
  if (!desktopBinding || typeof desktopBinding !== "object" || Array.isArray(desktopBinding)) {
    return;
  }
  const boundSid = String((desktopBinding as { session_id?: unknown }).session_id ?? "").trim();
  if (!boundSid || !deletedIds.has(boundSid)) return;
  delete data[WECHAT_DESKTOP_BINDING_KEY];
  fs.mkdirSync(getAgxHomeDir(), { recursive: true });
  fs.writeFileSync(configPath("wechat_binding.json"), JSON.stringify(data, null, 2), "utf-8");
}
const EMAIL_CONFIG_KEYS = new Set([
  "enabled",
  "smtp_host",
  "smtp_port",
  "smtp_username",
  "smtp_password",
  "smtp_use_tls",
  "from_email",
  "default_to_email",
]);
const DEFAULT_EMAIL_CONFIG: EmailConfig = {
  enabled: true,
  smtp_host: "",
  smtp_port: 587,
  smtp_username: "",
  smtp_password: "",
  smtp_use_tls: true,
  from_email: "",
  default_to_email: "bingzhenli@hotmail.com",
};
const TRINITY_CONFIG_KEYS = new Set([
  "skill_protocol",
  "session_summary",
  "learning_enabled",
  "skill_manage_enabled",
  "learning_nudge_interval",
  "learning_min_tool_calls",
]);
const DEFAULT_TRINITY_CONFIG: TrinityConfig = {
  skill_protocol: true,
  session_summary: false,
  learning_enabled: false,
  skill_manage_enabled: false,
  learning_nudge_interval: 10,
  learning_min_tool_calls: 5,
};

const DEFAULT_AUTOMATION_CONFIG: AutomationConfig = {
  prevent_sleep: false,
  open_at_login: true,
  desktop_notify: true,
  desktop_sound: true,
  notify_bootstrapped: false,
};

const TURN_ARCHIVE_CONFIG_KEYS = new Set([
  "enabled",
  "min_chunk_chars",
  "max_chunks_per_turn",
  "recall_turns_limit",
  "halflife_days",
]);

const DEFAULT_TURN_ARCHIVE_CONFIG: TurnArchiveConfig = {
  enabled: false,
  min_chunk_chars: 40,
  max_chunks_per_turn: 3,
  recall_turns_limit: 3,
  halflife_days: 7,
};

const DEFAULT_SKILL_INSTALL_POLICY: SkillInstallPolicyConfig = {
  non_high_risk_auto_install: true,
};

let preventSleepBlockerId: number | null = null;

function loadAutomationConfigFromAgx(cfg: AgxConfig): AutomationConfig {
  const raw = cfg.automation;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_AUTOMATION_CONFIG };
  }
  const row = raw as Record<string, unknown>;
  return {
    prevent_sleep: parseBooleanLoose(row.prevent_sleep, DEFAULT_AUTOMATION_CONFIG.prevent_sleep),
    open_at_login: parseBooleanLoose(row.open_at_login, DEFAULT_AUTOMATION_CONFIG.open_at_login),
    desktop_notify: parseBooleanLoose(row.desktop_notify, DEFAULT_AUTOMATION_CONFIG.desktop_notify),
    desktop_sound: parseBooleanLoose(row.desktop_sound, DEFAULT_AUTOMATION_CONFIG.desktop_sound),
    notify_bootstrapped: parseBooleanLoose(
      row.notify_bootstrapped,
      DEFAULT_AUTOMATION_CONFIG.notify_bootstrapped,
    ),
  };
}

function loadSkillInstallPolicyFromAgx(cfg: AgxConfig): SkillInstallPolicyConfig {
  const raw = cfg.skills;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_SKILL_INSTALL_POLICY };
  }
  const row = raw as Record<string, unknown>;
  return {
    non_high_risk_auto_install: parseBooleanLoose(
      row.non_high_risk_auto_install,
      DEFAULT_SKILL_INSTALL_POLICY.non_high_risk_auto_install
    ),
  };
}

function applyPreventSleepFromConfig(cfg: AgxConfig): void {
  const enabled = loadAutomationConfigFromAgx(cfg).prevent_sleep;
  if (enabled) {
    if (preventSleepBlockerId === null) {
      preventSleepBlockerId = powerSaveBlocker.start("prevent-app-suspension");
    }
  } else if (preventSleepBlockerId !== null) {
    powerSaveBlocker.stop(preventSleepBlockerId);
    preventSleepBlockerId = null;
  }
}

function applyLoginItemFromConfig(cfg: AgxConfig): void {
  const openAtLogin = loadAutomationConfigFromAgx(cfg).open_at_login;
  try {
    app.setLoginItemSettings(buildLoginItemSettings({
      openAtLogin,
      platform: process.platform,
    }));
  } catch (err) {
    console.warn("[desktop-notify] setLoginItemSettings failed:", err);
  }
}

function persistNotifyBootstrapped(cfg: AgxConfig): void {
  const root = cfg as Record<string, unknown>;
  const prev = root.automation;
  const merged =
    prev && typeof prev === "object" && !Array.isArray(prev)
      ? { ...(prev as Record<string, unknown>) }
      : {};
  merged.notify_bootstrapped = true;
  root.automation = merged;
  saveAgxConfig(cfg);
}

function bootstrapWelcomeNotification(): void {
  const copy = welcomeNotificationCopy(resolveMenuLocale() === "en" ? "en" : "zh");
  try {
    const via = resolveBannerTransport({
      notificationSupported: Notification.isSupported(),
      platform: process.platform,
    });
    console.warn("[desktop-notify] welcome", { via });
    if (via === "osascript") {
      showOsascriptNotification(execFile, copy.title, copy.body);
      return;
    }
    if (via === "none") return;
    const note = new Notification({
      title: copy.title,
      body: copy.body,
      silent: true,
    });
    note.show();
  } catch (err) {
    console.warn("[desktop-notify] welcome notification failed:", err);
  }
}

// ── Automation Tasks ──

type AutomationFrequency =
  | { type: "daily"; time: string; days: number[] }
  | { type: "interval"; hours: number; days: number[] }
  | { type: "once"; time: string; date: string };

interface AutomationTaskData {
  id: string;
  name: string;
  prompt: string;
  workspace?: string;
  sessionId?: string;
  /** 与 ChatRequest 对齐；两者都非空时用于创建会话与每次 /api/chat */
  provider?: string;
  model?: string;
  frequency: AutomationFrequency;
  effectiveDateRange?: { start?: string; end?: string };
  enabled: boolean;
  createdAt: string;
  lastRunAt?: string;
  lastRunStatus?: "success" | "error" | "interrupted";
  lastRunError?: string;
  runningSince?: string;
  consecutiveFailures?: number;
  autoPausedReason?: string;
  autoPausedAt?: string;
  fromTemplate?: string;
  /** 运行团队流程；缺省 = 发送提示词的普通任务 */
  action?: AutomationFlowAction;
  lastFlowRun?: AutomationFlowRunRef;
  lastFlowFailure?: AutomationFlowFailure;
}

function sanitizeAutomationRunError(raw: unknown): string | undefined {
  const s = String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ");
  if (!s) return undefined;
  return s.length > 280 ? `${s.slice(0, 277)}...` : s;
}

type AutomationTaskProgressPayload = {
  taskId: string;
  taskName: string;
  trigger: "schedule" | "manual";
  phase: "queued" | "running" | "success" | "error";
  sessionId?: string;
  message?: string;
  ts: number;
};

function loadAutomationTasks(): AutomationTaskData[] {
  try {
    if (!fs.existsSync(configPath("automation_tasks.json"))) return [];
    const raw = fs.readFileSync(configPath("automation_tasks.json"), "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveAutomationTasks(tasks: AutomationTaskData[]): void {
  fs.mkdirSync(getAgxHomeDir(), { recursive: true });
  fs.writeFileSync(configPath("automation_tasks.json"), JSON.stringify(tasks, null, 2), "utf-8");
}

/** Max wait for one automation /api/chat SSE (ms). Prevents sidebar spinner stuck if stream never closes. */
function resolveAutomationChatTimeoutMs(): number {
  const raw = String(process.env.AGX_AUTOMATION_CHAT_TIMEOUT_MS ?? "").trim();
  if (!raw) return 1_800_000; // 30 min
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 60_000 ? n : 1_800_000;
}

/** In-flight automation run (scheduled or「立即执行」) — user can abort via IPC. */
const automationRunControllers = new Map<string, AbortController>();
const automationRunUserCancelled = new Set<string>();

function resolveAutomationSessionId(task: AutomationTaskData, override?: string): string {
  const o = String(override ?? "").trim();
  if (o) return o;
  return String(task.sessionId ?? "").trim();
}

async function drainSseChatResponse(
  resp: Response,
  taskId?: string,
): Promise<{ ok: boolean; error?: string }> {
  const tid = String(taskId ?? "").trim();
  if (!resp.ok) {
    const t = await resp.text().catch(() => "");
    const msg = `HTTP ${resp.status}: ${t.slice(0, 400)}`;
    if (tid) appendAutomationLog(tid, `[chat.http_error] ${msg}`);
    return { ok: false, error: msg };
  }
  const reader = resp.body?.getReader();
  if (!reader) return { ok: true };
  const dec = new TextDecoder();
  let buffer = "";
  let sseEvents = 0;
  let toolCalls = 0;
  let assistantChars = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += dec.decode(value, { stream: true });
      while (true) {
        const sep = buffer.indexOf("\n\n");
        if (sep === -1) break;
        const chunk = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        for (const line of chunk.split("\n")) {
          const m = line.match(/^data:\s*(.+)$/);
          if (!m) continue;
          sseEvents += 1;
          try {
            const obj = JSON.parse(m[1]) as {
              type?: string;
              data?: { text?: string; name?: string };
            };
            if (tid) {
              const t = String(obj.type ?? "");
              if (t === "tool_call" || t === "tool_result") {
                toolCalls += 1;
                const nm = String(obj.data?.name ?? "");
                if (nm) appendAutomationLog(tid, `[chat.sse] ${t} name=${nm}`);
              } else if (t === "assistant_delta" || t === "assistant_text") {
                assistantChars += String(obj.data?.text ?? "").length;
              } else if (t && t !== "done") {
                // Keep a compact record for other event types.
                appendAutomationLog(tid, `[chat.sse] ${t}`);
              }
            }
            if (obj.type === "error") {
              const msg = String(obj.data?.text ?? "Agent 流式错误");
              if (tid) appendAutomationLog(tid, `[chat.sse.error] ${msg.slice(0, 1200)}`);
              return { ok: false, error: msg.slice(0, 800) };
            }
            if (obj.type === "done") {
              if (tid) {
                appendAutomationLog(
                  tid,
                  `[chat.done] events=${sseEvents} tool_calls=${toolCalls} assistant_chars=${assistantChars}`,
                );
              }
              return { ok: true };
            }
          } catch {
            /* ignore non-JSON sse lines */
          }
        }
      }
      if (buffer.length > 4_000_000) break;
    }
  } finally {
    reader.releaseLock();
  }
  if (tid) {
    appendAutomationLog(
      tid,
      `[chat.stream_ended_without_done] events=${sseEvents} tool_calls=${toolCalls}`,
    );
  }
  return { ok: true };
}

async function invokeAutomationUserTurnWithSignal(
  base: string,
  token: string,
  sessionId: string,
  task: AutomationTaskData,
  userInput: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ ok: boolean; error?: string }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["x-agx-desktop-token"] = token;
  const pathTrim = String(task.workspace ?? "").trim();
  if (pathTrim) {
    try {
      const wsResp = await fetch(`${base}/api/taskspace/workspaces`, {
        method: "POST",
        headers,
        body: JSON.stringify({ session_id: sessionId, path: pathTrim }),
      });
      if (!wsResp.ok) {
        const t = await wsResp.text().catch(() => "");
        console.warn(
          `[automation] taskspace attach failed: HTTP ${wsResp.status} ${t.slice(0, 240)} (session=${sessionId})`,
        );
      }
    } catch (e) {
      console.warn("[automation] taskspace attach error:", e);
    }
  }
  const tid = String(task.id ?? "").trim();
  const prov = String(task.provider ?? "").trim();
  const mod = String(task.model ?? "").trim();
  const chatBody: Record<string, unknown> = {
    session_id: sessionId,
    user_input: userInput,
    // interactive：不把任务提示词包进 AutoSolve 长模板写入历史；避免与飞书/Near 会话混淆且便于删除持久化
    mode: "interactive",
  };
  if (prov && mod) {
    chatBody.provider = prov;
    chatBody.model = mod;
  }
  try {
    appendAutomationLog(
      tid,
      `[chat.request] session=${sessionId.slice(0, 8)}… provider=${prov || "default"} model=${mod || "default"} prompt_chars=${userInput.length} workspace=${pathTrim || "(default)"}`,
    );
    const resp = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify(chatBody),
      signal,
    });
    return await drainSseChatResponse(resp, tid);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const name = e instanceof Error ? e.name : "";
    const cause =
      e && typeof e === "object" && "cause" in (e as Record<string, unknown>)
        ? String((e as { cause?: unknown }).cause ?? "")
        : "";
    appendAutomationLog(
      tid,
      `[chat.exception] name=${name} msg=${msg.slice(0, 400)}${cause ? ` cause=${cause.slice(0, 400)}` : ""}`,
    );
    const aborted =
      name === "AbortError" || /aborted|AbortError/i.test(msg);
    if (aborted) {
      if (automationRunUserCancelled.has(tid)) {
        return { ok: false, error: "已手动终止本次自动化执行。" };
      }
      const mins = Math.max(1, Math.round(timeoutMs / 60_000));
      return {
        ok: false,
        error: `自动化执行超时（>${mins} 分钟）。侧栏已停止转圈；可缩短提示词、换模型或设置环境变量 AGX_AUTOMATION_CHAT_TIMEOUT_MS 调大上限。`,
      };
    }
    return { ok: false, error: msg.slice(0, 800) };
  }
}

async function createAutomationTaskSession(
  base: string,
  token: string,
  task: AutomationTaskData,
): Promise<string | undefined> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["x-agx-desktop-token"] = token;
  const prov = String(task.provider ?? "").trim();
  const mod = String(task.model ?? "").trim();
  const body: Record<string, unknown> = {
    avatar_id: `automation:${task.id}`,
    name: task.name,
  };
  if (prov && mod) {
    body.provider = prov;
    body.model = mod;
  }
  const resp = await fetch(`${base}/api/sessions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  if (!resp.ok) return undefined;
  const data = (await resp.json()) as { session_id?: unknown };
  const sid = String(data.session_id ?? "").trim();
  return sid || undefined;
}

function persistAutomationTaskSession(taskId: string, sessionId: string): void {
  const tid = String(taskId ?? "").trim();
  const sid = String(sessionId ?? "").trim();
  if (!tid || !sid) return;
  const tasks = loadAutomationTasks();
  const found = tasks.find((t) => t.id === tid);
  if (!found) return;
  found.sessionId = sid;
  saveAutomationTasks(tasks);
}

/** 把流程运行引用与触发失败原因写回磁盘上的任务记录（写法与 persistAutomationTaskSession 相同）。 */
function persistAutomationFlowFields(task: AutomationTaskData): void {
  const tid = String(task.id ?? "").trim();
  if (!tid) return;
  const tasks = loadAutomationTasks();
  const found = tasks.find((t) => t.id === tid);
  if (!found) return;
  found.lastFlowRun = task.lastFlowRun;
  found.lastFlowFailure = task.lastFlowFailure;
  saveAutomationTasks(tasks);
}

/** 流程任务的触发：不建会话、不调用 /api/chat，只启动一次流程运行。 */
async function runAutomationFlowTaskHttp(
  task: AutomationTaskData,
  base: string,
  token: string,
  action: AutomationFlowAction,
): Promise<{ ok: boolean; error?: string }> {
  const tid = String(task.id ?? "").trim();
  appendAutomationLog(tid, `[flow.run.begin] task=${task.name} team=${action.team_id} flow=${action.flow_id}`);
  const outcome = await triggerAutomationFlowRun({ id: tid, action }, { base, token });
  Object.assign(
    task,
    outcome.ok ? applyFlowTriggerStarted(task, outcome.run) : applyFlowTriggerFailed(task, outcome.failure),
  );
  // Object.assign 不会删键：触发成功时内存对象上残留的旧失败原因必须清掉，否则会被原样写回磁盘。
  if (outcome.ok) delete task.lastFlowFailure;
  persistAutomationFlowFields(task);
  automationRunUserCancelled.delete(tid);
  appendAutomationLog(tid, `[flow.run.end] ok=${outcome.ok}${outcome.ok ? "" : ` code=${outcome.failure.code}`}`);
  return { ok: outcome.ok, error: outcome.ok ? undefined : outcome.error };
}

type AutomationSessionBindCheck =
  | { kind: "match" }
  | { kind: "mismatch"; avatarLabel: string }
  | { kind: "unknown" };

async function checkAutomationSessionBinding(
  base: string,
  token: string,
  taskId: string,
  sessionId: string,
): Promise<AutomationSessionBindCheck> {
  const tid = String(taskId ?? "").trim();
  if (!tid) return { kind: "unknown" };
  const expected = `automation:${tid}`;
  try {
    const headers: Record<string, string> = {};
    if (token) headers["x-agx-desktop-token"] = token;

    // IMPORTANT: never call /api/session here.
    // /api/session has "get-or-create" semantics, which can accidentally create
    // a brand-new unbound(meta) session when the old sessionId has expired.
    // That side effect is exactly what pollutes Meta history with short-id rows.
    const matchResp = await fetch(
      `${base}/api/sessions?avatar_id=${encodeURIComponent(expected)}`,
      { headers },
    );
    if (!matchResp.ok) return { kind: "unknown" };
    const matchData = (await matchResp.json()) as {
      sessions?: Array<{ session_id?: string | null }>;
    };
    const boundRows = Array.isArray(matchData.sessions) ? matchData.sessions : [];
    const sid = String(sessionId ?? "").trim();
    if (
      boundRows.some((row) => String(row?.session_id ?? "").trim() === sid)
    ) {
      return { kind: "match" };
    }

    // Not in expected automation bucket. Check global list once to infer label.
    const allResp = await fetch(`${base}/api/sessions`, { headers });
    if (!allResp.ok) return { kind: "unknown" };
    const allData = (await allResp.json()) as {
      sessions?: Array<{ session_id?: string | null; avatar_id?: string | null }>;
    };
    const allRows = Array.isArray(allData.sessions) ? allData.sessions : [];
    const current = allRows.find((row) => String(row?.session_id ?? "").trim() === sid);
    if (!current) return { kind: "unknown" };
    const avs = String(current.avatar_id ?? "").trim();
    const label = avs.length > 0 ? avs : "（空/元智能体会话）";
    return { kind: "mismatch", avatarLabel: label };
  } catch {
    return { kind: "unknown" };
  }
}

async function runAutomationTaskHttp(
  task: AutomationTaskData,
  options?: {
    sessionIdOverride?: string;
    reusePersistedSession?: boolean;
    /** Fires once the session id that will actually be used has been determined. */
    onSessionReady?: (sessionId: string) => void;
  },
): Promise<{ ok: boolean; error?: string; sessionId?: string }> {
  const portFile = configPath("serve.port");
  const tokenFile = configPath("serve.token");
  if (!fs.existsSync(portFile)) {
    return { ok: false, error: "agx serve 未运行（缺少 serve.port）" };
  }
  const port = fs.readFileSync(portFile, "utf-8").trim();
  const token = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, "utf-8").trim() : "";
  const base = `http://127.0.0.1:${port}`;
  const flowAction = readAutomationFlowAction(task.action);
  if (flowAction) return runAutomationFlowTaskHttp(task, base, token, flowAction);
  const override = String(options?.sessionIdOverride ?? "").trim();
  const reusePersisted = Boolean(options?.reusePersistedSession);
  let sessionId = "";
  if (override) {
    sessionId = override;
  } else if (reusePersisted) {
    sessionId = String(task.sessionId ?? "").trim();
  }
  const tidEarly = String(task.id ?? "").trim();
  appendAutomationLog(
    tidEarly || "unknown",
    `[run.begin] task=${task.name} reuse_persisted=${reusePersisted} override_provided=${Boolean(override)}`,
  );
  if (!sessionId) {
    const newSid = await createAutomationTaskSession(base, token, task);
    if (!newSid) {
      appendAutomationLog(
        tidEarly || "unknown",
        "[run.session_create_failed] agx serve 可能未运行或 /api/sessions 拒绝请求",
      );
      return {
        ok: false,
        error:
          "无法自动创建定时任务专属会话：请确认本机 agx serve 已启动。若仍失败，可在侧栏「定时」中点击该任务打开聊天窗格后再试。",
      };
    }
    task.sessionId = newSid;
    persistAutomationTaskSession(task.id, newSid);
    sessionId = newSid;
    appendAutomationLog(
      tidEarly || "unknown",
      `[run.session_created] new=${newSid}`,
    );
  } else {
    appendAutomationLog(
      tidEarly || "unknown",
      `[run.session_reused] existing=${sessionId.slice(0, 8)}…`,
    );
  }
  if (options?.onSessionReady) {
    try {
      options.onSessionReady(sessionId);
    } catch {
      /* best-effort notifier */
    }
  }
  const bind = await checkAutomationSessionBinding(base, token, task.id, sessionId);
  if (bind.kind === "mismatch") {
    const repairedSid = await createAutomationTaskSession(base, token, task);
    if (!repairedSid) {
      return {
        ok: false,
        sessionId,
        error: `会话与定时任务不匹配（当前绑定：${bind.avatarLabel}），自动创建 automation 专属会话失败。请在侧栏「定时」中打开该任务后再试。`,
      };
    }
    task.sessionId = repairedSid;
    persistAutomationTaskSession(task.id, repairedSid);
    sessionId = repairedSid;
  }
  const prompt = String(task.prompt ?? "").trim();
  if (!prompt) return { ok: false, error: "任务提示词为空" };
  const tid = String(task.id ?? "").trim();
  if (!tid) return { ok: false, error: "任务 id 无效" };

  const ac = new AbortController();
  automationRunControllers.set(tid, ac);
  const timeoutMs = resolveAutomationChatTimeoutMs();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const first = await invokeAutomationUserTurnWithSignal(
      base,
      token,
      sessionId,
      task,
      prompt,
      ac.signal,
      timeoutMs,
    );
    if (first.ok) return { ...first, sessionId };

    const firstErr = String(first.error ?? "");
    if (!/HTTP\s*404/i.test(firstErr) && !/session not found/i.test(firstErr)) {
      return { ...first, sessionId };
    }

    const repairedSid = await createAutomationTaskSession(base, token, task);
    if (!repairedSid) {
      return {
        ok: false,
        sessionId,
        error: `会话失效且自动重建失败：${sanitizeAutomationRunError(firstErr) ?? "session not found"}`,
      };
    }

    task.sessionId = repairedSid;
    persistAutomationTaskSession(task.id, repairedSid);
    const second = await invokeAutomationUserTurnWithSignal(
      base,
      token,
      repairedSid,
      task,
      prompt,
      ac.signal,
      timeoutMs,
    );
    if (second.ok) return { ...second, sessionId: repairedSid };
    return {
      ...second,
      sessionId: repairedSid,
      error: `会话已自动重建，但执行失败：${sanitizeAutomationRunError(second.error) ?? "未知错误"}`,
    };
  } finally {
    clearTimeout(timer);
    automationRunControllers.delete(tid);
    automationRunUserCancelled.delete(tid);
    appendAutomationLog(tid, "[run.end]");
  }
}

class AutomationScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastCheckMinute = "";
  private running = new Set<string>();

  start(): void {
    if (this.timer) return;
    const tasks = loadAutomationTasks();
    let interruptedDirty = false;
    for (let i = 0; i < tasks.length; i += 1) {
      const updated = markInterruptedOnStartup(tasks[i], this.running, tasks[i].id);
      if (updated !== tasks[i]) {
        tasks[i] = updated;
        interruptedDirty = true;
      }
    }
    if (interruptedDirty) saveAutomationTasks(tasks);
    this.timer = setInterval(() => this.tick(), 30_000);
    this.tick();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  reload(): void {
    /* no-op: we load from disk each tick */
  }

  private tick(): void {
    const now = new Date();
    const minuteKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}T${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    if (minuteKey === this.lastCheckMinute) return;
    this.lastCheckMinute = minuteKey;

    const tasks = loadAutomationTasks();
    const dayOfWeek = now.getDay() === 0 ? 7 : now.getDay(); // 1=Mon..7=Sun
    const currentTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const currentDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

    let dirty = false;
    for (const task of tasks) {
      if (!task.enabled) continue;
      if (!this.isWithinDateRange(task, currentDate)) continue;
      if (!this.shouldRun(task, currentTime, currentDate, dayOfWeek)) continue;
      if (task.lastRunAt && task.lastRunAt.startsWith(minuteKey)) continue;

      task.lastRunAt = now.toISOString();
      Object.assign(task, markRunStarted(task, now.toISOString()));
      dirty = true;
      // queued phase intentionally emits without sessionId:
      // a new automation session is created inside executeTask (每次触发新开 session)，
      // 若此处就用 task.sessionId 打开窗格，会先显示上一轮的旧会话历史。
      emitAutomationTaskProgress({
        taskId: task.id,
        taskName: task.name,
        trigger: "schedule",
        phase: "queued",
        sessionId: undefined,
        ts: Date.now(),
      });
      void this.executeTask(task);
    }
    if (dirty) saveAutomationTasks(tasks);
  }

  private isWithinDateRange(task: AutomationTaskData, currentDate: string): boolean {
    const range = task.effectiveDateRange;
    if (!range) return true;
    if (range.start && currentDate < range.start) return false;
    if (range.end && currentDate > range.end) return false;
    return true;
  }

  private shouldRun(task: AutomationTaskData, currentTime: string, currentDate: string, dayOfWeek: number): boolean {
    const freq = task.frequency;
    switch (freq.type) {
      case "daily":
        return freq.time === currentTime && freq.days.includes(dayOfWeek);
      case "interval": {
        if (!freq.days.includes(dayOfWeek)) return false;
        const hour = new Date().getHours();
        return hour % freq.hours === 0 && currentTime.endsWith(":00");
      }
      case "once":
        return freq.date === currentDate && freq.time === currentTime;
      default:
        return false;
    }
  }

  private async executeTask(task: AutomationTaskData): Promise<void> {
    this.running.add(task.id);
    try {
      const result = await runAutomationTaskHttp(task, {
        reusePersistedSession: false,
        onSessionReady: (newSid) => {
          emitAutomationTaskProgress({
            taskId: task.id,
            taskName: task.name,
            trigger: "schedule",
            phase: "running",
            sessionId: newSid,
            ts: Date.now(),
          });
        },
      });
      const tasks = loadAutomationTasks();
      const found = tasks.find((t) => t.id === task.id);
      if (found) {
        const recorded = applyRunOutcome(found, {
          ok: result.ok,
          error: result.ok ? undefined : (sanitizeAutomationRunError(result.error) ?? "执行失败"),
        }, { trigger: "schedule", nowIso: new Date().toISOString() });
        Object.assign(found, recorded);
        if (!Object.prototype.hasOwnProperty.call(recorded, "runningSince")) delete found.runningSince;
        if (!Object.prototype.hasOwnProperty.call(recorded, "lastRunError")) delete found.lastRunError;
        saveAutomationTasks(tasks);
      }
      emitAutomationTaskProgress({
        taskId: task.id,
        taskName: task.name,
        trigger: "schedule",
        phase: result.ok ? "success" : "error",
        sessionId: result.sessionId || resolveAutomationSessionId(task) || undefined,
        message: result.error,
        ts: Date.now(),
      });
    } catch (err) {
      const tasks = loadAutomationTasks();
      const found = tasks.find((t) => t.id === task.id);
      if (found) {
        const recorded = applyRunOutcome(found, {
          ok: false,
          error: sanitizeAutomationRunError(err) ?? "执行异常",
        }, { trigger: "schedule", nowIso: new Date().toISOString() });
        Object.assign(found, recorded);
        if (!Object.prototype.hasOwnProperty.call(recorded, "runningSince")) delete found.runningSince;
        if (!Object.prototype.hasOwnProperty.call(recorded, "lastRunError")) delete found.lastRunError;
        saveAutomationTasks(tasks);
      }
      emitAutomationTaskProgress({
        taskId: task.id,
        taskName: task.name,
        trigger: "schedule",
        phase: "error",
        sessionId: resolveAutomationSessionId(task) || undefined,
        message: String(err),
        ts: Date.now(),
      });
    } finally {
      this.running.delete(task.id);
    }
  }
}

const automationScheduler = new AutomationScheduler();

/** HA mode: server-side scheduling disables the Electron-side scheduler (double-fire guard). */
function isServerAutomationScheduler(cfg: AgxConfig): boolean {
  const runtime = (cfg as { runtime?: { automation?: { scheduler?: unknown } } }).runtime;
  return runtime?.automation?.scheduler === "server";
}

const KNOWN_BASE_URLS: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  volcengine: "https://ark.cn-beijing.volces.com/api/v3",
  zhipu: "https://open.bigmodel.cn/api/paas/v4",
  bailian: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  qianfan: "https://aip.baidubce.com/rpc/2.0/ai_custom/v1",
  minimax: "https://api.minimax.chat/v1",
  kimi: "https://api.moonshot.cn/v1",
  deepseek: "https://api.deepseek.com/v1",
  mimo: "https://api.xiaomimimo.com/v1",
};

/** Treat UI placeholders as empty so we do not send `Bearer sk-...` to intranet gateways. */
function normalizeProviderApiKey(apiKey: string | undefined): string {
  const key = (apiKey ?? "").trim();
  if (!key) return "";
  if (/^sk-\.{2,}$/i.test(key)) return "";
  if (key === "sk-" || key.toLowerCase() === "your-api-key") return "";
  return key;
}

/** Omit Authorization when key is empty — intranet OpenAI-compatible gateways often need no auth. */
function openAiCompatAuthHeaders(apiKey: string | undefined): Record<string, string> {
  const key = normalizeProviderApiKey(apiKey);
  if (!key) return {};
  return { Authorization: `Bearer ${key}` };
}

function isModelsCatalogMissing(status: number, body: string): boolean {
  if (status === 404 || status === 405) return true;
  if (status !== 400 && status !== 422) return false;
  const lower = body.toLowerCase();
  return (
    lower.includes("not found")
    || lower.includes("not_found")
    || lower.includes("no route")
    || lower.includes("unknown path")
    || lower.includes("不存在")
  );
}

function isChatProbeTokenLimitFalseNegative(status: number, body: string): boolean {
  if (status !== 400) return false;
  const lower = body.toLowerCase();
  return (
    lower.includes("max_tokens")
    && (
      lower.includes("model output limit")
      || lower.includes("was reached")
      || lower.includes("too small")
      || lower.includes("must be")
    )
  );
}

function usesCustomBaseUrl(provider: string, baseUrl?: string): boolean {
  const custom = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!custom) return false;
  const known = (KNOWN_BASE_URLS[provider] ?? "").replace(/\/+$/, "");
  return custom !== known;
}

/** Many enterprise gateways only expose /chat/completions (no GET /models). */
async function probeOpenAiCompatChatReachable(
  base: string,
  apiKey: string,
): Promise<{ ok: boolean; error?: string }> {
  const url = `${base}/chat/completions`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const resp = await proxyAwareFetch(url, {
      method: "POST",
      headers: {
        ...openAiCompatAuthHeaders(apiKey),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "__near_connectivity_probe__",
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (resp.ok) return { ok: true };
    const body = await resp.text().catch(() => "");
    if (resp.status === 401 || resp.status === 403) {
      return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 200)}` };
    }
    if (resp.status >= 500) {
      return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 200)}` };
    }
    // Model/route validation errors still prove the chat endpoint is reachable.
    if (resp.status >= 400 && resp.status < 500) return { ok: true };
    return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 200)}` };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

// Bailian/DashScope vector models. The OpenAI-compatible `/models` endpoint
// does not list embedding SKUs, so we merge this catalog into fetch-models for
// the bailian provider (and any base URL pointing at dashscope). Keep in sync
// with desktop/src/utils/model-kind.ts.
const BAILIAN_TEXT_EMBEDDING_MODELS = [
  "text-embedding-v4",
  "text-embedding-v3",
  "text-embedding-v2",
  "text-embedding-v1",
];

const BAILIAN_MULTIMODAL_EMBEDDING_MODELS = [
  "multimodal-embedding-v1",
  "qwen3-vl-embedding",
  "qwen2.5-vl-embedding",
  "tongyi-embedding-vision-plus",
  "tongyi-embedding-vision-flash",
  "tongyi-embedding-vision-plus-2026-03-06",
  "tongyi-embedding-vision-flash-2026-03-06",
];

const BAILIAN_EMBEDDING_MODELS = [
  ...BAILIAN_TEXT_EMBEDDING_MODELS,
  ...BAILIAN_MULTIMODAL_EMBEDDING_MODELS,
];

// Zhipu OpenAI-compatible GET /models omits VLM chat SKUs (e.g. glm-4.6v).
const ZHIPU_DOCUMENTED_VLM_MODELS = [
  "glm-4.6v",
  "glm-5v-turbo",
  "glm-4.1v-thinking",
  "glm-4.6v-flash",
  "glm-4.1v-thinking-flash",
  "glm-4v-flash",
];

function isBailianLikeRequest(provider: string, base: string): boolean {
  return provider === "bailian" || provider === "dashscope" || /dashscope\.aliyuncs\.com/i.test(base);
}

function isZhipuLikeRequest(provider: string, base: string): boolean {
  return provider === "zhipu" || /open\.bigmodel\.cn/i.test(base);
}

function isOllamaLikeProvider(provider: string): boolean {
  return provider === "ollama" || provider.startsWith("custom_ollama_");
}

function normalizeOllamaApiBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "").replace(/\/v\d+$/i, "");
}

/** OpenAI-compatible API root; append /v1 when absent. Keep in sync with provider-display.ts */
function resolveOpenAiCompatApiBase(provider: string, baseUrl?: string): string {
  const raw = (baseUrl || KNOWN_BASE_URLS[provider] || "").trim().replace(/\/+$/, "");
  if (!raw) return raw;
  return /\/v\d(\/|$)/.test(raw) ? raw : `${raw}/v1`;
}

async function fetchOllamaModelNames(baseUrl: string): Promise<{
  ok: boolean;
  models?: string[];
  error?: string;
}> {
  const base = normalizeOllamaApiBase(baseUrl);
  if (!base) return { ok: false, error: "未知 API 地址" };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const resp = await proxyAwareFetch(`${base}/api/tags`, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 200)}` };
    }
    const data = await resp.json() as { models?: Array<{ name?: string }> };
    const models = (data.models ?? [])
      .map((m) => String(m.name ?? "").trim())
      .filter(Boolean);
    return { ok: true, models };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** Heuristic: does a model id look like an embedding SKU (text or multimodal)? */
function isEmbeddingModelId(model: string): boolean {
  const slug = (model || "").trim().toLowerCase();
  if (!slug) return false;
  const tail = slug.includes("/") ? (slug.split("/").pop() ?? slug) : slug;
  if (BAILIAN_EMBEDDING_MODELS.includes(tail)) return true;
  if (/(vl|vision|multimodal)[-_]?embedding|embedding[-_]?vision/.test(tail)) return true;
  return /embedding|bge-|gte-|e5-|text-embedding/.test(tail);
}

const PROVIDER_FALLBACK_MODELS: Record<string, string[]> = {
  minimax: [
    "MiniMax-M2.7",
    "MiniMax-M2.7-highspeed",
    "MiniMax-M2.5",
    "MiniMax-M2.5-highspeed",
    "MiniMax-M2.5-lightning",
    "MiniMax-M2.1",
    "MiniMax-M2.1-highspeed",
    "MiniMax-M2.1-lightning",
    "MiniMax-M2",
  ],
  deepseek: [
    "deepseek-v4-pro",
    "deepseek-v4-flash",
  ],
  mimo: [
    "mimo-v2.6-pro",
    "mimo-v2.6-flash",
  ],
};

/** ASR / TTS SKUs are not chat models. Hide them from the MiMo picker. */
function dropMimoNonChatModels(provider: string, models: string[]): string[] {
  if (provider !== "mimo") return models;
  return models.filter((id) => {
    const slug = id.toLowerCase().split("/").pop() ?? "";
    return !(slug.includes("-asr") || slug.includes("-tts"));
  });
}

function loadAgxConfig(): AgxConfig {
  if (!fs.existsSync(configPath("config.yaml"))) {
    return { version: "1", providers: {}, onboarding_completed: true, user_mode: "pro" };
  }
  try {
    const raw = yaml.load(fs.readFileSync(configPath("config.yaml"), "utf-8")) as AgxConfig;
    return raw ?? { version: "1", providers: {}, onboarding_completed: true, user_mode: "pro" };
  } catch {
    return { version: "1", providers: {}, onboarding_completed: true, user_mode: "pro" };
  }
}

function saveAgxConfig(cfg: AgxConfig): void {
  fs.mkdirSync(getAgxHomeDir(), { recursive: true });
  fs.writeFileSync(configPath("config.yaml"), yaml.dump(cfg, { lineWidth: -1 }), "utf-8");
}

function mirrorNearDataDirInConfig(resolved: string): void {
  fs.mkdirSync(resolved, { recursive: true });
  const cfgPath = path.join(resolved, "config.yaml");
  let cfg: AgxConfig = { version: "1", providers: {}, onboarding_completed: true, user_mode: "pro" };
  if (fs.existsSync(cfgPath)) {
    try {
      const loaded = yaml.load(fs.readFileSync(cfgPath, "utf-8")) as AgxConfig;
      if (loaded && typeof loaded === "object") cfg = loaded;
    } catch {
      /* keep default skeleton */
    }
  }
  const isDefault = path.resolve(resolved) === path.resolve(defaultAgenticxHomeDir());
  if (isDefault) {
    if (cfg.near) {
      delete cfg.near.data_dir;
      if (Object.keys(cfg.near).length === 0) delete cfg.near;
    }
  } else {
    cfg.near = { ...(cfg.near ?? {}), data_dir: resolved };
  }
  fs.writeFileSync(cfgPath, yaml.dump(cfg, { lineWidth: -1 }), "utf-8");
}

function readOpsToolsEnabled(cfg: AgxConfig): boolean {
  const raw = cfg.ops;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return true;
  if (raw.tools_enabled === undefined) return true;
  return Boolean(raw.tools_enabled);
}

function readAsyncToolsEnabled(cfg: AgxConfig): boolean {
  const raw = cfg.async_tools;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return true;
  const enabled = raw.enabled;
  if (enabled === undefined || enabled === null) return true;
  if (typeof enabled === "boolean") return enabled;
  if (typeof enabled === "number") return enabled !== 0;
  return ["true", "1", "yes"].includes(String(enabled).trim().toLowerCase());
}

const ASYNC_PATIENCE_VALUES = new Set(["immediate", "10s", "15s", "30s", "never"]);

function readAsyncPatience(cfg: AgxConfig): string {
  const raw = cfg.async_tools?.patience;
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return ASYNC_PATIENCE_VALUES.has(v) ? v : "15s";
}

function validateAsyncToolPatience(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(k).trim();
    const val = typeof v === "string" ? v.trim().toLowerCase() : "";
    if (!key || key.length > 64 || !ASYNC_PATIENCE_VALUES.has(val)) continue;
    out[key] = val;
    if (Object.keys(out).length >= 50) break;
  }
  return out;
}

function readAsyncToolPatience(cfg: AgxConfig): Record<string, string> {
  return validateAsyncToolPatience(cfg.async_tools?.tool_patience);
}

function loadSoulFile(pathName: string): string {
  try {
    return fs.readFileSync(pathName, "utf-8");
  } catch {
    return "";
  }
}

function saveSoulFile(pathName: string, content: string): void {
  fs.mkdirSync(path.dirname(pathName), { recursive: true });
  fs.writeFileSync(pathName, content, "utf-8");
}

function normalizeLocalFsPath(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  let expanded = "";
  if (trimmed.startsWith("file://")) {
    try {
      expanded = fileURLToPath(trimmed);
    } catch {
      expanded = decodeURIComponent(trimmed.replace(/^file:\/\//, ""));
    }
  } else {
    // Expand ~/… so renderer callers (e.g. WorkPanel agent_messages.json) resolve.
    expanded = expandDesktopLocalPath(trimmed);
  }
  return pickLocalFsPathCandidate(expanded, (candidate) => fs.existsSync(candidate));
}

function decodeLocalTextBuffer(buf: Buffer): { content: string; encodingError?: string } {
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    return { content: decoder.decode(buf) };
  } catch {
    return {
      content: "",
      encodingError:
        "文件不是有效的 UTF-8 编码（中文 SVG/文本可能显示乱码），请用 UTF-8 重新保存",
    };
  }
}

function prepareSvgMarkupForEmbed(raw: string): string {
  let s = String(raw ?? "").replace(/^\uFEFF/, "");
  s = s.replace(/^\s*<\?xml[^>]*\?>\s*/i, "");
  s = s.replace(/^\s*<!DOCTYPE[^>]*>\s*/i, "");
  return s.trim();
}

function buildSvgCharsetDataUrlFromBuffer(buf: Buffer): string {
  const decoded = decodeLocalTextBuffer(buf);
  const content = decoded.encodingError ? buf.toString("utf8") : decoded.content;
  const markup = prepareSvgMarkupForEmbed(content);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
}

function saveMetaWorkspaceMarkdown(kind: MetaWorkspaceHistoryKind, content: string): void {
  const workspaceDir = resolveMetaWorkspaceDir();
  snapshotMetaWorkspaceBeforeSave(workspaceDir, kind, content);
  saveSoulFile(resolveMetaWorkspaceMainPath(workspaceDir, kind), content);
}

function resolveAvatarSoulPath(avatarId: string): string {
  const id = String(avatarId || "").trim();
  if (!id || !/^[a-zA-Z0-9._-]+$/.test(id)) {
    throw new Error("invalid avatar id");
  }
  const root = path.resolve(configPath("avatars"));
  const target = path.resolve(path.join(configPath("avatars"), id, "SOUL.md"));
  if (!target.startsWith(root + path.sep)) {
    throw new Error("avatar soul path outside root");
  }
  return target;
}

function normalizeEmailConfig(input: unknown): EmailConfig {
  if (!input || typeof input !== "object") return { ...DEFAULT_EMAIL_CONFIG };
  const row = input as Partial<EmailConfig>;
  return {
    enabled: Boolean(row.enabled ?? true),
    smtp_host: String(row.smtp_host ?? "").trim(),
    smtp_port: Number(row.smtp_port ?? 587) || 587,
    smtp_username: String(row.smtp_username ?? "").trim(),
    smtp_password: String(row.smtp_password ?? ""),
    smtp_use_tls: Boolean(row.smtp_use_tls ?? true),
    from_email: String(row.from_email ?? "").trim(),
    default_to_email: String(row.default_to_email ?? "bingzhenli@hotmail.com").trim() || "bingzhenli@hotmail.com",
  };
}

function parseBooleanStrict(value: unknown, field: string): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(lowered)) return true;
    if (["false", "0", "no", "off"].includes(lowered)) return false;
  }
  throw new Error(`${field} must be boolean`);
}

function loadEmailConfigFromAgx(cfg: AgxConfig): EmailConfig {
  const email = cfg.notifications?.email;
  return normalizeEmailConfig(email);
}

function loadComputerUseEnabled(cfg: AgxConfig): boolean {
  const raw = cfg.computer_use;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const e = (raw as { enabled?: unknown }).enabled;
  if (typeof e === "boolean") return e;
  if (typeof e === "string") {
    const lowered = e.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(lowered)) return true;
  }
  return false;
}

function loadBrowserControlEnabled(cfg: AgxConfig): boolean {
  const raw = cfg.browser_control;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return true;
  const e = (raw as { enabled?: unknown }).enabled;
  if (typeof e === "boolean") return e;
  if (typeof e === "string") {
    const lowered = e.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(lowered)) return true;
    if (["false", "0", "no", "off"].includes(lowered)) return false;
  }
  return true;
}

function parseBooleanLoose(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(lowered)) return true;
    if (["false", "0", "no", "off"].includes(lowered)) return false;
  }
  return fallback;
}

function loadTrinityConfig(cfg: AgxConfig): TrinityConfig {
  const raw = (cfg as Record<string, unknown>).agent_harness_trinity;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_TRINITY_CONFIG };
  const row = raw as Record<string, unknown>;
  const rawNudge = Number(row.learning_nudge_interval);
  const rawMinCalls = Number(row.learning_min_tool_calls);
  const learningNudgeInterval =
    Number.isInteger(rawNudge) && rawNudge > 0 ? rawNudge : DEFAULT_TRINITY_CONFIG.learning_nudge_interval;
  const learningMinToolCalls =
    Number.isInteger(rawMinCalls) && rawMinCalls > 0 ? rawMinCalls : DEFAULT_TRINITY_CONFIG.learning_min_tool_calls;
  return {
    skill_protocol: parseBooleanLoose(row.skill_protocol, DEFAULT_TRINITY_CONFIG.skill_protocol),
    session_summary: parseBooleanLoose(row.session_summary, DEFAULT_TRINITY_CONFIG.session_summary),
    learning_enabled: parseBooleanLoose(row.learning_enabled, DEFAULT_TRINITY_CONFIG.learning_enabled),
    skill_manage_enabled: parseBooleanLoose(row.skill_manage_enabled, DEFAULT_TRINITY_CONFIG.skill_manage_enabled),
    learning_nudge_interval: learningNudgeInterval,
    learning_min_tool_calls: learningMinToolCalls,
  };
}

function validateEmailConfigPayload(input: unknown): { ok: true; config: EmailConfig } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "invalid payload: object required" };
  const payload = input as Record<string, unknown>;
  for (const key of Object.keys(payload)) {
    if (!EMAIL_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `invalid field: ${key}` };
    }
  }
  let enabled: boolean;
  let smtpUseTls: boolean;
  try {
    enabled = parseBooleanStrict(payload.enabled, "enabled");
    smtpUseTls = parseBooleanStrict(payload.smtp_use_tls, "smtp_use_tls");
  } catch (err) {
    return { ok: false, error: String(err) };
  }
  let smtpPort = 587;
  try {
    smtpPort = intValue(payload.smtp_port, "smtp_port");
  } catch (err) {
    return { ok: false, error: String(err) };
  }
  const normalized: EmailConfig = {
    enabled,
    smtp_host: String(payload.smtp_host ?? "").trim(),
    smtp_port: smtpPort,
    smtp_username: String(payload.smtp_username ?? "").trim(),
    smtp_password: String(payload.smtp_password ?? ""),
    smtp_use_tls: smtpUseTls,
    from_email: String(payload.from_email ?? "").trim(),
    default_to_email: String(payload.default_to_email ?? "bingzhenli@hotmail.com").trim() || "bingzhenli@hotmail.com",
  };
  if (!normalized.smtp_host.trim()) return { ok: false, error: "smtp_host is required" };
  if (!normalized.smtp_username.trim()) return { ok: false, error: "smtp_username is required" };
  if (!normalized.smtp_password.trim()) return { ok: false, error: "smtp_password is required" };
  if (!normalized.from_email.trim()) return { ok: false, error: "from_email is required" };
  if (!normalized.default_to_email.trim()) return { ok: false, error: "default_to_email is required" };
  return { ok: true, config: normalized };
}

function intValue(raw: unknown, field: string): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) throw new Error(`${field} must be integer`);
  return parsed;
}

function floatValue(raw: unknown, field: string, min?: number, max?: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) throw new Error(`${field} must be number`);
  if (min !== undefined && parsed < min) throw new Error(`${field} must be >= ${min}`);
  if (max !== undefined && parsed > max) throw new Error(`${field} must be <= ${max}`);
  return parsed;
}

function loadTurnArchiveConfig(cfg: AgxConfig): TurnArchiveConfig {
  const root = cfg as Record<string, unknown>;
  const memory = root.memory;
  if (!memory || typeof memory !== "object" || Array.isArray(memory)) {
    return { ...DEFAULT_TURN_ARCHIVE_CONFIG };
  }
  const section = (memory as Record<string, unknown>).turn_archive;
  if (!section || typeof section !== "object" || Array.isArray(section)) {
    return { ...DEFAULT_TURN_ARCHIVE_CONFIG };
  }
  const row = section as Record<string, unknown>;
  const rawMinChunk = Number(row.min_chunk_chars);
  const rawMaxChunks = Number(row.max_chunks_per_turn);
  const rawRecallLimit = Number(row.recall_turns_limit);
  const rawHalflife = Number(row.halflife_days);
  return {
    enabled: parseBooleanLoose(row.enabled, DEFAULT_TURN_ARCHIVE_CONFIG.enabled),
    min_chunk_chars:
      Number.isInteger(rawMinChunk) && rawMinChunk >= 1
        ? rawMinChunk
        : DEFAULT_TURN_ARCHIVE_CONFIG.min_chunk_chars,
    max_chunks_per_turn:
      Number.isInteger(rawMaxChunks) && rawMaxChunks >= 1
        ? rawMaxChunks
        : DEFAULT_TURN_ARCHIVE_CONFIG.max_chunks_per_turn,
    recall_turns_limit:
      Number.isInteger(rawRecallLimit) && rawRecallLimit >= 1
        ? rawRecallLimit
        : DEFAULT_TURN_ARCHIVE_CONFIG.recall_turns_limit,
    halflife_days:
      Number.isFinite(rawHalflife) && rawHalflife > 0
        ? rawHalflife
        : DEFAULT_TURN_ARCHIVE_CONFIG.halflife_days,
  };
}

function validateTurnArchiveConfigPayload(
  input: unknown,
): { ok: true; config: TurnArchiveConfig } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "invalid payload: object required" };
  const payload = input as Record<string, unknown>;
  for (const key of Object.keys(payload)) {
    if (!TURN_ARCHIVE_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `invalid field: ${key}` };
    }
  }
  let enabled: boolean;
  let minChunkChars: number;
  let maxChunksPerTurn: number;
  let recallTurnsLimit: number;
  let halflifeDays: number;
  try {
    enabled = parseBooleanStrict(payload.enabled, "enabled");
    minChunkChars = intValue(payload.min_chunk_chars, "min_chunk_chars");
    maxChunksPerTurn = intValue(payload.max_chunks_per_turn, "max_chunks_per_turn");
    recallTurnsLimit = intValue(payload.recall_turns_limit, "recall_turns_limit");
    halflifeDays = floatValue(payload.halflife_days, "halflife_days", 0.1, 365);
  } catch (err) {
    return { ok: false, error: String(err) };
  }
  if (minChunkChars < 1) return { ok: false, error: "min_chunk_chars must be >= 1" };
  if (maxChunksPerTurn < 1) return { ok: false, error: "max_chunks_per_turn must be >= 1" };
  if (recallTurnsLimit < 1) return { ok: false, error: "recall_turns_limit must be >= 1" };
  return {
    ok: true,
    config: {
      enabled,
      min_chunk_chars: minChunkChars,
      max_chunks_per_turn: maxChunksPerTurn,
      recall_turns_limit: recallTurnsLimit,
      halflife_days: halflifeDays,
    },
  };
}

function validateTrinityConfigPayload(input: unknown): { ok: true; config: TrinityConfig } | { ok: false; error: string } {
  if (!input || typeof input !== "object") return { ok: false, error: "invalid payload: object required" };
  const payload = input as Record<string, unknown>;
  for (const key of Object.keys(payload)) {
    if (!TRINITY_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `invalid field: ${key}` };
    }
  }
  let skillProtocol: boolean;
  let sessionSummary: boolean;
  let learningEnabled: boolean;
  let skillManageEnabled: boolean;
  let learningNudgeInterval: number;
  let learningMinToolCalls: number;
  try {
    skillProtocol = parseBooleanStrict(payload.skill_protocol, "skill_protocol");
    sessionSummary = parseBooleanStrict(payload.session_summary, "session_summary");
    learningEnabled = parseBooleanStrict(payload.learning_enabled, "learning_enabled");
    skillManageEnabled = parseBooleanStrict(payload.skill_manage_enabled, "skill_manage_enabled");
    learningNudgeInterval = intValue(payload.learning_nudge_interval, "learning_nudge_interval");
    learningMinToolCalls = intValue(payload.learning_min_tool_calls, "learning_min_tool_calls");
  } catch (err) {
    return { ok: false, error: String(err) };
  }
  if (learningNudgeInterval < 1) {
    return { ok: false, error: "learning_nudge_interval must be >= 1" };
  }
  if (learningMinToolCalls < 1) {
    return { ok: false, error: "learning_min_tool_calls must be >= 1" };
  }
  return {
    ok: true,
    config: {
      skill_protocol: skillProtocol,
      session_summary: sessionSummary,
      learning_enabled: learningEnabled,
      skill_manage_enabled: skillManageEnabled,
      learning_nudge_interval: learningNudgeInterval,
      learning_min_tool_calls: learningMinToolCalls,
    },
  };
}

let mainWindow: BrowserWindow | null = null;
let mainWindowReadyToShow = false;
let mainWindowRevealPending = false;

function showMainWindowSafely(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindowRevealPending = true;
  if (!mainWindowReadyToShow) return;
  mainWindowRevealPending = false;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function revealMainWindowAfterSplash(options?: { fade?: boolean }): Promise<void> {
  await closeSplash({ fade: options?.fade ?? true });
  if (startHidden) return;
  showMainWindowSafely();
}
let startHidden = false;
let tray: Tray | null = null;
const WIN_TITLE_BAR_OVERLAY_HEIGHT = 44;
type WinTitleBarTheme = "dark" | "light" | "dim";
let winTitleBarOverlayTheme: WinTitleBarTheme = "dark";

function winTitleBarOverlayForTheme(theme: WinTitleBarTheme = "dark") {
  switch (theme) {
    case "light":
      return { color: "#ffffff", symbolColor: "#111827", height: WIN_TITLE_BAR_OVERLAY_HEIGHT };
    case "dim":
      return { color: "#1e1e1e", symbolColor: "#f6f7f9", height: WIN_TITLE_BAR_OVERLAY_HEIGHT };
    default:
      return { color: "#26262a", symbolColor: "#ffffff", height: WIN_TITLE_BAR_OVERLAY_HEIGHT };
  }
}

function applyWinTitleBarOverlay(theme: WinTitleBarTheme = winTitleBarOverlayTheme): void {
  if (process.platform !== "win32" || !mainWindow || mainWindow.isDestroyed() || focusModeActive) return;
  try {
    mainWindow.setTitleBarOverlay(winTitleBarOverlayForTheme(theme));
    winTitleBarOverlayTheme = theme;
  } catch {
    // ignore unsupported builds
  }
}

/** When true, the scheduled bounds save is skipped so focus-mode's tiny
 *  capsule size is never persisted to layout.json. */
let focusModeActive = false;
/** Saved bounds captured right before entering focus mode; restored on exit. */
let focusModePreviousBounds: { x: number; y: number; width: number; height: number } | null = null;
let focusModeWasMaximized = false;
let apiPort = 8000;
const apiToken = crypto.randomBytes(16).toString("hex");
const maStreams = new MaStreamRegistry();
const maStreamOwners = new Set<number>();
const MA_SESSION_ID_RE = /^[A-Za-z0-9]{26}$/;
const MA_STREAM_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
let serveProcess: ChildProcess | null = null;
let feishuProcess: ChildProcess | null = null;
let wechatSidecarProcess: ChildProcess | null = null;
let wechatSidecarPort = 0;
let tmeetAuthProcess: ChildProcess | null = null;
let tmeetAuthBusy = false;
let tmeetInstallPromise: Promise<string> | null = null;
let tmeetBinaryValidationCache: {
  path: string;
  size: number;
  mtimeMs: number;
  valid: boolean;
} | null = null;
let githubAuthProcess: ChildProcess | null = null;
let githubAuthBusy = false;
let githubInstallPromise: Promise<string> | null = null;
/** Active Device Flow canceller — closes login promise and kills gh process. */
let cancelActiveGithubLogin: ((reason?: string) => void) | null = null;
let githubBinaryValidationCache: {
  path: string;
  size: number;
  mtimeMs: number;
  valid: boolean;
} | null = null;
let feishuAuthProcess: ChildProcess | null = null;
let feishuAuthBusy = false;
let feishuInstallPromise: Promise<string> | null = null;
/** Active Feishu Device Flow canceller — closes login promise and kills lark-cli process. */
let cancelActiveFeishuLogin: ((reason?: string) => void) | null = null;
let feishuBinaryValidationCache: {
  path: string;
  size: number;
  mtimeMs: number;
  valid: boolean;
} | null = null;
let wecomAuthPty: import("node-pty").IPty | null = null;
let wecomAuthBusy = false;
let wecomInstallPromise: Promise<string> | null = null;
/** Active WeCom init canceller — closes login promise and kills wecom-cli PTY. */
let cancelActiveWecomLogin: ((reason?: string) => void) | null = null;
let wecomBinaryValidationCache: {
  path: string;
  size: number;
  mtimeMs: number;
  valid: boolean;
} | null = null;
let qqmailAuthProcess: ChildProcess | null = null;
let qqmailAuthBusy = false;
let qqmailInstallPromise: Promise<string> | null = null;
let cancelActiveQqmailLogin: ((reason?: string) => void) | null = null;
let qqmailBinaryValidationCache: {
  path: string;
  size: number;
  mtimeMs: number;
  valid: boolean;
} | null = null;
let isQuitting = false;
let serveStdoutBuffer = "";
let serveStderrBuffer = "";
let remoteConfig: ResolvedRemoteConfig | null = null;
let skillsDirWatchers: fs.FSWatcher[] = [];
let skillsChangedDebounceTimer: NodeJS.Timeout | null = null;
let agxAccountLoginPollTimer: NodeJS.Timeout | null = null;
let agxAccountLoginDeviceId: string | null = null;
let agxAccountLoginPollTicks = 0;
/** 企业门户设备授权：deviceSecret 只驻留主进程内存，禁止写盘或回传渲染进程。 */
let enterpriseLoginPollTimer: NodeJS.Timeout | null = null;
let enterpriseLoginCtx: { deviceId: string; deviceSecret: string; baseUrl: string } | null = null;
let enterpriseLoginPollTicks = 0;
let enterpriseLoginFailStreak = 0;

function clearEnterpriseLoginPoll(): void {
  if (enterpriseLoginPollTimer) {
    clearInterval(enterpriseLoginPollTimer);
    enterpriseLoginPollTimer = null;
  }
  enterpriseLoginCtx = null;
  enterpriseLoginPollTicks = 0;
  enterpriseLoginFailStreak = 0;
}

const AGX_ACCOUNT_WEB_BASE_DEFAULT = "https://www.agxbuilder.com";

function getAgxAccountWebBase(): string {
  const raw = process.env.AGX_ACCOUNT_WEB_BASE?.trim();
  if (raw) return raw.replace(/\/+$/, "");
  return AGX_ACCOUNT_WEB_BASE_DEFAULT;
}

function clearAgxAccountLoginPoll(): void {
  if (agxAccountLoginPollTimer) {
    clearInterval(agxAccountLoginPollTimer);
    agxAccountLoginPollTimer = null;
  }
  agxAccountLoginDeviceId = null;
  agxAccountLoginPollTicks = 0;
}

function loadRemoteConfig(): ResolvedRemoteConfig | null {
  const cfg = loadAgxConfig();
  const rs = cfg.remote_server;
  if (!rs?.enabled) return null;
  const url = (rs.url || "").trim().replace(/\/+$/, "");
  if (!url) return null;
  return { url, token: (rs.token || "").trim() };
}

/** Stable localStorage namespace key for renderer (host:port, lowercased). */
function backendScopeFromRemoteConfig(cfg: ResolvedRemoteConfig | null): string {
  if (!cfg) return "local";
  const url = cfg.url.trim().replace(/\/+$/, "");
  if (!url) return "local";
  try {
    const withProto = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? url : `http://${url}`;
    const u = new URL(withProto);
    const host = u.hostname.toLowerCase();
    const port = u.port || (u.protocol === "https:" ? "443" : "80");
    return `${host}:${port}`;
  } catch {
    return url.toLowerCase();
  }
}

function getInjectedConnectionMode(): "local" | "remote" {
  return remoteConfig ? "remote" : "local";
}

function getInjectedBackendScope(): string {
  return backendScopeFromRemoteConfig(remoteConfig);
}

function notifyRendererConnectionModeChanged(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("agx-connection-mode-changed");
}

function actionAuditUploaderDeps() {
  return {
    loadConfig: loadAgxConfig,
    fetchImpl: proxyAwareFetch,
    agxHome: getAgxHomeDir(),
    now: () => Date.now(),
  };
}

let stopActionAuditUploader: (() => void) | null = null;

function ensureActionAuditUploader(): void {
  if (stopActionAuditUploader) return;
  stopActionAuditUploader = startActionAuditUploader(actionAuditUploaderDeps());
}

function notifyRendererStudioReady(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("agx-studio-ready");
  void scheduleEnterpriseCapabilitySync().catch((error) => {
    console.warn(`[enterprise] capability sync failed: ${String(error)}`);
  });
  ensureActionAuditUploader();
}

async function pingRemoteServer(config: ResolvedRemoteConfig, timeoutMs = 10000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${config.url}/api/session`, {
      headers: { "x-agx-desktop-token": config.token },
      signal: controller.signal,
    });
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function getStudioUrl(): string {
  if (remoteConfig) return remoteConfig.url;
  let port = apiPort;
  if (!Number.isFinite(port) || port <= 0) {
    try {
      const portFile = configPath("serve.port");
      const text = fs.existsSync(portFile) ? fs.readFileSync(portFile, "utf-8").trim() : "";
      const parsed = Number.parseInt(text, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        port = parsed;
      }
    } catch {
      // best-effort fallback only
    }
  }
  return `http://127.0.0.1:${port}`;
}

function getStudioToken(): string {
  return remoteConfig ? remoteConfig.token : apiToken;
}

async function scheduleEnterpriseCapabilitySync(): Promise<{ ok: boolean; skipped?: boolean }> {
  const cfg = loadAgxConfig();
  if (!hasEnterprisePat(cfg)) return { ok: true, skipped: true };
  const token = String(cfg.enterprise?.token ?? "").trim();
  const portal = String(cfg.enterprise?.base_url ?? "").trim().replace(/\/+$/, "");
  let capabilities = cfg.enterprise?.capabilities;
  let agentPolicy: unknown = cfg.enterprise?.agent_action_policy;
  if (portal) {
    try {
      const resp = await proxyAwareFetch(`${portal}/api/desktop/bootstrap`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          data?: { capabilities?: unknown; policy?: { agentActions?: unknown } };
        };
        capabilities = json.data?.capabilities ?? capabilities;
        if (json.data?.policy && "agentActions" in json.data.policy) {
          agentPolicy = json.data.policy.agentActions;
        }
      }
    } catch (error) {
      console.warn(`[enterprise] bootstrap capabilities failed: ${String(error)}`);
    }
  }
  const studioUrl = getStudioUrl();
  const studioToken = getStudioToken();
  const result = await applyEnterpriseCapabilitiesToDisk({
    cfg,
    token,
    capabilities,
    readMcpDocument: () => readMcpDocumentViaStudio(studioUrl, studioToken),
    writeMcpDocument: (document) => writeMcpDocumentViaStudio(studioUrl, studioToken, document),
    fetchSkillBundle: async (uri, digest) => {
      const resp = await proxyAwareFetch(uri, { signal: AbortSignal.timeout(15_000) });
      if (!resp.ok) return null;
      return digestSkillBundle(await resp.text(), digest);
    },
    writeSkill: writeManagedSkill,
    removeSkill: removeManagedSkill,
  });
  if (cfg.enterprise) {
    cfg.enterprise.capabilities = normalizeEnterpriseCapabilities(capabilities);
    cfg.enterprise.managed_mcp_servers = result.managedMcp;
    cfg.enterprise.managed_skills = result.managedSkills;
    cfg.enterprise.agent_action_policy = normalizeAgentActionPolicy(agentPolicy);
    saveAgxConfig(cfg);
  }
  if (!result.skipped && (result.managedSkills.length > 0 || result.managedMcp.length > 0)) {
    emitSkillsChanged();
  }
  return { ok: true, skipped: result.skipped };
}

function isRemoteMode(): boolean {
  return Boolean(remoteConfig);
}

/**
 * Fetch JSON from the studio backend (local or remote depending on mode) with
 * the Desktop auth token attached. Used by remote-mode provider IPC bridges.
 */
async function studioFetchJson(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<{ ok: boolean; status: number; data?: any; error?: string }> {
  const headers: Record<string, string> = {
    "x-agx-desktop-token": getStudioToken(),
  };
  let body: BodyInit | undefined;
  if (init?.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.body);
  }
  try {
    const resp = await fetchStudioBackend(path, {
      method: init?.method ?? "GET",
      headers,
      body,
    });
    let data: any = undefined;
    try {
      data = await resp.json();
    } catch {
      // ignore body decode errors
    }
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        data,
        error: `HTTP ${resp.status}${data?.detail ? `: ${data.detail}` : ""}`,
      };
    }
    return { ok: true, status: resp.status, data };
  } catch (err) {
    return { ok: false, status: 0, error: String(err) };
  }
}

// ── Studio readiness barrier ─────────────────────────────────────
// Background:
// On macOS `app.on("activate")` may fire while we are still inside
// `await startStudioServe()` / `await waitServeReady()`. The window
// then opens early, the renderer mounts, and the AvatarSidebar /
// SessionHistoryPanel immediately invoke list-avatars / list-groups /
// list-sessions / load-automation-tasks. Without a barrier those
// fetches hit a not-yet-listening 127.0.0.1 port, get caught and
// returned as `{ ok: false, ... empty list }`, and the renderer
// silently treats them as "no data" — the user sees "暂无分身" until
// some unrelated re-render triggers another fetch (issue #11).
//
// `studioReady` flips to true once the local serve has answered a
// real request (or once a remote ping succeeded). Any IPC handler
// that hits the studio API can `await waitForStudio(timeoutMs)`
// before its first attempt so the cold-start window is hidden from
// the renderer instead of producing a misleading empty list.
let studioReady = false;
const studioReadyWaiters: Array<() => void> = [];

function markStudioReady(): void {
  if (studioReady) return;
  studioReady = true;
  const queued = studioReadyWaiters.splice(0);
  for (const cb of queued) {
    try { cb(); } catch { /* noop */ }
  }
  notifyRendererStudioReady();
  // Only arm splash force-show after backend is ready so the main window
  // does not appear with empty avatars/sessions during cold start.
  scheduleSplashForceShowFallback(() => {
    if (startHidden) return;
    showMainWindowSafely();
  });
}

function resetStudioReady(): void {
  studioReady = false;
}

function waitForStudio(timeoutMs = 30000): Promise<boolean> {
  if (studioReady) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const onReady = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const idx = studioReadyWaiters.indexOf(onReady);
      if (idx >= 0) studioReadyWaiters.splice(idx, 1);
      resolve(false);
    }, timeoutMs);
    studioReadyWaiters.push(onReady);
  });
}

/** Keep in sync with `desktop/src/utils/splash-preload-core.ts`. */
const PRELOAD_READY_BUDGET_MS = 40_000;
const PRELOAD_FETCH_TIMEOUT_MS = 10_000;
const SESSION_MESSAGES_FETCH_TIMEOUT_MS = 30_000;

function withFetchTimeout<T>(
  promise: Promise<T>,
  fallback: T,
  timeoutMs = PRELOAD_FETCH_TIMEOUT_MS
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      setTimeout(() => resolve(fallback), timeoutMs);
    }),
  ]);
}

const STUDIO_BACKEND_FETCH_TIMEOUT_MS = 20_000;

/** Settings-tab and studio IPC: wait for local serve readiness, then fetch with timeout. */
async function fetchStudioBackend(path: string, init?: RequestInit): Promise<Response> {
  if (!isRemoteMode()) {
    await waitForStudio(60_000);
  }
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const url = `${getStudioUrl()}${normalized}`;
  const headers = new Headers(init?.headers ?? undefined);
  if (!headers.has("x-agx-desktop-token")) {
    headers.set("x-agx-desktop-token", getStudioToken());
  }
  return fetch(url, {
    ...init,
    headers,
    signal: init?.signal ?? AbortSignal.timeout(STUDIO_BACKEND_FETCH_TIMEOUT_MS),
  });
}

async function fetchListAvatarsOnce(): Promise<{ ok: boolean; avatars: unknown[] }> {
  try {
    const resp = await fetch(`${getStudioUrl()}/api/avatars`, {
      headers: { "x-agx-desktop-token": getStudioToken() },
    });
    if (!resp.ok) return { ok: false, avatars: [] };
    const data = (await resp.json()) as { ok?: boolean; avatars?: unknown[] };
    return { ok: Boolean(data.ok), avatars: Array.isArray(data.avatars) ? data.avatars : [] };
  } catch {
    return { ok: false, avatars: [] };
  }
}

async function fetchListGroupsOnce(): Promise<{ ok: boolean; groups: unknown[] }> {
  try {
    const resp = await fetch(`${getStudioUrl()}/api/groups`, {
      headers: { "x-agx-desktop-token": getStudioToken() },
    });
    if (!resp.ok) return { ok: false, groups: [] };
    const data = (await resp.json()) as { ok?: boolean; groups?: unknown[] };
    return { ok: Boolean(data.ok), groups: Array.isArray(data.groups) ? data.groups : [] };
  } catch {
    return { ok: false, groups: [] };
  }
}

async function fetchListSessionsOnce(
  avatarId?: string
): Promise<{ ok: boolean; sessions: unknown[] }> {
  try {
    const params = avatarId ? `?avatar_id=${encodeURIComponent(avatarId)}` : "";
    const resp = await fetch(`${getStudioUrl()}/api/sessions${params}`, {
      headers: { "x-agx-desktop-token": getStudioToken() },
    });
    if (!resp.ok) return { ok: false, sessions: [] };
    const data = (await resp.json()) as { ok?: boolean; sessions?: unknown[] };
    return { ok: Boolean(data.ok), sessions: Array.isArray(data.sessions) ? data.sessions : [] };
  } catch {
    return { ok: false, sessions: [] };
  }
}

async function fetchListAvatarsCore(): Promise<{ ok: boolean; avatars: unknown[] }> {
  await waitForStudio();
  return fetchListAvatarsOnce();
}

async function fetchListSessionsCore(avatarId?: string): Promise<{ ok: boolean; sessions: unknown[] }> {
  await waitForStudio();
  return fetchListSessionsOnce(avatarId);
}

async function fetchListTaskspacesCore(
  sessionId: string
): Promise<{ ok: boolean; workspaces: unknown[]; error?: string }> {
  const sid = String(sessionId || "").trim();
  if (!sid) return { ok: false, workspaces: [], error: "sessionId is required" };
  try {
    const resp = await fetch(
      `${getStudioUrl()}/api/taskspace/workspaces?session_id=${encodeURIComponent(sid)}`,
      { headers: { "x-agx-desktop-token": getStudioToken() } }
    );
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return { ok: false, workspaces: [], error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
    }
    const data = (await resp.json()) as { ok?: boolean; workspaces?: unknown[] };
    return {
      ok: Boolean(data.ok),
      workspaces: Array.isArray(data.workspaces) ? data.workspaces : [],
    };
  } catch (err) {
    return { ok: false, workspaces: [], error: String(err) };
  }
}

async function fetchSessionMessagesCore(
  sessionId: string
): Promise<{ ok: boolean; messages: unknown[]; error?: string }> {
  const sid = String(sessionId || "").trim();
  if (!sid) return { ok: false, messages: [], error: "sessionId is required" };
  try {
    const resp = await fetch(
      `${getStudioUrl()}/api/session/messages?session_id=${encodeURIComponent(sid)}`,
      { headers: { "x-agx-desktop-token": getStudioToken() } }
    );
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return { ok: false, messages: [], error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
    }
    const data = (await resp.json()) as { ok?: boolean; messages?: unknown[] };
    return {
      ok: Boolean(data.ok),
      messages: Array.isArray(data.messages) ? data.messages : [],
    };
  } catch (err) {
    return { ok: false, messages: [], error: String(err) };
  }
}

type SessionMessagesPageOptions = {
  tailRounds?: number;
  tailLimit?: number;
  beforeIndex?: number;
  limit?: number;
};

type SessionMessagesPageResult = {
  ok: boolean;
  messages: unknown[];
  start_index?: number;
  total_count?: number;
  has_older?: boolean;
  error?: string;
};

async function fetchSessionMessagesPageCore(
  sessionId: string,
  options: SessionMessagesPageOptions = {}
): Promise<SessionMessagesPageResult> {
  const sid = String(sessionId || "").trim();
  if (!sid) {
    return { ok: false, messages: [], error: "sessionId is required" };
  }
  const params = new URLSearchParams({ session_id: sid });
  if (typeof options.tailRounds === "number" && Number.isFinite(options.tailRounds)) {
    params.set("tail_rounds", String(Math.max(1, Math.floor(options.tailRounds))));
    if (typeof options.tailLimit === "number" && Number.isFinite(options.tailLimit)) {
      params.set("tail_limit", String(Math.max(1, Math.floor(options.tailLimit))));
    }
  } else if (typeof options.beforeIndex === "number" && Number.isFinite(options.beforeIndex)) {
    params.set("before_index", String(Math.max(0, Math.floor(options.beforeIndex))));
    params.set("limit", String(Math.max(1, Math.floor(options.limit ?? 20))));
  } else {
    return { ok: false, messages: [], error: "tailRounds or beforeIndex is required" };
  }
  try {
    const resp = await fetch(`${getStudioUrl()}/api/session/messages?${params.toString()}`, {
      headers: { "x-agx-desktop-token": getStudioToken() },
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return { ok: false, messages: [], error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
    }
    const data = (await resp.json()) as SessionMessagesPageResult & { ok?: boolean };
    return {
      ok: Boolean(data.ok),
      messages: Array.isArray(data.messages) ? data.messages : [],
      start_index: typeof data.start_index === "number" ? data.start_index : undefined,
      total_count: typeof data.total_count === "number" ? data.total_count : undefined,
      has_older: typeof data.has_older === "boolean" ? data.has_older : undefined,
    };
  } catch (err) {
    return { ok: false, messages: [], error: String(err) };
  }
}

function emitSkillsChanged(): void {
  if (skillsChangedDebounceTimer) {
    clearTimeout(skillsChangedDebounceTimer);
  }
  skillsChangedDebounceTimer = setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("skills-changed");
    }
  }, 300);
}

function emitAutomationTaskProgress(payload: AutomationTaskProgressPayload): void {
  const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
  for (const win of wins) {
    win.webContents.send("automation-task-progress", payload);
  }
}

function buildSkillWatchRoots(): string[] {
  const roots = [
    path.join(getAgxHomeDir(), "skills"),
    path.join(os.homedir(), ".agents", "skills"),
    path.join(os.homedir(), ".agent", "skills"),
    path.join(os.homedir(), ".claude", "skills"),
    path.join(os.homedir(), ".cursor", "skills"),
  ];
  // Project-local skill roots are useful in dev only. In packaged apps, cwd can
  // be "/" or app bundle internals; forcing mkdir there causes ENOENT/EACCES.
  if (!app.isPackaged) {
    roots.push(
      path.join(process.cwd(), ".agents", "skills"),
      path.join(process.cwd(), ".agent", "skills"),
      path.join(process.cwd(), ".claude", "skills"),
    );
  }
  const dedup = new Set<string>();
  for (const root of roots) {
    dedup.add(path.resolve(root));
  }
  return Array.from(dedup);
}

function startSkillsDirWatcher(): void {
  if (skillsDirWatchers.length > 0) return;
  const managedSkillsRoot = path.resolve(path.join(getAgxHomeDir(), "skills"));
  for (const watchRoot of buildSkillWatchRoots()) {
    // Only create AgenticX-managed root. External roots should be watched iff present.
    if (watchRoot === managedSkillsRoot) {
      fs.mkdirSync(watchRoot, { recursive: true });
    } else if (!fs.existsSync(watchRoot)) {
      continue;
    }
    try {
      const one = fs.watch(
        watchRoot,
        { recursive: true },
        (_eventType, filename) => {
          const name = String(filename || "");
          if (!name || !name.endsWith("SKILL.md")) return;
          emitSkillsChanged();
        },
      );
      skillsDirWatchers.push(one);
    } catch (err) {
      console.warn("[main] skills watcher start failed:", watchRoot, err);
    }
  }
}

function stopSkillsDirWatcher(): void {
  if (skillsChangedDebounceTimer) {
    clearTimeout(skillsChangedDebounceTimer);
    skillsChangedDebounceTimer = null;
  }
  if (skillsDirWatchers.length > 0) {
    try {
      for (const one of skillsDirWatchers) {
        one.close();
      }
    } catch {
      /* noop */
    }
    skillsDirWatchers = [];
  }
}

// Suppress noisy Chromium network diagnostics
// (e.g. chunked upload stream warnings during aborted renderer requests).
// Set AGX_CHROMIUM_QUIET=0 to re-enable Chromium internals logs for debugging.
if (process.env.AGX_CHROMIUM_QUIET !== "0") {
  app.commandLine.appendSwitch("log-level", "3");
  app.commandLine.appendSwitch("disable-logging");
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("failed to pick free port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

function resolveMenuLocale(locale?: AppLocale): AppLocale {
  return (
    locale ??
    normalizeLayoutLocale(loadLayoutData().locale) ??
    localeFromOsTag(app.getLocale())
  );
}

/**
 * ED-071: display name shared with the renderer (same env var name, same
 * unset/empty fallback). Renderer resolves it in src/constants/branding.ts.
 */
const DESKTOP_DISPLAY_NAME =
  String(process.env.VITE_AGX_DISPLAY_NAME ?? "").trim() || "Near";

function buildMenuTemplate(locale?: AppLocale): MenuItemConstructorOptions[] {
  const resolved = resolveMenuLocale(locale);
  const settingsLabel = resolved === "en" ? "Settings" : "设置";
  if (process.platform === "darwin") {
    return [
      {
        label: DESKTOP_DISPLAY_NAME,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { label: settingsLabel, click: () => mainWindow?.webContents.send("open-settings") },
          { type: "separator" },
          { role: "quit" }
        ]
      },
      {
        label: "Edit",
        submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }]
      },
      {
        label: "Window",
        submenu: [{ role: "minimize" }, { role: "close" }]
      }
    ];
  }
  return [
    { role: "fileMenu" },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" }
  ];
}

function pathListSeparator(): string {
  return process.platform === "win32" ? ";" : ":";
}

/** Monorepo root when running `npm run dev` from desktop/ (has pyproject name=agenticx). */
function findAgenticxSourceRoot(): string | null {
  const cwd = process.cwd();
  const candidates = [cwd, path.resolve(cwd, ".."), path.resolve(cwd, "../..")];
  for (const root of candidates) {
    const pp = path.join(root, "pyproject.toml");
    try {
      const text = fs.readFileSync(pp, "utf-8");
      if (/name\s*=\s*["']agenticx["']/m.test(text)) {
        return root;
      }
    } catch {
      /* noop */
    }
  }
  return null;
}

/** Editable / venv installs: agx lives under repo `.venv` while `npm run dev` cwd is usually `desktop/`. */
function repoAdjacentVenvBinDirs(): string[] {
  const cwd = process.cwd();
  const sub = process.platform === "win32" ? "Scripts" : "bin";
  const roots = [cwd, path.resolve(cwd, "..")];
  const out: string[] = [];
  for (const root of roots) {
    for (const name of [".venv", "venv"]) {
      const p = path.join(root, name, sub);
      try {
        if (fs.statSync(p).isDirectory()) {
          out.push(p);
        }
      } catch {
        /* noop */
      }
    }
  }
  return out;
}

/**
 * User-level managed venv at ~/.agenticx/.venv. Created/repaired via the
 * "repair backend deps" IPC (one-click fix). Used for end-users who run Near
 * without a bundled backend and without a repo-adjacent dev `.venv`.
 */
function userManagedVenvBinDir(): string {
  const sub = process.platform === "win32" ? "Scripts" : "bin";
  return path.join(getAgxHomeDir(), ".venv", sub);
}

/** Same as above but only returned when it actually exists on disk. */
function existingUserManagedVenvBinDirs(): string[] {
  const dir = userManagedVenvBinDir();
  try {
    if (fs.statSync(dir).isDirectory()) return [dir];
  } catch {
    /* not present */
  }
  return [];
}

/** Python interpreter inside the user-managed venv (may not exist yet). */
function userManagedVenvPython(): string {
  const exe = process.platform === "win32" ? "python.exe" : "python";
  return path.join(userManagedVenvBinDir(), exe);
}

function pythonForVenvDir(venvDir: string): string {
  const sub = process.platform === "win32" ? "Scripts" : "bin";
  const exe = process.platform === "win32" ? "python.exe" : "python";
  return path.join(venvDir, sub, exe);
}

/**
 * Development checkouts own their Python environment. Never repair one source
 * tree by overwriting the shared end-user venv, otherwise another checkout's
 * editable install can become the Desktop backend.
 */
function backendRepairVenvDir(): string {
  if (!app.isPackaged) {
    const repoBinDir = repoAdjacentVenvBinDirs()[0];
    if (repoBinDir) return path.dirname(repoBinDir);
    const sourceRoot = findAgenticxSourceRoot();
    if (sourceRoot) return path.join(sourceRoot, ".venv");
  }
  return path.join(getAgxHomeDir(), ".venv");
}

/** Find an executable by candidate names across the augmented PATH dirs. */
function findExecOnPath(augmentedPath: string, names: string[]): string | null {
  const dirs = augmentedPath.split(pathListSeparator());
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
        return candidate;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/**
 * Resolve the Python interpreter the backend currently uses, for dependency
 * diagnosis. Follow the resolved agx executable first so a development
 * checkout cannot diagnose a different checkout's shared managed venv.
 */
function resolveBackendPython(augmentedPath: string): string | null {
  const agx = findAgxBinaryOnPath(augmentedPath);
  if (agx) {
    const dir = path.dirname(agx);
    const names = process.platform === "win32" ? ["python.exe", "python3.exe"] : ["python", "python3"];
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  const venvPy = userManagedVenvPython();
  if (fs.existsSync(venvPy)) return venvPy;
  return findExecOnPath(augmentedPath, process.platform === "win32" ? ["python.exe", "python3.exe"] : ["python3", "python"]);
}

/**
 * Find a base Python (>=3.10) to bootstrap a runtime venv. Skips the target
 * and other internal venvs to avoid a chicken-and-egg dependency.
 */
function findBasePython(augmentedPath: string, excludedVenvBinDirs: string[] = [userManagedVenvBinDir()]): string | null {
  const excluded = new Set(excludedVenvBinDirs.map((dir) => path.normalize(dir)));
  const dirs = augmentedPath.split(pathListSeparator()).filter((d) => !excluded.has(path.normalize(d)));
  const names = process.platform === "win32" ? ["python.exe", "python3.exe"] : ["python3", "python"];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
        return candidate;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

function nvmNodeBinDirs(home: string): string[] {
  if (process.platform === "win32") return [];
  const root = path.join(home, ".nvm", "versions", "node");
  const out: string[] = [];
  const currentBin = path.join(home, ".nvm", "current", "bin");
  try {
    if (fs.statSync(currentBin).isDirectory()) out.push(currentBin);
  } catch {
    /* noop */
  }
  try {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    const dirs = entries
      .filter((e) => e.isDirectory())
      .map((e) => path.join(root, e.name, "bin"))
      .filter((p) => {
        try {
          return fs.statSync(p).isDirectory();
        } catch {
          return false;
        }
      });
    // Prefer newer versions first while keeping deterministic order.
    out.push(...dirs.sort().reverse());
    return out;
  } catch {
    return out;
  }
}

function buildAugmentedPath(): string {
  const home = os.homedir();
  const sep = pathListSeparator();
  const basePath =
    process.env.PATH ?? (process.platform === "win32" ? "" : "/usr/bin:/bin");

  // Source checkouts must run their own repo-local backend. The shared managed
  // venv is an end-user fallback and may contain an editable install belonging
  // to another checkout (for example a parallel experimental repository).
  const userVenvDirs = existingUserManagedVenvBinDirs();
  const repoVenvDirs = repoAdjacentVenvBinDirs();
  const preferredVenvDirs = app.isPackaged
    ? [...userVenvDirs, ...repoVenvDirs]
    : [...repoVenvDirs, ...userVenvDirs];
  let extraPaths: string[];
  let trailingPaths: string[] = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || "";
    const appDataRoaming = process.env.APPDATA || "";
    const pyWinFolders = ["Python313", "Python312", "Python311", "Python310", "Python39", "Python38"];
    const programsPythonScripts = localAppData
      ? pyWinFolders.map((folder) => path.join(localAppData, "Programs", "Python", folder, "Scripts"))
      : [];
    const userSiteScripts = appDataRoaming
      ? pyWinFolders.map((folder) => path.join(appDataRoaming, "Python", folder, "Scripts"))
      : [];
    extraPaths = [
      ...preferredVenvDirs,
      ...programsPythonScripts,
      ...userSiteScripts,
      path.join(home, "miniconda3", "Scripts"),
      path.join(home, "miniconda3", "condabin"),
      path.join(home, "anaconda3", "Scripts"),
      path.join(home, "mambaforge", "Scripts"),
      path.join(home, "micromamba", "bin"),
      localAppData ? path.join(localAppData, "miniconda3", "Scripts") : "",
      localAppData ? path.join(localAppData, "anaconda3", "Scripts") : "",
      path.join(home, "scoop", "shims"),
    ].filter(Boolean);
  } else {
    // macOS pip --user installs to ~/Library/Python/X.Y/bin; enumerate common versions
    const pyUserBins = ["3.13", "3.12", "3.11", "3.10", "3.9"].map(
      (v) => `${home}/Library/Python/${v}/bin`
    );
    extraPaths = [
      ...preferredVenvDirs,
      ...pyUserBins,
      ...nvmNodeBinDirs(home),
      "/opt/miniconda3/bin",
      "/opt/miniconda3/condabin",
      `${home}/miniconda3/bin`,
      `${home}/opt/miniconda3/bin`,
      `${home}/.volta/bin`,
      "/opt/homebrew/bin",
      "/usr/local/bin",
      `${home}/.local/bin`,
      `${home}/bin`,
    ];
    // Keep shim-based managers as fallback (after base PATH) to avoid shadowing healthy system binaries.
    trailingPaths = [
      `${home}/.fnm`,
      `${home}/.asdf/shims`,
      `${home}/.nodenv/shims`,
      `${home}/.pyenv/shims`,
      `${home}/.rye/shims`,
    ];
  }
  const prefix = extraPaths.filter(Boolean).join(sep);
  const suffix = trailingPaths.filter(Boolean).join(sep);
  if (prefix && suffix) return `${prefix}${sep}${basePath}${sep}${suffix}`;
  if (prefix) return `${prefix}${sep}${basePath}`;
  if (suffix) return `${basePath}${sep}${suffix}`;
  return basePath;
}

/**
 * Spawn `agx` without a login shell.
 * macOS: `zsh -l -c` runs `/etc/zprofile` → `path_helper` rebuilds PATH and drops
 * conda/venv paths inherited from the parent Electron process, so `agx` vanishes.
 * Windows: prefer a resolved `agx.exe` path; bare `agx` can fail to spawn from Electron
 * when only `agx.cmd` exists or PATHEXT resolution differs from the login shell.
 */
function spawnAgx(
  resolvedExecutable: string | null,
  args: string[],
  options: { cwd?: string; stdio: ("ignore" | "pipe")[]; env: NodeJS.ProcessEnv }
): ChildProcess {
  const cmd = resolvedExecutable ?? "agx";
  return spawn(cmd, args, { ...options, shell: false });
}

/** Packaged app: embedded PyInstaller binary under resources/backend (agx-server or agx-server.exe). */
function resolveBundledBackend(): string | null {
  if (!app.isPackaged) return null;
  if (process.platform === "darwin") {
    const binary = path.join(process.resourcesPath, "backend", "agx-server");
    return fs.existsSync(binary) ? binary : null;
  }
  if (process.platform === "win32") {
    const binary = path.join(process.resourcesPath, "backend", "agx-server.exe");
    return fs.existsSync(binary) ? binary : null;
  }
  return null;
}

function spawnBundledServer(
  binaryPath: string,
  args: string[],
  options: { cwd?: string; stdio: ("ignore" | "pipe")[]; env: NodeJS.ProcessEnv }
): ChildProcess {
  try {
    fs.chmodSync(binaryPath, 0o755);
  } catch {
    /* noop */
  }
  return spawn(binaryPath, args, { ...options, shell: false });
}

function findAgxBinaryOnPath(augmentedPath: string): string | null {
  const dirs = augmentedPath.split(pathListSeparator());
  const names = process.platform === "win32" ? ["agx.exe", "agx.cmd", "agx"] : ["agx"];
  const mode = process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK;
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, mode);
        return candidate;
      } catch { /* not here */ }
    }
  }
  return null;
}

async function checkAgxCli(): Promise<boolean> {
  const augmentedPath = buildAugmentedPath();
  const binaryPath = findAgxBinaryOnPath(augmentedPath);
  // After `pip install -e .` the first `agx --version` can exceed 40s (full
  // package import). The old 30s probe then killed the process and reported
  // "agx not found" even though the executable was on the augmented PATH.
  if (binaryPath) return true;

  return new Promise((resolve) => {
    const proc = spawnAgx(binaryPath, ["--version"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PATH: augmentedPath },
    });
    let resolved = false;
    const done = (ok: boolean) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      try { proc.kill(); } catch { /* noop */ }
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), 30_000);
    proc.on("close", (code) => done(code === 0));
    proc.on("error", () => done(false));
  });
}

async function startStudioServe(): Promise<void> {
  stopStudioServe();
  terminateOrphanAgxServe();
  apiPort = await pickFreePort();
  const desktopHome = os.homedir();

  // Persist actual port & token so in-process adapters (WeChat, Feishu) and
  // sibling processes discover the live agx serve instance, not a stale one.
  try {
    const portFile = configPath("serve.port");
    const tokenFile = configPath("serve.token");
    fs.mkdirSync(path.dirname(portFile), { recursive: true });
    fs.writeFileSync(portFile, String(apiPort));
    fs.writeFileSync(tokenFile, apiToken);
  } catch { /* best-effort */ }

  const augmentedPath = buildAugmentedPath();
  const bundledPath = resolveBundledBackend();
  const cfg = loadAgxConfig();
  const trinity = loadTrinityConfig(cfg);

  const devPort = process.env.AGX_DEV_PORT || "5713";
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...LOCAL_BACKEND_STARTUP_ENV,
    ...agxHomeEnvForChildProcess(),
    PATH: augmentedPath,
    AGX_DEV_PORT: devPort,
    AGX_DESKTOP_TOKEN: apiToken,
    AGX_WORKSPACE_ROOT: desktopHome,
    // Intentionally NOT setting AGX_DESKTOP_UNRESTRICTED_FS — path access is
    // gated by session workspace roots + mount modes (see agent_tools.py).
    AGX_SKILL_PROTOCOL: trinity.skill_protocol ? "true" : "false",
    AGX_SESSION_SUMMARY: trinity.session_summary ? "true" : "false",
    AGX_LEARNING_ENABLED: trinity.learning_enabled ? "true" : "false",
    AGX_SKILL_MANAGE: trinity.skill_manage_enabled ? "1" : "0",
    AGX_LEARNING_NUDGE_INTERVAL: String(trinity.learning_nudge_interval),
    AGX_LEARNING_MIN_TOOL_CALLS: String(trinity.learning_min_tool_calls),
    // Override leftover shell exports so Settings → 工具 → 调查取证 wins.
    AGENTICX_OPS_TOOLS: readOpsToolsEnabled(cfg) ? "1" : "0",
    // 连接器网关（REST 连接器登记）：Python 侧复用/按需拉起同一个 sidecar。
    AGX_CONNECTOR_RUNTIME_BIN: getConnectorRuntimeBinaryPath(),
    AGX_CONNECTOR_RUNTIME_DIR: connectorRuntimeDataDir(),
  };

  const agxResolved = findAgxBinaryOnPath(augmentedPath);

  if (bundledPath) {
    serveProcess = spawnBundledServer(
      bundledPath,
      ["--host", "127.0.0.1", "--port", String(apiPort)],
      { cwd: desktopHome, stdio: ["ignore", "pipe", "pipe"], env }
    );
  } else {
    serveProcess = spawnAgx(
      agxResolved,
      ["serve", "--host", "127.0.0.1", "--port", String(apiPort)],
      { cwd: desktopHome, stdio: ["ignore", "pipe", "pipe"], env }
    );
  }
  serveStdoutBuffer = "";
  serveStderrBuffer = "";
  if (serveProcess.stdout) {
    serveProcess.stdout.on("data", (chunk: Buffer) => {
      serveStdoutBuffer = (serveStdoutBuffer + chunk.toString("utf-8")).slice(-4000);
    });
  }
  if (serveProcess.stderr) {
    serveProcess.stderr.on("data", (chunk: Buffer) => {
      serveStderrBuffer = (serveStderrBuffer + chunk.toString("utf-8")).slice(-4000);
    });
  }
}

// 超时窗口按平台区分（见 local-backend-startup.ts）：Windows 首次启动需把数百 MB
// onefile 解压到临时目录并接受杀毒扫描，45s 曾导致误报 "agx serve startup timeout"。
// 就绪探测仍每 500ms 一次，正常启动不会等满超时。
async function waitServeReady(timeoutMs = getServeStartupTimeoutMs()): Promise<void> {
  if (!serveProcess || !serveProcess.stdout || !serveProcess.stderr) {
    throw new Error("agx serve process not started");
  }
  const currentProcess = serveProcess;
  const currentStdout = currentProcess.stdout!;
  const currentStderr = currentProcess.stderr!;
  const pingReady = async (): Promise<boolean> => {
    const controller = new AbortController();
    const probeTimeout = setTimeout(
      () => controller.abort(),
      SERVE_READY_PROBE_TIMEOUT_MS,
    );
    try {
      const resp = await fetch(`${getStudioUrl()}/api/session`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
        signal: controller.signal,
      });
      return resp.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(probeTimeout);
    }
  };
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let probeInFlight = false;
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      const stderrTail = serveStderrBuffer.trim().slice(-1200);
      const stdoutTail = serveStdoutBuffer.trim().slice(-1200);
      const detail = [message, stderrTail && `stderr:\n${stderrTail}`, stdoutTail && `stdout:\n${stdoutTail}`]
        .filter(Boolean)
        .join("\n\n");
      reject(new Error(detail));
    };
    const markReady = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve();
    };
    const timer = setTimeout(() => {
      void (async () => {
        if (await pingReady()) {
          markReady();
          return;
        }
        fail(`agx serve startup timeout after ${Math.ceil(timeoutMs / 1000)}s`);
      })();
    }, timeoutMs);
    const probeOnce = async () => {
      if (settled || probeInFlight) return;
      probeInFlight = true;
      try {
        if (await pingReady()) {
          markReady();
        }
      } finally {
        probeInFlight = false;
      }
    };
    const probeTimer = setInterval(() => void probeOnce(), 500);
    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf-8");
      if (text.includes("Uvicorn running") || text.includes("AgenticX Studio Server")) {
        markReady();
      }
    };
    const onErrData = (chunk: Buffer) => {
      const text = chunk.toString("utf-8");
      if (text.includes("Uvicorn running") || text.includes("AgenticX Studio Server")) {
        markReady();
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      fail(`agx serve exited before ready (code=${String(code)}, signal=${String(signal)})`);
    };
    const onError = (err: Error) => {
      fail(`agx serve failed to start: ${err.message}`);
    };
    const cleanup = () => {
      clearTimeout(timer);
      clearInterval(probeTimer);
      currentStdout.off("data", onData);
      currentStderr.off("data", onErrData);
      currentProcess.off("exit", onExit);
      currentProcess.off("error", onError);
    };
    currentStdout.on("data", onData);
    currentStderr.on("data", onErrData);
    currentProcess.on("exit", onExit);
    currentProcess.on("error", onError);
    void probeOnce();
  });
}

function stopStudioServe(): void {
  if (!serveProcess) {
    return;
  }
  try {
    serveProcess.kill("SIGTERM");
  } catch {
    // noop
  } finally {
    serveProcess = null;
    serveStdoutBuffer = "";
    serveStderrBuffer = "";
    resetStudioReady();
  }
}

/** Kill leftover agx serve from prior Near/dev sessions so Kuzu graph lock is not held twice. */
function terminateOrphanAgxServe(): void {
  if (process.platform === "win32") return;
  try {
    execFileSync("pkill", ["-TERM", "-f", "agx serve"], { stdio: "ignore" });
  } catch {
    // pkill exits 1 when no processes matched
  }
}

function startFeishuProcess(): void {
  const cfg = loadAgxConfig();
  const lc = cfg.feishu_longconn;
  if (!lc?.enabled || !lc.app_id || !lc.app_secret) return;
  if (feishuProcess && !feishuProcess.killed) return;
  const augmentedPath = buildAugmentedPath();
  const agxResolved = findAgxBinaryOnPath(augmentedPath);
  feishuProcess = spawnAgx(
    agxResolved,
    ["feishu", "--app-id", lc.app_id, "--app-secret", lc.app_secret],
    { cwd: os.homedir(), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PATH: augmentedPath } }
  );
  feishuProcess.on("exit", (code) => {
    if (!isQuitting) {
      console.info(`[feishu] process exited (code=${String(code)}), will not auto-restart`);
    }
    feishuProcess = null;
  });
}

function stopFeishuProcess(): void {
  if (!feishuProcess) return;
  try { feishuProcess.kill("SIGTERM"); } catch { /* noop */ }
  feishuProcess = null;
}

type NativeConnectorStatusResult = {
  ok: boolean;
  available: boolean;
  connected: boolean;
  label: string;
  error?: string;
  account?: string;
  /**
   * Agent-usable health (SSOT). For GitHub: native gh OK is not enough when
   * mcp.json PAT is present but returns 401 — that is "degraded".
   */
  health?: "connected" | "degraded" | "disconnected";
  /** Whether ~/.agenticx/mcp.json has a github server with a non-empty token slot. */
  mcpConfigured?: boolean;
  /** MCP PAT probe against api.github.com/user; omitted when not configured. */
  mcpAuthOk?: boolean;
};

const TMEET_PACKAGE_VERSION = "1.0.11";
const TMEET_PACKAGE_URL =
  "https://registry.npmjs.org/@tencentcloud/tmeet/-/tmeet-1.0.11.tgz";
const TMEET_PACKAGE_SHA512 =
  "N/TdgdxP+D09y9SschrrdCfMe+sGncIZlHUH9czTjAunC/b/Ck3CFO2BplYcm+lnlPPvguOjD0s8qp3GmJO41Q==";
const TMEET_PACKAGE_MAX_BYTES = 20 * 1024 * 1024;
function nativeConnectorStatusPath(): string {
  return configPath("connectors", "native-status.json");
}

function persistTmeetConnectorStatus(connected: boolean): void {
  const parentDir = path.dirname(nativeConnectorStatusPath());
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  if (
    fs.existsSync(nativeConnectorStatusPath()) &&
    fs.lstatSync(nativeConnectorStatusPath()).isSymbolicLink()
  ) {
    throw new Error("原生连接器状态文件不能是符号链接");
  }
  let current: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(nativeConnectorStatusPath(), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      current = parsed as Record<string, unknown>;
    }
  } catch {
    current = {};
  }
  const connectors =
    current.connectors &&
    typeof current.connectors === "object" &&
    !Array.isArray(current.connectors)
      ? current.connectors as Record<string, unknown>
      : {};
  const next = {
    ...current,
    version: 1,
    connectors: {
      ...connectors,
      "tencent-meeting": {
        connected,
        capability: "skill",
        skill_name: "tencent-meeting",
        updated_at: new Date().toISOString(),
      },
    },
  };
  const tempPath = `${nativeConnectorStatusPath()}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, nativeConnectorStatusPath());
}

function tryPersistTmeetConnectorStatus(connected: boolean): void {
  try {
    persistTmeetConnectorStatus(connected);
  } catch (error) {
    console.warn("[native-connectors] failed to persist Tencent Meeting status:", String(error));
  }
}

function tmeetBinaryFileName(): string {
  const key = `${process.platform}-${process.arch}`;
  const fileNames: Record<string, string> = {
    "darwin-arm64": "tmeet-macOS-AppleSilicon",
    "darwin-x64": "tmeet-macOS-Intel",
    "linux-arm64": "tmeet-Linux-ARM64",
    "linux-x64": "tmeet-Linux-x86_64",
    "win32-x64": "tmeet-Windows-x86_64.exe",
  };
  const fileName = fileNames[key];
  if (!fileName) throw new Error(`当前平台暂不支持腾讯会议连接器：${key}`);
  return fileName;
}

function tmeetBinarySha256(): string {
  const hashes: Record<string, string> = {
    "tmeet-Linux-ARM64": "f3e60afe19e348b8d8009340254de308cc1a2623f9ee521496507e535fe66572",
    "tmeet-Linux-x86_64": "b052d1501ca911fe4f3a2afefa8ed0be7d21f8d3715b664dd11a11e95834c378",
    "tmeet-Windows-x86_64.exe": "83e9442e568a8c3b014c4fa4e79c4a9e15903a9054f6872941b48404153ba729",
    "tmeet-macOS-AppleSilicon": "e59c83f46d2652a3680a7dce305f8fac0b3b372ed61dd7527389638aa3501c9c",
    "tmeet-macOS-Intel": "1686086ef84fbc585251a32b5f19b631ff3a38773e88f4b57a0edf294eea1367",
  };
  return hashes[tmeetBinaryFileName()];
}

function tmeetInstallDir(): string {
  return configPath("connectors", "tencent-meeting", TMEET_PACKAGE_VERSION);
}

async function resolveTmeetBinaryPath(): Promise<string | null> {
  const binaryPath = path.join(tmeetInstallDir(), "dist", tmeetBinaryFileName());
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(binaryPath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  if (
    tmeetBinaryValidationCache?.path === binaryPath &&
    tmeetBinaryValidationCache.size === stat.size &&
    tmeetBinaryValidationCache.mtimeMs === stat.mtimeMs
  ) {
    return tmeetBinaryValidationCache.valid ? binaryPath : null;
  }
  const digest = crypto
    .createHash("sha256")
    .update(await fs.promises.readFile(binaryPath))
    .digest("hex");
  const valid = digest === tmeetBinarySha256();
  tmeetBinaryValidationCache = {
    path: binaryPath,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    valid,
  };
  if (!valid) return null;
  if (process.platform !== "win32") fs.chmodSync(binaryPath, 0o755);
  return binaryPath;
}

async function installTmeetBinary(): Promise<string> {
  const installed = await resolveTmeetBinaryPath();
  if (installed) return installed;
  sendTmeetProgress("installing");
  const parentDir = path.dirname(tmeetInstallDir());
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  const partialDir = path.join(parentDir, `.partial-${crypto.randomUUID()}`);
  const archivePath = path.join(parentDir, `.download-${crypto.randomUUID()}.tgz`);
  try {
    const response = await proxyAwareFetch(TMEET_PACKAGE_URL, {
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`下载腾讯会议 CLI 失败：HTTP ${response.status}`);
    const declaredSize = Number(response.headers.get("content-length") || "0");
    if (declaredSize > TMEET_PACKAGE_MAX_BYTES) throw new Error("腾讯会议 CLI 下载包超过安全限制");
    const archive = Buffer.from(
      await readBodyWithLimit(response.body, TMEET_PACKAGE_MAX_BYTES),
    );
    if (archive.length === 0 || archive.length > TMEET_PACKAGE_MAX_BYTES) {
      throw new Error("腾讯会议 CLI 下载包大小异常");
    }
    const digest = crypto.createHash("sha512").update(archive).digest("base64");
    if (digest !== TMEET_PACKAGE_SHA512) throw new Error("腾讯会议 CLI 完整性校验失败");
    fs.mkdirSync(partialDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(archivePath, archive, { mode: 0o600 });
    const binaryMember = `package/dist/${tmeetBinaryFileName()}`;
    await extractTar({
      file: archivePath,
      cwd: partialDir,
      strip: 1,
      filter: (memberPath) => memberPath === binaryMember || memberPath === "package/LICENSE",
    });
    const extractedBinary = path.join(partialDir, "dist", tmeetBinaryFileName());
    const stat = fs.lstatSync(extractedBinary);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("腾讯会议 CLI 运行文件无效");
    if (process.platform !== "win32") fs.chmodSync(extractedBinary, 0o755);
    if (fs.existsSync(tmeetInstallDir())) fs.rmSync(tmeetInstallDir(), { recursive: true, force: true });
    fs.renameSync(partialDir, tmeetInstallDir());
    const result = await resolveTmeetBinaryPath();
    if (!result) throw new Error("腾讯会议 CLI 安装未完成");
    return result;
  } finally {
    fs.rmSync(archivePath, { force: true });
    fs.rmSync(partialDir, { recursive: true, force: true });
  }
}

async function ensureTmeetBinaryInstalled(): Promise<string> {
  const installed = await resolveTmeetBinaryPath();
  if (installed) return installed;
  if (tmeetInstallPromise) return await tmeetInstallPromise;
  tmeetInstallPromise = installTmeetBinary().finally(() => {
    tmeetInstallPromise = null;
  });
  return await tmeetInstallPromise;
}

async function runTmeetCommand(args: string[], timeoutMs = 15000): Promise<string> {
  const binaryPath = await resolveTmeetBinaryPath();
  if (!binaryPath) throw new Error("腾讯会议 CLI 尚未安装");
  return await new Promise((resolve, reject) => {
    execFile(
      binaryPath,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        env: {
          ...process.env,
          TMEET_AGENT: "Near",
          TMEET_MODEL: "user-selected",
        },
      },
      (error, stdout, stderr) => {
        const output = `${stdout ?? ""}\n${stderr ?? ""}`.trim();
        if (error) {
          reject(new Error("腾讯会议 CLI 命令执行失败"));
          return;
        }
        resolve(output);
      },
    );
  });
}

function tmeetSkillDir(): string {
  return configPath("skills", "near-connectors", "tencent-meeting");
}

function ensureTmeetSkill(binaryPath: string): void {
  const skillDir = tmeetSkillDir();
  const skillPath = path.join(skillDir, "SKILL.md");
  const markerPath = path.join(skillDir, ".near-managed");
  const directoryExists = fs.existsSync(skillDir);
  const markerExists = fs.existsSync(markerPath);
  assertManagedSkillDirectory(directoryExists, markerExists);
  const content = buildTmeetManagedSkill(binaryPath);
  if (!directoryExists) {
    const parentDir = path.dirname(skillDir);
    const partialDir = path.join(parentDir, `.tencent-meeting.partial-${crypto.randomUUID()}`);
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    try {
      fs.mkdirSync(partialDir, { mode: 0o700 });
      fs.writeFileSync(path.join(partialDir, "SKILL.md"), content, {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.writeFileSync(path.join(partialDir, ".near-managed"), "managed by Near\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(partialDir, skillDir);
    } catch (error) {
      fs.rmSync(partialDir, { recursive: true, force: true });
      throw error;
    }
    return;
  }
  const tempPath = `${skillPath}.tmp`;
  fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tempPath, skillPath);
}

function removeTmeetSkill(): void {
  const skillDir = tmeetSkillDir();
  const markerPath = path.join(skillDir, ".near-managed");
  if (!fs.existsSync(markerPath)) return;
  fs.rmSync(skillDir, { recursive: true, force: true });
}

async function getTmeetStatus(): Promise<NativeConnectorStatusResult> {
  try {
    let binaryPath = await resolveTmeetBinaryPath();
    const managedSkillMarker = path.join(tmeetSkillDir(), ".near-managed");
    if (!binaryPath && fs.existsSync(managedSkillMarker)) {
      binaryPath = await ensureTmeetBinaryInstalled();
    }
    if (!binaryPath) {
      tryPersistTmeetConnectorStatus(false);
      return {
        ok: true,
        available: true,
        connected: false,
        label: "可用",
      };
    }
    const status = parseTmeetAuthStatus(await runTmeetCommand(["auth", "status"]));
    if (status.connected && binaryPath) {
      try {
        ensureTmeetSkill(binaryPath);
      } catch (error) {
        tryPersistTmeetConnectorStatus(false);
        return {
          ok: false,
          available: true,
          connected: false,
          label: "连接异常",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    } else if (!status.connected) {
      removeTmeetSkill();
    }
    tryPersistTmeetConnectorStatus(status.connected && !status.error);
    return {
      ok: !status.error,
      available: !status.error,
      connected: status.connected,
      label: status.label,
      error: status.error,
    };
  } catch (error) {
    tryPersistTmeetConnectorStatus(false);
    return {
      ok: false,
      available: false,
      connected: false,
      label: "暂不可用",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function sendTmeetProgress(
  phase: "installing" | "opening_browser" | "waiting" | "success" | "disconnected" | "error",
): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("native-connector-tmeet-progress", { phase });
}

function startTmeetLogin(): Promise<NativeConnectorStatusResult> {
  if (tmeetAuthBusy) {
    return Promise.resolve({
      ok: false,
      available: true,
      connected: false,
      label: "连接中",
      error: "腾讯会议正在等待扫码授权",
    });
  }
  tmeetAuthBusy = true;
  return new Promise((resolve) => {
    let opened = false;
    let output = "";
    let settled = false;
    let proc: ChildProcess | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const finish = async (result?: NativeConnectorStatusResult, terminate = false) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      const currentProc = proc;
      if (terminate && currentProc && currentProc.exitCode === null) {
        await new Promise<void>((done) => {
          const fallback = setTimeout(done, 2000);
          currentProc.once("close", () => {
            clearTimeout(fallback);
            done();
          });
          try { currentProc.kill("SIGTERM"); } catch { done(); }
        });
      }
      if (proc && tmeetAuthProcess === proc) tmeetAuthProcess = null;
      tmeetAuthBusy = false;
      const status = result ?? (await getTmeetStatus());
      sendTmeetProgress(status.connected ? "success" : "error");
      resolve(status);
    };
    const consume = (chunk: Buffer) => {
      output = `${output}${chunk.toString("utf8")}`.slice(-32768);
      const authorizationUrl = extractAuthorizationUrl(output);
      if (!opened && authorizationUrl) {
        opened = true;
        sendTmeetProgress("opening_browser");
        void shell
          .openExternal(authorizationUrl)
          .then(() => sendTmeetProgress("waiting"))
          .catch(() =>
            finish({
              ok: false,
              available: true,
              connected: false,
              label: "连接失败",
              error: "无法打开腾讯会议授权页面",
            }, true),
          );
      }
    };
    void ensureTmeetBinaryInstalled().then((binaryPath) => {
      proc = spawn(binaryPath, ["auth", "login", "--no-browser"], {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          TMEET_AGENT: "Near",
          TMEET_MODEL: "user-selected",
        },
      });
      tmeetAuthProcess = proc;
      timeout = setTimeout(() => {
        void finish({
          ok: false,
          available: true,
          connected: false,
          label: "连接超时",
          error: "扫码授权已超时，请重试",
        }, true);
      }, 5 * 60 * 1000);
      proc.stdout?.on("data", consume);
      proc.stderr?.on("data", consume);
      proc.on("error", () => {
        void finish({
          ok: false,
          available: true,
          connected: false,
          label: "连接失败",
          error: "无法启动腾讯会议授权",
        }, true);
      });
      proc.on("exit", (code) => {
        if (code === 0) {
          void finish();
          return;
        }
        void finish({
          ok: false,
          available: true,
          connected: false,
          label: "连接失败",
          error: opened ? "腾讯会议授权未完成或已取消" : "未能获取腾讯会议授权地址",
        });
      });
    }).catch((error) => {
      void finish({
        ok: false,
        available: true,
        connected: false,
        label: "安装失败",
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });
}

const GH_CLI_VERSION = "2.63.2";
const GH_RELEASE_BASE = `https://github.com/cli/cli/releases/download/v${GH_CLI_VERSION}`;
const GH_ARCHIVE_MAX_BYTES = 40 * 1024 * 1024;

function persistGithubConnectorStatus(connected: boolean): void {
  const parentDir = path.dirname(nativeConnectorStatusPath());
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  if (
    fs.existsSync(nativeConnectorStatusPath()) &&
    fs.lstatSync(nativeConnectorStatusPath()).isSymbolicLink()
  ) {
    throw new Error("原生连接器状态文件不能是符号链接");
  }
  let current: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(nativeConnectorStatusPath(), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      current = parsed as Record<string, unknown>;
    }
  } catch {
    current = {};
  }
  const connectors =
    current.connectors &&
    typeof current.connectors === "object" &&
    !Array.isArray(current.connectors)
      ? (current.connectors as Record<string, unknown>)
      : {};
  const next = {
    ...current,
    version: 1,
    connectors: {
      ...connectors,
      github: {
        connected,
        capability: "skill",
        skill_name: "github",
        updated_at: new Date().toISOString(),
      },
    },
  };
  const tempPath = `${nativeConnectorStatusPath()}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, nativeConnectorStatusPath());
}

function tryPersistGithubConnectorStatus(connected: boolean): void {
  try {
    persistGithubConnectorStatus(connected);
  } catch (error) {
    console.warn("[native-connectors] failed to persist GitHub status:", String(error));
  }
}

function resolveSystemGhPath(): string | null {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    candidates.push(path.join("C:\\Program Files\\GitHub CLI", "gh.exe"));
  } else {
    candidates.push("/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh");
  }
  try {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const found = execFileSync(whichCmd, ["gh"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
      env: process.env,
    })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (found) candidates.unshift(found);
  } catch {
    // PATH lookup is best-effort
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

function ghArchiveInfo(): { archiveName: string; binaryMember: string; binaryName: string } {
  const key = `${process.platform}-${process.arch}`;
  const ver = GH_CLI_VERSION;
  const table: Record<string, { archiveName: string; binaryMember: string; binaryName: string }> = {
    "darwin-arm64": {
      archiveName: `gh_${ver}_macOS_arm64.zip`,
      binaryMember: `gh_${ver}_macOS_arm64/bin/gh`,
      binaryName: "gh",
    },
    "darwin-x64": {
      archiveName: `gh_${ver}_macOS_amd64.zip`,
      binaryMember: `gh_${ver}_macOS_amd64/bin/gh`,
      binaryName: "gh",
    },
    "linux-x64": {
      archiveName: `gh_${ver}_linux_amd64.tar.gz`,
      binaryMember: `gh_${ver}_linux_amd64/bin/gh`,
      binaryName: "gh",
    },
    "linux-arm64": {
      archiveName: `gh_${ver}_linux_arm64.tar.gz`,
      binaryMember: `gh_${ver}_linux_arm64/bin/gh`,
      binaryName: "gh",
    },
    "win32-x64": {
      archiveName: `gh_${ver}_windows_amd64.zip`,
      binaryMember: "bin/gh.exe",
      binaryName: "gh.exe",
    },
  };
  const info = table[key];
  if (!info) throw new Error(`当前平台暂不支持 GitHub 连接器：${key}`);
  return info;
}

function ghArchiveSha256(): string {
  const hashes: Record<string, string> = {
    [`gh_${GH_CLI_VERSION}_macOS_arm64.zip`]:
      "0a53c536c8cc7d1c72c75ff836b018bb7f4351dd1c1c87711da4adf6b36824ee",
    [`gh_${GH_CLI_VERSION}_macOS_amd64.zip`]:
      "a5f80b98819d753449224288fd089405b19cabd128c1cbc92922fd6b44e5ee5b",
    [`gh_${GH_CLI_VERSION}_linux_amd64.tar.gz`]:
      "912fdb1ca29cb005fb746fc5d2b787a289078923a29d0f9ec19a0b00272ded00",
    [`gh_${GH_CLI_VERSION}_linux_arm64.tar.gz`]:
      "0f31e2a8549c64b5c1679f0b99ce5e0dac7c91da9e86f6246adb8805b0f0b4bb",
    [`gh_${GH_CLI_VERSION}_windows_amd64.zip`]:
      "da7eaeb29cd9251cc477402681efc72ac2283ced94e63a69c1e3bc9aca99eb9b",
  };
  const { archiveName } = ghArchiveInfo();
  const digest = hashes[archiveName];
  if (!digest) throw new Error(`缺少 GitHub CLI 校验值：${archiveName}`);
  return digest;
}

function ghInstallDir(): string {
  return configPath("connectors", "github", GH_CLI_VERSION);
}

async function resolveInstalledGhBinaryPath(): Promise<string | null> {
  const { binaryName } = ghArchiveInfo();
  const binaryPath = path.join(ghInstallDir(), "bin", binaryName);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(binaryPath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  if (
    githubBinaryValidationCache?.path === binaryPath &&
    githubBinaryValidationCache.size === stat.size &&
    githubBinaryValidationCache.mtimeMs === stat.mtimeMs
  ) {
    return githubBinaryValidationCache.valid ? binaryPath : null;
  }
  const digest = crypto
    .createHash("sha256")
    .update(await fs.promises.readFile(binaryPath))
    .digest("hex");
  // Installed binary itself is not in checksums.txt (archive hashes are).
  // Trust presence after archive-level verification at install time; mark valid if file exists and is executable-sized.
  const valid = stat.size > 1024 * 100;
  githubBinaryValidationCache = {
    path: binaryPath,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    valid,
  };
  void digest;
  if (!valid) return null;
  if (process.platform !== "win32") fs.chmodSync(binaryPath, 0o755);
  return binaryPath;
}

async function resolveGhBinaryPath(): Promise<string | null> {
  const systemPath = resolveSystemGhPath();
  if (systemPath) return systemPath;
  return await resolveInstalledGhBinaryPath();
}

async function extractGithubArchive(
  archivePath: string,
  partialDir: string,
  archiveName: string,
  binaryMember: string,
): Promise<string> {
  if (archiveName.endsWith(".tar.gz")) {
    await extractTar({
      file: archivePath,
      cwd: partialDir,
      filter: (memberPath) => memberPath === binaryMember || memberPath.endsWith("/LICENSE"),
    });
  } else if (archiveName.endsWith(".zip")) {
    if (process.platform === "win32") {
      await new Promise<void>((resolve, reject) => {
        execFile(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${partialDir.replace(/'/g, "''")}' -Force`,
          ],
          { timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
          (error) => {
            if (error) reject(new Error("解压 GitHub CLI 失败"));
            else resolve();
          },
        );
      });
    } else {
      await new Promise<void>((resolve, reject) => {
        execFile(
          "unzip",
          ["-o", archivePath, "-d", partialDir],
          { timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
          (error) => {
            if (error) reject(new Error("解压 GitHub CLI 失败"));
            else resolve();
          },
        );
      });
    }
  } else {
    throw new Error(`不支持的 GitHub CLI 归档格式：${archiveName}`);
  }
  const extractedBinary = path.join(partialDir, binaryMember);
  if (!fs.existsSync(extractedBinary)) {
    throw new Error("GitHub CLI 运行文件提取失败");
  }
  return extractedBinary;
}

async function installGhBinary(): Promise<string> {
  const installed = await resolveInstalledGhBinaryPath();
  if (installed) return installed;
  sendGithubProgress("installing");
  const { archiveName, binaryMember, binaryName } = ghArchiveInfo();
  const parentDir = path.dirname(ghInstallDir());
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  const partialDir = path.join(parentDir, `.partial-${crypto.randomUUID()}`);
  const archivePath = path.join(parentDir, `.download-${crypto.randomUUID()}-${archiveName}`);
  try {
    const response = await proxyAwareFetch(`${GH_RELEASE_BASE}/${archiveName}`, {
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) throw new Error(`下载 GitHub CLI 失败：HTTP ${response.status}`);
    const declaredSize = Number(response.headers.get("content-length") || "0");
    if (declaredSize > GH_ARCHIVE_MAX_BYTES) throw new Error("GitHub CLI 下载包超过安全限制");
    const archive = Buffer.from(await readBodyWithLimit(response.body, GH_ARCHIVE_MAX_BYTES));
    if (archive.length === 0 || archive.length > GH_ARCHIVE_MAX_BYTES) {
      throw new Error("GitHub CLI 下载包大小异常");
    }
    const digest = crypto.createHash("sha256").update(archive).digest("hex");
    if (digest !== ghArchiveSha256()) throw new Error("GitHub CLI 完整性校验失败");
    fs.mkdirSync(partialDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(archivePath, archive, { mode: 0o600 });
    const extractedBinary = await extractGithubArchive(
      archivePath,
      partialDir,
      archiveName,
      binaryMember,
    );
    const stat = fs.lstatSync(extractedBinary);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("GitHub CLI 运行文件无效");
    if (process.platform !== "win32") fs.chmodSync(extractedBinary, 0o755);
    const stagedBinDir = path.join(partialDir, "bin");
    fs.mkdirSync(stagedBinDir, { recursive: true, mode: 0o700 });
    const stagedBinary = path.join(stagedBinDir, binaryName);
    if (path.resolve(extractedBinary) !== path.resolve(stagedBinary)) {
      fs.renameSync(extractedBinary, stagedBinary);
    }
    if (fs.existsSync(ghInstallDir())) fs.rmSync(ghInstallDir(), { recursive: true, force: true });
    fs.renameSync(partialDir, ghInstallDir());
    const result = await resolveInstalledGhBinaryPath();
    if (!result) throw new Error("GitHub CLI 安装未完成");
    return result;
  } finally {
    fs.rmSync(archivePath, { force: true });
    fs.rmSync(partialDir, { recursive: true, force: true });
  }
}

async function ensureGhBinaryInstalled(): Promise<string> {
  const existing = await resolveGhBinaryPath();
  if (existing) return existing;
  if (githubInstallPromise) return await githubInstallPromise;
  githubInstallPromise = installGhBinary().finally(() => {
    githubInstallPromise = null;
  });
  return await githubInstallPromise;
}

async function runGhCommand(args: string[], timeoutMs = 15000): Promise<string> {
  const binaryPath = await resolveGhBinaryPath();
  if (!binaryPath) throw new Error("GitHub CLI 尚未安装");
  return await new Promise((resolve, reject) => {
    execFile(
      binaryPath,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        env: {
          ...process.env,
          NO_COLOR: "1",
        },
      },
      (error, stdout, stderr) => {
        const output = `${stdout ?? ""}\n${stderr ?? ""}`.trim();
        // gh auth status returns non-zero when not logged in; still return output for parsing.
        if (error && !output) {
          reject(new Error("GitHub CLI 命令执行失败"));
          return;
        }
        resolve(output);
      },
    );
  });
}

function githubSkillDir(): string {
  return configPath("skills", "near-connectors", "github");
}

function ensureGithubSkill(binaryPath: string): void {
  const skillDir = githubSkillDir();
  const skillPath = path.join(skillDir, "SKILL.md");
  const markerPath = path.join(skillDir, ".near-managed");
  const directoryExists = fs.existsSync(skillDir);
  const markerExists = fs.existsSync(markerPath);
  assertManagedSkillDirectory(directoryExists, markerExists);
  const quotedBinary = binaryPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const content = `---
name: github
description: 使用 GitHub 官方 CLI (gh) 查询与管理仓库、Issue、Pull Request 与 Actions。
---

# GitHub

仅在用户要求操作 GitHub 时使用。通过 bash_exec 调用官方 CLI（已在本机登录）：

\`\`\`bash
"${quotedBinary}" <command> [flags]        # 例：gh issue list、gh pr view、gh repo view
"${quotedBinary}" api <endpoint>           # 需要原始 API 时
\`\`\`

读取类命令（list/view/status/search）可直接执行；创建/编辑/合并/删除等写操作（pr create/merge、issue close、release create、repo delete 等）必须先向用户展示参数并确认。不得输出或读取 gh 本地凭证。若提示未登录，引导用户前往「设置 → 连接器 → GitHub」重新连接。
`;
  if (!directoryExists) {
    const parentDir = path.dirname(skillDir);
    const partialDir = path.join(parentDir, `.github.partial-${crypto.randomUUID()}`);
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    try {
      fs.mkdirSync(partialDir, { mode: 0o700 });
      fs.writeFileSync(path.join(partialDir, "SKILL.md"), content, {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.writeFileSync(path.join(partialDir, ".near-managed"), "managed by Near\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(partialDir, skillDir);
    } catch (error) {
      fs.rmSync(partialDir, { recursive: true, force: true });
      throw error;
    }
    return;
  }
  const tempPath = `${skillPath}.tmp`;
  fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tempPath, skillPath);
}

function removeGithubSkill(): void {
  const skillDir = githubSkillDir();
  const markerPath = path.join(skillDir, ".near-managed");
  if (!fs.existsSync(markerPath)) return;
  fs.rmSync(skillDir, { recursive: true, force: true });
}


/** mcp.json on disk (agent GitHub tools); never log token values. */
function readAgenticxMcpGithubTokenMeta(): { configured: boolean; token: string } {
  try {
    const mcpPath = configPath("mcp.json");
    if (!fs.existsSync(mcpPath)) return { configured: false, token: "" };
    const raw = JSON.parse(fs.readFileSync(mcpPath, "utf8")) as {
      mcpServers?: Record<string, { env?: Record<string, string> }>;
    };
    const servers = raw.mcpServers ?? {};
    const gh = servers.github;
    if (!gh || typeof gh !== "object") return { configured: false, token: "" };
    const token = String(gh.env?.GITHUB_PERSONAL_ACCESS_TOKEN ?? "").trim();
    return { configured: token.length > 0, token };
  } catch {
    return { configured: false, token: "" };
  }
}

/**
 * Probe MCP GitHub PAT with GET /user. Returns null when no token configured.
 * Does not log the token.
 */
async function probeGithubMcpPatAuth(token: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const resp = await fetch("https://api.github.com/user", {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "User-Agent": "Near-Desktop-Connector-Health",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: controller.signal,
    });
    if (resp.status === 401 || resp.status === 403) return false;
    return resp.ok;
  } catch {
    // Network blip: do not mark degraded as auth_invalid; treat as unknown→not ok for safety when configured
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function resolveGithubHealthLabel(input: {
  nativeConnected: boolean;
  mcpConfigured: boolean;
  mcpAuthOk: boolean | null;
  nativeLabel: string;
}): { health: "connected" | "degraded" | "disconnected"; connected: boolean; label: string; error?: string } {
  // `connected` = native CLI session (handshake / Disconnect 按钮).
  // `health` = agent MCP usable (marketplace 绿标仅 connected).
  if (input.mcpConfigured && input.mcpAuthOk === false) {
    return {
      health: "degraded",
      connected: input.nativeConnected,
      label: input.nativeConnected ? "需重新授权" : "需重新授权",
      error:
        "GitHub MCP 凭据无效或已过期（API 401/403）。CLI 登录正常也不能让对话工具读仓；完成浏览器授权后会尝试同步 token，若仍失败请更新 mcp.json 中的 Personal Access Token。",
    };
  }
  if (input.nativeConnected || input.mcpAuthOk === true) {
    return {
      health: "connected",
      connected: true,
      label: input.nativeConnected ? input.nativeLabel : "已连接",
    };
  }
  return {
    health: "disconnected",
    connected: false,
    label: input.nativeLabel || "可用",
  };
}

/**
 * After native `gh` login succeeds, copy `gh auth token` into mcp.json github PAT
 * so chat MCP stops 401. Never logs the token value.
 */
async function syncGithubMcpPatFromGhCli(): Promise<{ synced: boolean; reason?: string }> {
  try {
    const raw = await runGhCommand(["auth", "token", "--hostname", "github.com"]);
    const token = raw
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("error") && !/\s/.test(l));
    if (!token || token.length < 20) {
      return { synced: false, reason: "no_token" };
    }
    const mcpPath = configPath("mcp.json");
    if (!fs.existsSync(mcpPath)) {
      return { synced: false, reason: "no_mcp_json" };
    }
    let parsed: {
      mcpServers?: Record<string, { env?: Record<string, string>; [k: string]: unknown }>;
      [k: string]: unknown;
    };
    try {
      parsed = JSON.parse(fs.readFileSync(mcpPath, "utf8")) as typeof parsed;
    } catch {
      return { synced: false, reason: "mcp_parse_error" };
    }
    const { document, updated, hadGithubServer } = applyGithubMcpPatToDocument(parsed, token);
    if (!hadGithubServer) return { synced: false, reason: "no_github_server" };
    if (!updated) return { synced: false, reason: "unchanged" };
    fs.writeFileSync(mcpPath, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
    return { synced: true };
  } catch {
    return { synced: false, reason: "sync_failed" };
  }
}

async function getGithubStatus(): Promise<NativeConnectorStatusResult> {
  try {
    let binaryPath = await resolveGhBinaryPath();
    const managedSkillMarker = path.join(githubSkillDir(), ".near-managed");
    if (!binaryPath && fs.existsSync(managedSkillMarker)) {
      binaryPath = await ensureGhBinaryInstalled();
    }
    let nativeConnected = false;
    let nativeLabel = "可用";
    let nativeError: string | undefined;
    let account: string | undefined;
    let nativeOk = true;

    if (!binaryPath) {
      tryPersistGithubConnectorStatus(false);
    } else {
      const status = parseGithubAuthStatus(
        await runGhCommand(["auth", "status", "--hostname", "github.com"]),
      );
      nativeConnected = Boolean(status.connected);
      nativeLabel = status.label;
      nativeError = status.error;
      account = status.account;
      nativeOk = !status.error;
      if (status.connected && binaryPath) {
        try {
          ensureGithubSkill(binaryPath);
        } catch (error) {
          tryPersistGithubConnectorStatus(false);
          nativeConnected = false;
          nativeOk = false;
          nativeLabel = "连接异常";
          nativeError = error instanceof Error ? error.message : String(error);
        }
      } else if (!status.connected) {
        removeGithubSkill();
      }
      tryPersistGithubConnectorStatus(nativeConnected && !nativeError);
    }

    const mcpMeta = readAgenticxMcpGithubTokenMeta();
    let mcpAuthOk: boolean | null = null;
    if (mcpMeta.configured) {
      mcpAuthOk = await probeGithubMcpPatAuth(mcpMeta.token);
    }
    const merged = resolveGithubHealthLabel({
      nativeConnected,
      mcpConfigured: mcpMeta.configured,
      mcpAuthOk,
      nativeLabel,
    });

    return {
      ok: true,
      available: true,
      connected: merged.connected,
      label: merged.label,
      error: merged.error ?? nativeError,
      account,
      health: merged.health,
      mcpConfigured: mcpMeta.configured,
      mcpAuthOk: mcpAuthOk ?? undefined,
    };
  } catch (error) {
    tryPersistGithubConnectorStatus(false);
    return {
      ok: false,
      available: false,
      connected: false,
      label: "暂不可用",
      error: error instanceof Error ? error.message : String(error),
      health: "disconnected",
    };
  }
}


function sendGithubProgress(
  phase: "installing" | "code_ready" | "opening_browser" | "waiting" | "success" | "disconnected" | "error",
  extra?: { oneTimeCode?: string },
): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("native-connector-github-progress", {
    phase,
    ...(extra?.oneTimeCode ? { oneTimeCode: extra.oneTimeCode } : {}),
  });
}

function startGithubLogin(): Promise<NativeConnectorStatusResult> {
  if (githubAuthBusy) {
    return Promise.resolve({
      ok: false,
      available: true,
      connected: false,
      label: "连接中",
      error: "GitHub 正在等待浏览器授权",
    });
  }
  githubAuthBusy = true;
  return new Promise((resolve) => {
    let opened = false;
    let codeSent = false;
    let output = "";
    let settled = false;
    let proc: ChildProcess | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const answered = new Set<string>();
    let beforeFingerprint = "";
    let wasConnectedBefore = false;
    /** True when this attempt observed login evidence (not merely a prior session). */
    let authCompleted = false;

    const stopPoll = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const finish = async (result?: NativeConnectorStatusResult, terminate = false) => {
      if (settled) return;
      settled = true;
      stopPoll();
      cancelActiveGithubLogin = null;
      if (timeout) clearTimeout(timeout);
      const currentProc = proc;
      if (terminate && currentProc && currentProc.exitCode === null) {
        await new Promise<void>((done) => {
          const fallback = setTimeout(done, 2000);
          currentProc.once("close", () => {
            clearTimeout(fallback);
            done();
          });
          try {
            currentProc.kill("SIGTERM");
          } catch {
            done();
          }
        });
      }
      if (proc && githubAuthProcess === proc) githubAuthProcess = null;
      githubAuthBusy = false;

      if (result?.error === "已取消") {
        sendGithubProgress("disconnected");
        resolve(result);
        return;
      }

      // Re-check evidence (token may have refreshed after browser success).
      let fingerprintNow = "";
      let nativeNow = false;
      try {
        const nativeOut = await runGhCommand(["auth", "status", "--hostname", "github.com"]);
        nativeNow = parseGithubAuthStatus(nativeOut).connected;
        if (nativeNow) {
          try {
            const tok = await runGhCommand(["auth", "token", "--hostname", "github.com"]);
            const token = tok
              .split("\n")
              .map((l) => l.trim())
              .find((l) => l && !/\s/.test(l));
            fingerprintNow = githubTokenFingerprint(token ?? "");
          } catch {
            fingerprintNow = "";
          }
        }
      } catch {
        nativeNow = false;
      }
      const tokenChanged = Boolean(beforeFingerprint && fingerprintNow && fingerprintNow !== beforeFingerprint);
      const newlyConnected = nativeNow && !wasConnectedBefore;
      const evidence =
        authCompleted ||
        detectGithubCliLoginSuccess(output) ||
        tokenChanged ||
        newlyConnected ||
        result === undefined;

      if (!evidence) {
        sendGithubProgress("error");
        resolve(
          result ?? {
            ok: false,
            available: true,
            connected: false,
            label: "连接失败",
            error: "GitHub 授权未完成",
          },
        );
        return;
      }

      if (nativeNow) {
        await syncGithubMcpPatFromGhCli();
      }
      const status = await getGithubStatus();
      if (status.connected || status.health === "connected" || status.health === "degraded") {
        sendGithubProgress("success");
        resolve(status);
        return;
      }
      sendGithubProgress("error");
      resolve(
        result ?? {
          ok: false,
          available: true,
          connected: false,
          label: "连接失败",
          error: "GitHub 授权未完成",
        },
      );
    }

    cancelActiveGithubLogin = (reason) => {
      void finish(
        {
          ok: false,
          available: true,
          connected: false,
          label: "可用",
          error: reason || "已取消",
        },
        true,
      );
    };

    const tryFinishFromNativeAuth = async (force = false) => {
      if (settled) return;
      if (!force && !codeSent && !opened) return;
      try {
        const statusOut = await runGhCommand(["auth", "status", "--hostname", "github.com"]);
        const parsed = parseGithubAuthStatus(statusOut);
        let fp = "";
        try {
          const tok = await runGhCommand(["auth", "token", "--hostname", "github.com"]);
          const token = tok
            .split("\n")
            .map((l) => l.trim())
            .find((l) => l && !/\s/.test(l));
          fp = githubTokenFingerprint(token ?? "");
        } catch {
          fp = "";
        }
        const tokenChanged = Boolean(beforeFingerprint && fp && fp !== beforeFingerprint);
        const newlyConnected = parsed.connected && !wasConnectedBefore;
        const outputSuccess = detectGithubCliLoginSuccess(output);
        if (outputSuccess || tokenChanged || newlyConnected) {
          authCompleted = true;
          void finish(undefined, true);
          return;
        }
        // Process exiting: accept existing session only if this flow showed a device code / URL.
        if (force && parsed.connected && (codeSent || opened)) {
          authCompleted = true;
          void finish(undefined, true);
        }
      } catch {
        // ignore poll errors
      }
    };

    const consume = (chunk: Buffer) => {
      output = `${output}${chunk.toString("utf8")}`.slice(-32768);
      const stdinChunk = nextGithubAuthStdin(output, answered);
      if (stdinChunk && proc?.stdin && !proc.stdin.destroyed) {
        try {
          proc.stdin.write(stdinChunk);
        } catch {
          // ignore
        }
      }
      const oneTimeCode = extractGithubDeviceCode(output);
      if (!codeSent && oneTimeCode) {
        codeSent = true;
        sendGithubProgress("code_ready", { oneTimeCode });
      }
      const deviceUrl = extractGithubDeviceUrl(output);
      if (!opened && deviceUrl) {
        opened = true;
        sendGithubProgress("opening_browser");
        void shell
          .openExternal(deviceUrl)
          .then(() => sendGithubProgress("waiting"))
          .catch(() =>
            finish(
              {
                ok: false,
                available: true,
                connected: false,
                label: "连接失败",
                error: "无法打开 GitHub 授权页面",
              },
              true,
            ),
          );
      }
      if (detectGithubCliLoginSuccess(output)) {
        void tryFinishFromNativeAuth(true);
      }
    };

    void (async () => {
      try {
        const beforeOut = await runGhCommand(["auth", "status", "--hostname", "github.com"]);
        wasConnectedBefore = parseGithubAuthStatus(beforeOut).connected;
        try {
          const tok = await runGhCommand(["auth", "token", "--hostname", "github.com"]);
          const token = tok
            .split("\n")
            .map((l) => l.trim())
            .find((l) => l && !/\s/.test(l));
          beforeFingerprint = githubTokenFingerprint(token ?? "");
        } catch {
          beforeFingerprint = "";
        }
      } catch {
        wasConnectedBefore = false;
        beforeFingerprint = "";
      }

      void ensureGhBinaryInstalled()
        .then((binaryPath) => {
          proc = spawn(
            binaryPath,
            ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"],
            {
              stdio: ["pipe", "pipe", "pipe"],
              env: {
                ...process.env,
                NO_COLOR: "1",
                // Prefer Near-controlled browser open when gh respects BROWSER.
                BROWSER: process.platform === "win32" ? "echo" : "/bin/true",
                GH_PROMPT: "disabled",
              },
            },
          );
          githubAuthProcess = proc;
          timeout = setTimeout(() => {
            void finish(
              {
                ok: false,
                available: true,
                connected: false,
                label: "连接超时",
                error: "浏览器授权已超时，请重试",
              },
              true,
            );
          }, 5 * 60 * 1000);
          // Browser can show success while `gh` stays blocked on a prompt — poll native auth.
          pollTimer = setInterval(() => {
            void tryFinishFromNativeAuth(false);
          }, 2000);
          proc.stdout?.on("data", consume);
          proc.stderr?.on("data", consume);
          proc.on("error", () => {
            void finish(
              {
                ok: false,
                available: true,
                connected: false,
                label: "连接失败",
                error: "无法启动 GitHub 授权",
              },
              true,
            );
          });
          proc.on("exit", (code) => {
            if (code === 0) {
              void finish();
              return;
            }
            // Process died but browser may have completed — prefer native status.
            void tryFinishFromNativeAuth(true).then(() => {
              if (settled) return;
              void finish({
                ok: false,
                available: true,
                connected: false,
                label: "连接失败",
                error: opened || codeSent ? "GitHub 授权未完成或已取消" : "未能获取 GitHub 授权码",
              });
            });
          });
        })
        .catch((error) => {
          void finish({
            ok: false,
            available: true,
            connected: false,
            label: "安装失败",
            error: error instanceof Error ? error.message : String(error),
          });
        });
    })();
  });
}

const LARK_CLI_VERSION = "1.0.68";
const LARK_CLI_RELEASE_BASE = `https://github.com/larksuite/cli/releases/download/v${LARK_CLI_VERSION}`;
const LARK_CLI_ARCHIVE_MAX_BYTES = 60 * 1024 * 1024;

function persistFeishuConnectorStatus(connected: boolean): void {
  const parentDir = path.dirname(nativeConnectorStatusPath());
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  if (
    fs.existsSync(nativeConnectorStatusPath()) &&
    fs.lstatSync(nativeConnectorStatusPath()).isSymbolicLink()
  ) {
    throw new Error("原生连接器状态文件不能是符号链接");
  }
  let current: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(nativeConnectorStatusPath(), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      current = parsed as Record<string, unknown>;
    }
  } catch {
    current = {};
  }
  const connectors =
    current.connectors &&
    typeof current.connectors === "object" &&
    !Array.isArray(current.connectors)
      ? (current.connectors as Record<string, unknown>)
      : {};
  const next = {
    ...current,
    version: 1,
    connectors: {
      ...connectors,
      feishu: {
        connected,
        capability: "skill",
        skill_name: "feishu",
        updated_at: new Date().toISOString(),
      },
    },
  };
  const tempPath = `${nativeConnectorStatusPath()}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, nativeConnectorStatusPath());
}

function tryPersistFeishuConnectorStatus(connected: boolean): void {
  try {
    persistFeishuConnectorStatus(connected);
  } catch (error) {
    console.warn("[native-connectors] failed to persist Feishu status:", String(error));
  }
}

function resolveSystemLarkCliPath(): string | null {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || "";
    if (appData) {
      candidates.push(path.join(appData, "npm", "lark-cli.cmd"));
      candidates.push(path.join(appData, "npm", "lark-cli.exe"));
    }
  } else {
    candidates.push(
      "/opt/homebrew/bin/lark-cli",
      "/usr/local/bin/lark-cli",
      "/usr/bin/lark-cli",
      path.join(os.homedir(), ".npm-global", "bin", "lark-cli"),
    );
  }
  try {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const found = execFileSync(whichCmd, ["lark-cli"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
      env: process.env,
    })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (found) candidates.unshift(found);
  } catch {
    // PATH lookup is best-effort
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

function larkCliArchiveInfo(): { archiveName: string; binaryMember: string; binaryName: string } {
  const key = `${process.platform}-${process.arch}`;
  const ver = LARK_CLI_VERSION;
  const table: Record<string, { archiveName: string; binaryMember: string; binaryName: string }> = {
    "darwin-arm64": {
      archiveName: `lark-cli-${ver}-darwin-arm64.tar.gz`,
      binaryMember: "lark-cli",
      binaryName: "lark-cli",
    },
    "darwin-x64": {
      archiveName: `lark-cli-${ver}-darwin-amd64.tar.gz`,
      binaryMember: "lark-cli",
      binaryName: "lark-cli",
    },
    "linux-x64": {
      archiveName: `lark-cli-${ver}-linux-amd64.tar.gz`,
      binaryMember: "lark-cli",
      binaryName: "lark-cli",
    },
    "linux-arm64": {
      archiveName: `lark-cli-${ver}-linux-arm64.tar.gz`,
      binaryMember: "lark-cli",
      binaryName: "lark-cli",
    },
    "win32-x64": {
      archiveName: `lark-cli-${ver}-windows-amd64.zip`,
      binaryMember: "lark-cli.exe",
      binaryName: "lark-cli.exe",
    },
    "win32-arm64": {
      archiveName: `lark-cli-${ver}-windows-arm64.zip`,
      binaryMember: "lark-cli.exe",
      binaryName: "lark-cli.exe",
    },
  };
  const info = table[key];
  if (!info) throw new Error(`当前平台暂不支持飞书连接器：${key}`);
  return info;
}

function larkCliArchiveSha256(): string {
  const hashes: Record<string, string> = {
    [`lark-cli-${LARK_CLI_VERSION}-darwin-amd64.tar.gz`]:
      "c6406dcd19cf4398138f8143e1097926d13d0fe22d1fa79b27ffb48a137d0be8",
    [`lark-cli-${LARK_CLI_VERSION}-darwin-arm64.tar.gz`]:
      "5a8bab26cd6ad135c39960c8ed30cf0a91f202853bb74e2bfb80f0f9bcdea3d5",
    [`lark-cli-${LARK_CLI_VERSION}-linux-amd64.tar.gz`]:
      "8daaeb11b7cadcc77f07fd9ae7948f6c370e8305337888cb930ac7362a05cad8",
    [`lark-cli-${LARK_CLI_VERSION}-linux-arm64.tar.gz`]:
      "86d7d94dead5be7a9d16ec28f363792b0abf0e5e4e1475148e8585c1802a6165",
    [`lark-cli-${LARK_CLI_VERSION}-windows-amd64.zip`]:
      "d593f658151a0de1ab26b89ee8ff1d93a216777b8120db0b048013468ff63a1d",
    [`lark-cli-${LARK_CLI_VERSION}-windows-arm64.zip`]:
      "c86eccf8b2f94652c3fd35c49dac9644ea152edd3248cb986b7efdd995d236e7",
  };
  const { archiveName } = larkCliArchiveInfo();
  const digest = hashes[archiveName];
  if (!digest) throw new Error(`缺少飞书 CLI 校验值：${archiveName}`);
  return digest;
}

function larkCliInstallDir(): string {
  return configPath("connectors", "feishu", LARK_CLI_VERSION);
}

async function resolveInstalledLarkCliBinaryPath(): Promise<string | null> {
  const { binaryName } = larkCliArchiveInfo();
  const binaryPath = path.join(larkCliInstallDir(), "bin", binaryName);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(binaryPath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  if (
    feishuBinaryValidationCache?.path === binaryPath &&
    feishuBinaryValidationCache.size === stat.size &&
    feishuBinaryValidationCache.mtimeMs === stat.mtimeMs
  ) {
    return feishuBinaryValidationCache.valid ? binaryPath : null;
  }
  const valid = stat.size > 1024 * 100;
  feishuBinaryValidationCache = {
    path: binaryPath,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    valid,
  };
  if (!valid) return null;
  if (process.platform !== "win32") fs.chmodSync(binaryPath, 0o755);
  return binaryPath;
}

async function resolveLarkCliBinaryPath(): Promise<string | null> {
  const systemPath = resolveSystemLarkCliPath();
  if (systemPath) return systemPath;
  return await resolveInstalledLarkCliBinaryPath();
}

async function extractLarkCliArchive(
  archivePath: string,
  partialDir: string,
  archiveName: string,
  binaryMember: string,
): Promise<string> {
  if (archiveName.endsWith(".tar.gz")) {
    await extractTar({
      file: archivePath,
      cwd: partialDir,
      filter: (memberPath) =>
        memberPath === binaryMember ||
        memberPath.endsWith(`/${binaryMember}`) ||
        memberPath.endsWith("/LICENSE") ||
        memberPath === "LICENSE",
    });
  } else if (archiveName.endsWith(".zip")) {
    if (process.platform === "win32") {
      await new Promise<void>((resolve, reject) => {
        execFile(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${partialDir.replace(/'/g, "''")}' -Force`,
          ],
          { timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
          (error) => {
            if (error) reject(new Error("解压飞书 CLI 失败"));
            else resolve();
          },
        );
      });
    } else {
      await new Promise<void>((resolve, reject) => {
        execFile(
          "unzip",
          ["-o", archivePath, "-d", partialDir],
          { timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
          (error) => {
            if (error) reject(new Error("解压飞书 CLI 失败"));
            else resolve();
          },
        );
      });
    }
  } else {
    throw new Error(`不支持的飞书 CLI 归档格式：${archiveName}`);
  }
  const direct = path.join(partialDir, binaryMember);
  if (fs.existsSync(direct)) return direct;
  // Windows zip may nest under a top-level folder; search one level.
  try {
    for (const entry of fs.readdirSync(partialDir)) {
      const nested = path.join(partialDir, entry, binaryMember);
      if (fs.existsSync(nested)) return nested;
    }
  } catch {
    // fall through
  }
  throw new Error("飞书 CLI 运行文件提取失败");
}

async function installLarkCliBinary(): Promise<string> {
  const installed = await resolveInstalledLarkCliBinaryPath();
  if (installed) return installed;
  sendFeishuProgress("installing");
  const { archiveName, binaryMember, binaryName } = larkCliArchiveInfo();
  const parentDir = path.dirname(larkCliInstallDir());
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  const partialDir = path.join(parentDir, `.partial-${crypto.randomUUID()}`);
  const archivePath = path.join(parentDir, `.download-${crypto.randomUUID()}-${archiveName}`);
  try {
    const response = await proxyAwareFetch(`${LARK_CLI_RELEASE_BASE}/${archiveName}`, {
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) throw new Error(`下载飞书 CLI 失败：HTTP ${response.status}`);
    const declaredSize = Number(response.headers.get("content-length") || "0");
    if (declaredSize > LARK_CLI_ARCHIVE_MAX_BYTES) throw new Error("飞书 CLI 下载包超过安全限制");
    const archive = Buffer.from(await readBodyWithLimit(response.body, LARK_CLI_ARCHIVE_MAX_BYTES));
    if (archive.length === 0 || archive.length > LARK_CLI_ARCHIVE_MAX_BYTES) {
      throw new Error("飞书 CLI 下载包大小异常");
    }
    const digest = crypto.createHash("sha256").update(archive).digest("hex");
    if (digest !== larkCliArchiveSha256()) throw new Error("飞书 CLI 完整性校验失败");
    fs.mkdirSync(partialDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(archivePath, archive, { mode: 0o600 });
    const extractedBinary = await extractLarkCliArchive(
      archivePath,
      partialDir,
      archiveName,
      binaryMember,
    );
    const stat = fs.lstatSync(extractedBinary);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("飞书 CLI 运行文件无效");
    if (process.platform !== "win32") fs.chmodSync(extractedBinary, 0o755);
    const stagedBinDir = path.join(partialDir, "bin");
    fs.mkdirSync(stagedBinDir, { recursive: true, mode: 0o700 });
    const stagedBinary = path.join(stagedBinDir, binaryName);
    if (path.resolve(extractedBinary) !== path.resolve(stagedBinary)) {
      fs.renameSync(extractedBinary, stagedBinary);
    }
    if (fs.existsSync(larkCliInstallDir())) {
      fs.rmSync(larkCliInstallDir(), { recursive: true, force: true });
    }
    fs.renameSync(partialDir, larkCliInstallDir());
    const result = await resolveInstalledLarkCliBinaryPath();
    if (!result) throw new Error("飞书 CLI 安装未完成");
    return result;
  } finally {
    fs.rmSync(archivePath, { force: true });
    fs.rmSync(partialDir, { recursive: true, force: true });
  }
}

async function ensureLarkCliBinaryInstalled(): Promise<string> {
  const existing = await resolveLarkCliBinaryPath();
  if (existing) return existing;
  if (feishuInstallPromise) return await feishuInstallPromise;
  feishuInstallPromise = installLarkCliBinary().finally(() => {
    feishuInstallPromise = null;
  });
  return await feishuInstallPromise;
}

async function runLarkCliCommand(
  args: string[],
  timeoutMs = 15000,
  binaryPathOverride?: string,
): Promise<string> {
  const binaryPath = binaryPathOverride || (await resolveLarkCliBinaryPath());
  if (!binaryPath) throw new Error("飞书 CLI 尚未安装");
  return await new Promise((resolve, reject) => {
    execFile(
      binaryPath,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          ...process.env,
          NO_COLOR: "1",
        },
      },
      (error, stdout, stderr) => {
        const output = `${stdout ?? ""}\n${stderr ?? ""}`.trim();
        // auth status may exit non-zero when not logged in / not configured.
        if (error && !output) {
          reject(new Error("飞书 CLI 命令执行失败"));
          return;
        }
        resolve(output);
      },
    );
  });
}

function feishuSkillDir(): string {
  return configPath("skills", "near-connectors", "feishu");
}

function ensureFeishuSkill(binaryPath: string): void {
  const skillDir = feishuSkillDir();
  const skillPath = path.join(skillDir, "SKILL.md");
  const markerPath = path.join(skillDir, ".near-managed");
  const directoryExists = fs.existsSync(skillDir);
  const markerExists = fs.existsSync(markerPath);
  assertManagedSkillDirectory(directoryExists, markerExists);
  const quotedBinary = binaryPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const content = `---
name: feishu
description: 使用飞书官方 CLI (lark-cli) 操作消息、文档、多维表格、日历、任务、邮件等飞书能力。
---

# 飞书 (Lark)

仅在用户要求操作飞书/Lark 时使用。通过 bash_exec 调用官方 CLI（本机已登录）：

\`\`\`bash
"${quotedBinary}" <service> --help          # 发现某业务域的快捷命令，如 im/docs/base/calendar/task/mail
"${quotedBinary}" <service> +<shortcut> ...  # 人/AI 友好的快捷命令（带智能默认与表格输出）
"${quotedBinary}" schema <method>            # 自省某 API 的参数/请求体/返回结构/所需 scope
"${quotedBinary}" api GET|POST <endpoint>    # 需要原始 OpenAPI 时
\`\`\`

读取类命令（+agenda、+messages 查询、list/view/status/search、auth status）可直接执行；
写操作（发消息、建/改文档、建/删记录、发邮件、任务创建/完成、审批处理等）必须先向用户展示参数、
优先用 \`--dry-run\` 预览并确认后再执行。默认输出 \`--format json\`，判断成功以返回体 \`ok === true\`（或退出码）为准。
不得输出或读取 lark-cli 本地凭证。若提示未登录/未配置，引导用户前往「设置 → 连接器 → 飞书」重新连接。
`;
  if (!directoryExists) {
    const parentDir = path.dirname(skillDir);
    const partialDir = path.join(parentDir, `.feishu.partial-${crypto.randomUUID()}`);
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    try {
      fs.mkdirSync(partialDir, { mode: 0o700 });
      fs.writeFileSync(path.join(partialDir, "SKILL.md"), content, {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.writeFileSync(path.join(partialDir, ".near-managed"), "managed by Near\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(partialDir, skillDir);
    } catch (error) {
      fs.rmSync(partialDir, { recursive: true, force: true });
      throw error;
    }
    return;
  }
  const tempPath = `${skillPath}.tmp`;
  fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tempPath, skillPath);
}

function removeFeishuSkill(): void {
  const skillDir = feishuSkillDir();
  const markerPath = path.join(skillDir, ".near-managed");
  if (!fs.existsSync(markerPath)) return;
  fs.rmSync(skillDir, { recursive: true, force: true });
}

async function getFeishuStatus(): Promise<NativeConnectorStatusResult> {
  try {
    let binaryPath = await resolveLarkCliBinaryPath();
    const managedSkillMarker = path.join(feishuSkillDir(), ".near-managed");
    if (!binaryPath && fs.existsSync(managedSkillMarker)) {
      binaryPath = await ensureLarkCliBinaryInstalled();
    }
    if (!binaryPath) {
      tryPersistFeishuConnectorStatus(false);
      return {
        ok: true,
        available: true,
        connected: false,
        label: "可用",
      };
    }
    const status = parseFeishuAuthStatus(await runLarkCliCommand(["auth", "status"], 15000, binaryPath));
    if (status.connected && binaryPath) {
      try {
        ensureFeishuSkill(binaryPath);
      } catch (error) {
        tryPersistFeishuConnectorStatus(false);
        return {
          ok: false,
          available: true,
          connected: false,
          label: "连接异常",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    } else if (!status.connected) {
      removeFeishuSkill();
    }
    tryPersistFeishuConnectorStatus(status.connected && !status.error);
    return {
      ok: !status.error,
      available: !status.error,
      connected: status.connected,
      label: status.label,
      error: status.error,
      account: status.account,
    };
  } catch (error) {
    tryPersistFeishuConnectorStatus(false);
    return {
      ok: false,
      available: false,
      connected: false,
      label: "暂不可用",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

type FeishuProgressPhase =
  | "installing"
  | "config_setup"
  | "config_done"
  | "auth_setup"
  | "waiting"
  | "success"
  | "disconnected"
  | "error";

function sendFeishuProgress(
  phase: FeishuProgressPhase,
  extra?: { verificationUrl?: string },
): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("native-connector-feishu-progress", {
    phase,
    ...(extra?.verificationUrl ? { verificationUrl: extra.verificationUrl } : {}),
  });
}

function spawnFeishuPhase(
  binaryPath: string,
  args: string[],
  progressPhase: "config_setup" | "waiting",
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    let output = "";
    let opened = false;
    const proc = spawn(binaryPath, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        NO_COLOR: "1",
        BROWSER: process.platform === "win32" ? "echo" : "/bin/true",
      },
    });
    feishuAuthProcess = proc;
    const timeout = setTimeout(() => {
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      reject(new Error("浏览器授权已超时，请重试"));
    }, 5 * 60 * 1000);

    const consume = (chunk: Buffer) => {
      output = `${output}${chunk.toString("utf8")}`.slice(-65536);
      if (/Press Enter to open/i.test(output) && proc.stdin && !proc.stdin.destroyed) {
        try {
          proc.stdin.write("\n");
        } catch {
          // ignore
        }
      }
      const flow = extractFeishuDeviceFlow(output);
      if (!opened && flow?.verificationUrl) {
        opened = true;
        sendFeishuProgress(progressPhase, { verificationUrl: flow.verificationUrl });
        void shell.openExternal(flow.verificationUrl).catch(() => {
          // Modal still shows the URL as fallback
        });
      }
    };

    proc.stdout?.on("data", consume);
    proc.stderr?.on("data", consume);
    proc.on("error", (error) => {
      clearTimeout(timeout);
      if (feishuAuthProcess === proc) feishuAuthProcess = null;
      reject(error);
    });
    proc.on("exit", (code) => {
      clearTimeout(timeout);
      if (feishuAuthProcess === proc) feishuAuthProcess = null;
      resolve({ code, output });
    });
  });
}

function startFeishuLogin(): Promise<NativeConnectorStatusResult> {
  if (feishuAuthBusy) {
    return Promise.resolve({
      ok: false,
      available: true,
      connected: false,
      label: "连接中",
      error: "飞书正在等待浏览器授权",
    });
  }
  feishuAuthBusy = true;
  return new Promise((resolve) => {
    let settled = false;
    const finish = async (result?: NativeConnectorStatusResult, terminate = false) => {
      if (settled) return;
      settled = true;
      cancelActiveFeishuLogin = null;
      const currentProc = feishuAuthProcess;
      if (terminate && currentProc && currentProc.exitCode === null) {
        await new Promise<void>((done) => {
          const fallback = setTimeout(done, 2000);
          currentProc.once("close", () => {
            clearTimeout(fallback);
            done();
          });
          try {
            currentProc.kill("SIGTERM");
          } catch {
            done();
          }
        });
      }
      feishuAuthProcess = null;
      feishuAuthBusy = false;
      const status = result ?? (await getFeishuStatus());
      if (status.error === "已取消") {
        sendFeishuProgress("disconnected");
      } else {
        sendFeishuProgress(status.connected ? "success" : "error");
      }
      resolve(status);
    };

    cancelActiveFeishuLogin = (reason) => {
      void finish(
        {
          ok: false,
          available: true,
          connected: false,
          label: "可用",
          error: reason || "已取消",
        },
        true,
      );
    };

    void (async () => {
      try {
        sendFeishuProgress("installing");
        const binaryPath = await ensureLarkCliBinaryInstalled();
        if (settled) return;

        // Probe whether app credentials already exist.
        let configured = false;
        try {
          const probe = parseFeishuAuthStatus(
            await runLarkCliCommand(["auth", "status"], 15000, binaryPath),
          );
          configured = probe.configured;
        } catch {
          configured = false;
        }
        if (settled) return;

        if (!configured) {
          const configResult = await spawnFeishuPhase(
            binaryPath,
            ["config", "init", "--new"],
            "config_setup",
          );
          if (settled) return;
          if (configResult.code !== 0) {
            await finish({
              ok: false,
              available: true,
              connected: false,
              label: "连接失败",
              error: "飞书应用创建未完成或已取消",
            });
            return;
          }
          sendFeishuProgress("config_done");
        }

        const noWaitOutput = await runLarkCliCommand(
          ["auth", "login", "--recommend", "--no-wait"],
          30000,
          binaryPath,
        );
        if (settled) return;
        const flow = extractFeishuDeviceFlow(noWaitOutput);
        if (!flow?.verificationUrl || !flow.deviceCode) {
          await finish({
            ok: false,
            available: true,
            connected: false,
            label: "连接失败",
            error: "未能获取飞书授权链接",
          });
          return;
        }
        sendFeishuProgress("auth_setup", { verificationUrl: flow.verificationUrl });
        void shell.openExternal(flow.verificationUrl).catch(() => {
          // Modal fallback button still available
        });

        const authResult = await spawnFeishuPhase(
          binaryPath,
          ["auth", "login", "--device-code", flow.deviceCode],
          "waiting",
        );
        if (settled) return;
        if (authResult.code !== 0) {
          await finish({
            ok: false,
            available: true,
            connected: false,
            label: "连接失败",
            error: "飞书授权未完成或已取消",
          });
          return;
        }
        await finish();
      } catch (error) {
        if (settled) return;
        await finish({
          ok: false,
          available: true,
          connected: false,
          label: "连接失败",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  });
}

/*
 * FR-0 wecom-cli init interaction record (wecom-cli 0.1.9, PTY probe 2026-07-14):
 *
 * Source: https://github.com/WecomTeam/wecom-cli/blob/main/src/cmd/init.rs
 *
 * Non-TTY stderr rejects interactive init ("请使用 --noninteractive") — --noninteractive
 * is the QR-code path, NOT credential stdin. Manual Bot ID/Secret requires a real PTY.
 *
 * Interactive sequence (cliclack):
 *   1) intro "企业微信机器人初始化"
 *   2) select "请选择企微机器人接入方式："
 *        - qrcode: 扫码接入（推荐）
 *        - manual: 手动输入 Bot ID 和 Secret   ← Near sends Down+Enter
 *   3) input  "企业微信机器人 Bot ID"  → write botId + CR
 *   4) password "企业微信机器人 Secret" → write botSecret + CR
 *   5) spinner verify → "企业微信机器人凭证验证成功" / "初始化完成 ✅"
 *      or fail → "初始化失败 ❌" + rollback bot.enc
 *
 * Credentials: ~/.config/wecom/bot.enc (no logout subcommand; delete config dir).
 * npm binary member: package/bin/wecom-cli(.exe)
 */
const WECOM_CLI_VERSION = "0.1.9";
const WECOM_CLI_ARCHIVE_MAX_BYTES = 30 * 1024 * 1024;
const WECOM_NPM_REGISTRY = "https://registry.npmjs.org";

function wecomConfigDir(): string {
  return path.join(os.homedir(), ".config", "wecom");
}

function wecomBotEncPath(): string {
  return path.join(wecomConfigDir(), "bot.enc");
}

function wecomInstallDir(version = WECOM_CLI_VERSION): string {
  return configPath("connectors", "wecom", version);
}

function wecomBinaryName(): string {
  return process.platform === "win32" ? "wecom-cli.exe" : "wecom-cli";
}

function wecomSkillDir(): string {
  return configPath("skills", "near-connectors", "wecom");
}

function persistWecomConnectorStatus(connected: boolean): void {
  const parentDir = path.dirname(nativeConnectorStatusPath());
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  if (
    fs.existsSync(nativeConnectorStatusPath()) &&
    fs.lstatSync(nativeConnectorStatusPath()).isSymbolicLink()
  ) {
    throw new Error("原生连接器状态文件不能是符号链接");
  }
  let current: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(nativeConnectorStatusPath(), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      current = parsed as Record<string, unknown>;
    }
  } catch {
    current = {};
  }
  const connectors =
    current.connectors &&
    typeof current.connectors === "object" &&
    !Array.isArray(current.connectors)
      ? (current.connectors as Record<string, unknown>)
      : {};
  const next = {
    ...current,
    version: 1,
    connectors: {
      ...connectors,
      wecom: {
        connected,
        capability: "skill",
        skill_name: "wecom",
        updated_at: new Date().toISOString(),
      },
    },
  };
  const tempPath = `${nativeConnectorStatusPath()}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, nativeConnectorStatusPath());
}

function tryPersistWecomConnectorStatus(connected: boolean): void {
  try {
    persistWecomConnectorStatus(connected);
  } catch (error) {
    console.warn("[native-connectors] failed to persist WeCom status:", String(error));
  }
}

function clearWecomLocalCredentials(): void {
  const dir = wecomConfigDir();
  if (!fs.existsSync(dir)) return;
  fs.rmSync(dir, { recursive: true, force: true });
}

function resolveSystemWecomCliPath(): string | null {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || "";
    if (appData) {
      candidates.push(path.join(appData, "npm", "wecom-cli.cmd"));
      candidates.push(path.join(appData, "npm", "wecom-cli.exe"));
    }
  } else {
    candidates.push(
      "/opt/homebrew/bin/wecom-cli",
      "/usr/local/bin/wecom-cli",
      "/usr/bin/wecom-cli",
      path.join(os.homedir(), ".npm-global", "bin", "wecom-cli"),
    );
  }
  try {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const found = execFileSync(whichCmd, ["wecom-cli"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
      env: process.env,
    })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (found) candidates.unshift(found);
  } catch {
    // PATH lookup is best-effort
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

async function resolveInstalledWecomCliBinaryPath(): Promise<string | null> {
  const binaryPath = path.join(wecomInstallDir(), "bin", wecomBinaryName());
  try {
    if (!fs.existsSync(binaryPath)) return null;
    const stat = fs.lstatSync(binaryPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    if (
      wecomBinaryValidationCache &&
      wecomBinaryValidationCache.path === binaryPath &&
      wecomBinaryValidationCache.size === stat.size &&
      wecomBinaryValidationCache.mtimeMs === stat.mtimeMs
    ) {
      return wecomBinaryValidationCache.valid ? binaryPath : null;
    }
    await new Promise<void>((resolve, reject) => {
      execFile(
        binaryPath,
        ["--help"],
        { timeout: 8000, maxBuffer: 1024 * 1024, env: { ...process.env, NO_COLOR: "1" } },
        (error) => {
          if (error) reject(error);
          else resolve();
        },
      );
    });
    wecomBinaryValidationCache = {
      path: binaryPath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      valid: true,
    };
    return binaryPath;
  } catch {
    wecomBinaryValidationCache = {
      path: binaryPath,
      size: 0,
      mtimeMs: 0,
      valid: false,
    };
    return null;
  }
}

async function resolveWecomCliBinaryPath(): Promise<string | null> {
  return resolveSystemWecomCliPath() || (await resolveInstalledWecomCliBinaryPath());
}

function verifyNpmSriIntegrity(archive: Buffer, integrity: string): boolean {
  const match = integrity.match(/^sha512-([A-Za-z0-9+/=]+)$/);
  if (!match) return false;
  const digest = crypto.createHash("sha512").update(archive).digest("base64");
  return digest === match[1];
}

async function installWecomCliBinary(): Promise<string> {
  const installed = await resolveInstalledWecomCliBinaryPath();
  if (installed) return installed;
  sendWecomProgress("installing");
  const pkgName = wecomNpmPlatformPackage(process.platform, process.arch);
  if (!pkgName) throw new Error("当前平台暂不支持企业微信连接器");
  const parentDir = path.dirname(wecomInstallDir());
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  const partialDir = path.join(parentDir, `.partial-${crypto.randomUUID()}`);
  const archivePath = path.join(parentDir, `.download-${crypto.randomUUID()}.tgz`);
  try {
    const metaResponse = await proxyAwareFetch(
      `${WECOM_NPM_REGISTRY}/${pkgName.replace("/", "%2F")}`,
      { signal: AbortSignal.timeout(30000) },
    );
    if (!metaResponse.ok) {
      throw new Error(`读取企业微信 CLI 包元数据失败：HTTP ${metaResponse.status}`);
    }
    const meta = (await metaResponse.json()) as {
      "dist-tags"?: { latest?: string };
      versions?: Record<string, { dist?: { tarball?: string; integrity?: string } }>;
    };
    let version = WECOM_CLI_VERSION;
    let dist = meta.versions?.[version]?.dist;
    if (!dist?.tarball || !dist.integrity) {
      const latest = meta.versions?.[meta["dist-tags"]?.latest || ""]?.dist;
      const latestTag = meta["dist-tags"]?.latest;
      if (!latestTag || !latest?.tarball || !latest.integrity) {
        throw new Error("企业微信 CLI 包元数据缺少 tarball/integrity");
      }
      version = latestTag;
      dist = latest;
      console.warn(`[native-connectors] wecom-cli pinned ${WECOM_CLI_VERSION} missing; using ${version}`);
    }
    const response = await proxyAwareFetch(dist.tarball!, {
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) throw new Error(`下载企业微信 CLI 失败：HTTP ${response.status}`);
    const declaredSize = Number(response.headers.get("content-length") || "0");
    if (declaredSize > WECOM_CLI_ARCHIVE_MAX_BYTES) {
      throw new Error("企业微信 CLI 下载包超过安全限制");
    }
    const archive = Buffer.from(await readBodyWithLimit(response.body, WECOM_CLI_ARCHIVE_MAX_BYTES));
    if (archive.length === 0 || archive.length > WECOM_CLI_ARCHIVE_MAX_BYTES) {
      throw new Error("企业微信 CLI 下载包大小异常");
    }
    if (!verifyNpmSriIntegrity(archive, dist.integrity!)) {
      throw new Error("企业微信 CLI 完整性校验失败");
    }
    fs.mkdirSync(partialDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(archivePath, archive, { mode: 0o600 });
    const binaryMember = `package/bin/${wecomBinaryName()}`;
    await extractTar({
      file: archivePath,
      cwd: partialDir,
      filter: (memberPath) =>
        memberPath === binaryMember ||
        memberPath === "package/bin/wecom-cli" ||
        memberPath === "package/bin/wecom-cli.exe" ||
        memberPath.endsWith("/LICENSE"),
    });
    const extractedBinary = path.join(partialDir, binaryMember);
    if (!fs.existsSync(extractedBinary)) {
      throw new Error("企业微信 CLI 运行文件提取失败");
    }
    const stat = fs.lstatSync(extractedBinary);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("企业微信 CLI 运行文件无效");
    if (process.platform !== "win32") fs.chmodSync(extractedBinary, 0o755);
    const stagedBinDir = path.join(partialDir, "bin");
    fs.mkdirSync(stagedBinDir, { recursive: true, mode: 0o700 });
    const stagedBinary = path.join(stagedBinDir, wecomBinaryName());
    if (path.resolve(extractedBinary) !== path.resolve(stagedBinary)) {
      fs.renameSync(extractedBinary, stagedBinary);
    }
    const finalDir = wecomInstallDir();
    if (fs.existsSync(finalDir)) fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(partialDir, finalDir);
    const result = await resolveInstalledWecomCliBinaryPath();
    if (!result) throw new Error("企业微信 CLI 安装未完成");
    return result;
  } finally {
    fs.rmSync(archivePath, { force: true });
    fs.rmSync(partialDir, { recursive: true, force: true });
  }
}

async function ensureWecomCliBinaryInstalled(): Promise<string> {
  const existing = await resolveWecomCliBinaryPath();
  if (existing) return existing;
  if (wecomInstallPromise) return await wecomInstallPromise;
  wecomInstallPromise = installWecomCliBinary().finally(() => {
    wecomInstallPromise = null;
  });
  return await wecomInstallPromise;
}

async function runWecomCliCommand(
  args: string[],
  timeoutMs = 15000,
  binaryPathOverride?: string,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const binaryPath = binaryPathOverride || (await resolveWecomCliBinaryPath());
  if (!binaryPath) throw new Error("企业微信 CLI 尚未安装");
  return await new Promise((resolve) => {
    execFile(
      binaryPath,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          ...process.env,
          NO_COLOR: "1",
        },
      },
      (error, stdout, stderr) => {
        const execErr = error as (NodeJS.ErrnoException & { status?: number | null }) | null;
        const status =
          typeof execErr?.status === "number"
            ? execErr.status
            : typeof execErr?.code === "number"
              ? execErr.code
              : error
                ? 1
                : 0;
        resolve({
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          code: status,
        });
      },
    );
  });
}

function ensureWecomSkill(binaryPath: string): void {
  const skillDir = wecomSkillDir();
  const skillPath = path.join(skillDir, "SKILL.md");
  const markerPath = path.join(skillDir, ".near-managed");
  const directoryExists = fs.existsSync(skillDir);
  const markerExists = fs.existsSync(markerPath);
  assertManagedSkillDirectory(directoryExists, markerExists);
  const quotedBinary = binaryPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const content = `---
name: wecom
description: 使用企业微信官方 CLI (wecom-cli) 操作消息、文档、智能表格、通讯录、待办、会议、日程。
---

# 企业微信

仅在用户要求操作企业微信时使用。通过 bash_exec 调用官方 CLI（本机已配置机器人凭据）：

\`\`\`bash
"${quotedBinary}" <category> --help              # 列出该品类下支持的工具
"${quotedBinary}" <category> <method> --help     # 查看某工具所需参数
"${quotedBinary}" <category> <method> '<json_args>'  # 执行调用
\`\`\`

category 取值：contact（通讯录）/ doc（文档、智能表格）/ meeting（会议）/ msg（消息）/ schedule（日程）/ todo（待办）。

读取类调用（get_*、list、query）可直接执行；写操作（发消息、创建/删除文档或记录、创建/取消会议或日程、创建/更新/删除待办）必须先向用户展示参数并确认后再执行。不得输出或读取本机凭据文件。若调用返回 error 字段或尚未登录，引导用户前往「设置 → 连接器 → 企业微信」扫码或填写凭据。禁止在对话里生成、粘贴或要求用户打开登录链接/二维码（链接会过期，且不应把登录过程写进聊天记录）。
`;
  if (!directoryExists) {
    const parentDir = path.dirname(skillDir);
    const partialDir = path.join(parentDir, `.wecom.partial-${crypto.randomUUID()}`);
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    try {
      fs.mkdirSync(partialDir, { mode: 0o700 });
      fs.writeFileSync(path.join(partialDir, "SKILL.md"), content, {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.writeFileSync(path.join(partialDir, ".near-managed"), "managed by Near\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(partialDir, skillDir);
    } catch (error) {
      fs.rmSync(partialDir, { recursive: true, force: true });
      throw error;
    }
    return;
  }
  const tempPath = `${skillPath}.tmp`;
  fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tempPath, skillPath);
}

function removeWecomSkill(): void {
  const skillDir = wecomSkillDir();
  const markerPath = path.join(skillDir, ".near-managed");
  if (!fs.existsSync(markerPath)) return;
  fs.rmSync(skillDir, { recursive: true, force: true });
}

async function getWecomStatus(): Promise<NativeConnectorStatusResult> {
  try {
    let binaryPath = await resolveWecomCliBinaryPath();
    const managedSkillMarker = path.join(wecomSkillDir(), ".near-managed");
    if (!binaryPath && fs.existsSync(managedSkillMarker)) {
      binaryPath = await ensureWecomCliBinaryInstalled();
    }
    if (!binaryPath) {
      tryPersistWecomConnectorStatus(false);
      return { ok: true, available: true, connected: false, label: "可用" };
    }
    const configured = fs.existsSync(wecomBotEncPath());
    if (!configured) {
      removeWecomSkill();
      tryPersistWecomConnectorStatus(false);
      return { ok: true, available: true, connected: false, label: "可用" };
    }
    const probe = await runWecomCliCommand(
      ["contact", "get_userlist", "{}"],
      10000,
      binaryPath,
    );
    const connected = isWecomProbeSuccessful(probe.stdout.trim() || probe.stderr.trim());
    if (connected) {
      try {
        ensureWecomSkill(binaryPath);
      } catch (error) {
        tryPersistWecomConnectorStatus(false);
        return {
          ok: false,
          available: true,
          connected: false,
          label: "连接异常",
          error: error instanceof Error ? error.message : String(error),
        };
      }
      tryPersistWecomConnectorStatus(true);
      return { ok: true, available: true, connected: true, label: "已连接" };
    }
    removeWecomSkill();
    tryPersistWecomConnectorStatus(false);
    return {
      ok: true,
      available: true,
      connected: false,
      label: "待登录",
      error: "企业微信凭据已存在但校验未通过，请重新连接",
    };
  } catch (error) {
    tryPersistWecomConnectorStatus(false);
    return {
      ok: false,
      available: false,
      connected: false,
      label: "暂不可用",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

type WecomProgressPhase =
  | "installing"
  | "initializing"
  | "waiting_scan"
  | "probing"
  | "success"
  | "disconnected"
  | "error";

function sendWecomProgress(
  phase: WecomProgressPhase,
  extra?: { loginUrl?: string },
): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("native-connector-wecom-progress", {
    phase,
    ...extra,
  });
}

function stripAnsiForWecom(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");
}

/**
 * Drive wecom-cli init over a PTY (required — cliclack needs a TTY).
 * See FR-0 comment block above for the exact prompt sequence.
 */
function runWecomInitViaPty(
  binaryPath: string,
  botId: string,
  botSecret: string,
): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    const ptyMod = requireNodePty();
    if (!ptyMod) {
      reject(new Error("本机无法启动伪终端（node-pty），无法完成企业微信交互式初始化"));
      return;
    }
    let output = "";
    let selectedManual = false;
    let sentBotId = false;
    let sentSecret = false;
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (wecomAuthPty === pty) wecomAuthPty = null;
      resolve({ code, output });
    };
    const pty = ptyMod.spawn(binaryPath, ["init"], {
      name: "xterm-256color",
      cols: 100,
      rows: 30,
      cwd: os.homedir(),
      env: {
        ...process.env,
        NO_COLOR: "1",
        TERM: "xterm-256color",
      } as Record<string, string>,
    });
    wecomAuthPty = pty;
    const timeout = setTimeout(() => {
      try {
        pty.kill();
      } catch {
        // ignore
      }
      if (!settled) {
        settled = true;
        wecomAuthPty = null;
        reject(new Error("企业微信初始化已超时，请重试"));
      }
    }, 5 * 60 * 1000);

    pty.onData((chunk: string) => {
      output = `${output}${chunk}`.slice(-65536);
      const plain = stripAnsiForWecom(output);
      if (!selectedManual && /请选择企微机器人接入方式/.test(plain)) {
        selectedManual = true;
        // Select second item: 手动输入 Bot ID 和 Secret
        pty.write("\x1b[B");
        setTimeout(() => {
          try {
            pty.write("\r");
          } catch {
            // ignore
          }
        }, 120);
        return;
      }
      if (
        selectedManual &&
        !sentBotId &&
        /◆\s*企业微信机器人 Bot ID/.test(plain)
      ) {
        sentBotId = true;
        setTimeout(() => {
          try {
            pty.write(`${botId}\r`);
          } catch {
            // ignore
          }
        }, 150);
        return;
      }
      if (
        sentBotId &&
        !sentSecret &&
        /◆\s*企业微信机器人 Secret/.test(plain)
      ) {
        sentSecret = true;
        setTimeout(() => {
          try {
            pty.write(`${botSecret}\r`);
          } catch {
            // ignore
          }
        }, 150);
      }
    });

    pty.onExit(({ exitCode }) => {
      finish(typeof exitCode === "number" ? exitCode : 1);
    });
  });
}

/**
 * QR path: keep the first cliclack option (扫码接入). Push login URLs to the
 * renderer so the dialog can refresh the QR without putting links in chat.
 */
function runWecomQrInitViaPty(
  binaryPath: string,
): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    const ptyMod = requireNodePty();
    if (!ptyMod) {
      reject(new Error("本机无法启动伪终端（node-pty），无法完成企业微信扫码初始化"));
      return;
    }
    let output = "";
    let selectedQr = false;
    let lastLoginUrl = "";
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (wecomAuthPty === pty) wecomAuthPty = null;
      resolve({ code, output });
    };
    const pty = ptyMod.spawn(binaryPath, ["init"], {
      name: "xterm-256color",
      cols: 100,
      rows: 40,
      cwd: os.homedir(),
      env: {
        ...process.env,
        NO_COLOR: "1",
        TERM: "xterm-256color",
      } as Record<string, string>,
    });
    wecomAuthPty = pty;
    const timeout = setTimeout(() => {
      try {
        pty.kill();
      } catch {
        // ignore
      }
      if (!settled) {
        settled = true;
        wecomAuthPty = null;
        reject(new Error("企业微信扫码初始化已超时，请重试"));
      }
    }, 8 * 60 * 1000);

    pty.onData((chunk: string) => {
      output = `${output}${chunk}`.slice(-65536);
      const plain = stripAnsiForWecom(output);
      if (!selectedQr && /请选择企微机器人接入方式/.test(plain)) {
        selectedQr = true;
        setTimeout(() => {
          try {
            pty.write("\r");
          } catch {
            // ignore
          }
        }, 120);
      }
      const loginUrl = extractWecomLoginUrl(plain);
      if (loginUrl && loginUrl !== lastLoginUrl) {
        lastLoginUrl = loginUrl;
        sendWecomProgress("waiting_scan", { loginUrl });
      }
    });

    pty.onExit(({ exitCode }) => {
      finish(typeof exitCode === "number" ? exitCode : 1);
    });
  });
}

function startWecomLogin(payload: {
  mode?: string;
  botId?: string;
  botSecret?: string;
}): Promise<NativeConnectorStatusResult> {
  const mode = payload.mode === "manual" ? "manual" : "qrcode";
  const id = String(payload.botId || "").trim();
  const secret = String(payload.botSecret || "").trim();
  if (mode === "manual" && (!id || !secret)) {
    return Promise.resolve({
      ok: false,
      available: true,
      connected: false,
      label: "连接失败",
      error: "请填写 Bot ID 与 Secret",
    });
  }
  if (wecomAuthBusy) {
    return Promise.resolve({
      ok: false,
      available: true,
      connected: false,
      label: "连接中",
      error: "企业微信正在连接中",
    });
  }
  wecomAuthBusy = true;
  return new Promise((resolve) => {
    let settled = false;
    const finish = async (result?: NativeConnectorStatusResult, terminate = false) => {
      if (settled) return;
      settled = true;
      cancelActiveWecomLogin = null;
      const currentPty = wecomAuthPty;
      if (terminate && currentPty) {
        try {
          currentPty.kill();
        } catch {
          // ignore
        }
      }
      wecomAuthPty = null;
      wecomAuthBusy = false;
      const status = result ?? (await getWecomStatus());
      if (status.error === "已取消") {
        sendWecomProgress("disconnected");
      } else {
        sendWecomProgress(status.connected ? "success" : "error");
      }
      resolve(status);
    };

    cancelActiveWecomLogin = (reason) => {
      void finish(
        {
          ok: false,
          available: true,
          connected: false,
          label: "可用",
          error: reason || "已取消",
        },
        true,
      );
    };

    void (async () => {
      try {
        sendWecomProgress("installing");
        const binaryPath = await ensureWecomCliBinaryInstalled();
        if (settled) return;
        sendWecomProgress("initializing");
        let initResult: { code: number; output: string };
        if (mode === "manual") {
          initResult = await runWecomInitViaPty(binaryPath, id, secret);
        } else {
          let attempt = 0;
          for (;;) {
            attempt += 1;
            initResult = await runWecomQrInitViaPty(binaryPath);
            if (settled) return;
            const cyclePlain = stripAnsiForWecom(initResult.output);
            if (wecomInitLooksSuccess(cyclePlain) && initResult.code === 0) {
              break;
            }
            if (wecomInitLooksExpired(cyclePlain) && attempt < 8) {
              sendWecomProgress("waiting_scan");
              continue;
            }
            break;
          }
        }
        if (settled) return;
        const plain = stripAnsiForWecom(initResult.output);
        if (initResult.code !== 0 || /初始化失败/.test(plain)) {
          if (mode === "manual") {
            clearWecomLocalCredentials();
          }
          await finish({
            ok: false,
            available: true,
            connected: false,
            label: "连接失败",
            error: /初始化失败/.test(plain)
              ? "企业微信机器人凭证验证失败，请检查 Bot ID / Secret"
              : wecomInitLooksExpired(plain)
                ? "登录二维码已过期，请重新点连接"
                : `企业微信初始化失败（退出码 ${initResult.code}）`,
          });
          return;
        }
        sendWecomProgress("probing");
        const probe = await runWecomCliCommand(
          ["contact", "get_userlist", "{}"],
          10000,
          binaryPath,
        );
        if (settled) return;
        const probeText = probe.stdout.trim() || probe.stderr.trim();
        if (!isWecomProbeSuccessful(probeText)) {
          if (mode === "manual") {
            clearWecomLocalCredentials();
          }
          removeWecomSkill();
          tryPersistWecomConnectorStatus(false);
          await finish({
            ok: false,
            available: true,
            connected: false,
            label: "连接失败",
            error:
              mode === "manual"
                ? "企业微信凭据校验未通过，请确认 Bot ID / Secret 正确"
                : "企业微信扫码后校验未通过，请重新连接",
          });
          return;
        }
        ensureWecomSkill(binaryPath);
        tryPersistWecomConnectorStatus(true);
        await finish({
          ok: true,
          available: true,
          connected: true,
          label: "已连接",
        });
      } catch (error) {
        if (settled) return;
        await finish({
          ok: false,
          available: true,
          connected: false,
          label: "连接失败",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  });
}

/**
 * Agent Mail connector (agently-cli / Agently Mail)
 * Product: QQ 邮箱团队为 Agent 打造的专属邮箱（与个人邮箱隔离），官网 agent.qq.com
 * S0 (2026-07-14): auth login stderr prints
 *   https://agent.qq.com/page/oauth?oauth_type=device&user_code=uc_...
 * auth status JSON: { ok, data:{ logged_in, status, ... } }; +me exit 3 when unauthorized.
 * npm binary member: package/bin/agently-cli(.exe)
 */
const AGENTLY_CLI_VERSION = "1.0.9";
const AGENTLY_CLI_ARCHIVE_MAX_BYTES = 40 * 1024 * 1024;
const AGENTLY_NPM_REGISTRY = "https://registry.npmjs.org";

function qqmailInstallDir(version = AGENTLY_CLI_VERSION): string {
  return configPath("connectors", "qqmail", version);
}

function qqmailBinaryName(): string {
  return process.platform === "win32" ? "agently-cli.exe" : "agently-cli";
}

function qqmailSkillDir(): string {
  return configPath("skills", "near-connectors", "qqmail");
}

function persistQqmailConnectorStatus(connected: boolean, account?: string): void {
  const parentDir = path.dirname(nativeConnectorStatusPath());
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  if (
    fs.existsSync(nativeConnectorStatusPath()) &&
    fs.lstatSync(nativeConnectorStatusPath()).isSymbolicLink()
  ) {
    throw new Error("原生连接器状态文件不能是符号链接");
  }
  let current: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(nativeConnectorStatusPath(), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      current = parsed as Record<string, unknown>;
    }
  } catch {
    current = {};
  }
  const connectors =
    current.connectors &&
    typeof current.connectors === "object" &&
    !Array.isArray(current.connectors)
      ? (current.connectors as Record<string, unknown>)
      : {};
  const next = {
    ...current,
    version: 1,
    connectors: {
      ...connectors,
      qqmail: {
        connected,
        ...(account ? { account } : {}),
        capability: "skill",
        skill_name: "qqmail",
        updated_at: new Date().toISOString(),
      },
    },
  };
  const tempPath = `${nativeConnectorStatusPath()}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, nativeConnectorStatusPath());
}

function tryPersistQqmailConnectorStatus(connected: boolean, account?: string): void {
  try {
    persistQqmailConnectorStatus(connected, account);
  } catch (error) {
    console.warn("[native-connectors] failed to persist QQ Mail status:", String(error));
  }
}

function resolveSystemAgentlyCliPath(): string | null {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || "";
    if (appData) {
      candidates.push(path.join(appData, "npm", "agently-cli.cmd"));
      candidates.push(path.join(appData, "npm", "agently-cli.exe"));
    }
  } else {
    candidates.push(
      "/opt/homebrew/bin/agently-cli",
      "/usr/local/bin/agently-cli",
      "/usr/bin/agently-cli",
      path.join(os.homedir(), ".npm-global", "bin", "agently-cli"),
    );
  }
  try {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const found = execFileSync(whichCmd, ["agently-cli"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
      env: process.env,
    })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (found) candidates.unshift(found);
  } catch {
    // PATH lookup is best-effort
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

async function resolveInstalledAgentlyCliBinaryPath(): Promise<string | null> {
  const binaryPath = path.join(qqmailInstallDir(), "bin", qqmailBinaryName());
  try {
    if (!fs.existsSync(binaryPath)) return null;
    const stat = fs.lstatSync(binaryPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    if (
      qqmailBinaryValidationCache &&
      qqmailBinaryValidationCache.path === binaryPath &&
      qqmailBinaryValidationCache.size === stat.size &&
      qqmailBinaryValidationCache.mtimeMs === stat.mtimeMs
    ) {
      return qqmailBinaryValidationCache.valid ? binaryPath : null;
    }
    await new Promise<void>((resolve, reject) => {
      execFile(
        binaryPath,
        ["--help"],
        { timeout: 8000, maxBuffer: 1024 * 1024, env: { ...process.env, NO_COLOR: "1" } },
        (error) => {
          if (error) reject(error);
          else resolve();
        },
      );
    });
    qqmailBinaryValidationCache = {
      path: binaryPath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      valid: true,
    };
    return binaryPath;
  } catch {
    qqmailBinaryValidationCache = {
      path: binaryPath,
      size: 0,
      mtimeMs: 0,
      valid: false,
    };
    return null;
  }
}

async function resolveAgentlyCliBinaryPath(): Promise<string | null> {
  return resolveSystemAgentlyCliPath() || (await resolveInstalledAgentlyCliBinaryPath());
}

async function installAgentlyCliBinary(): Promise<string> {
  const installed = await resolveInstalledAgentlyCliBinaryPath();
  if (installed) return installed;
  sendQqmailProgress("installing");
  const pkgName = qqmailNpmPlatformPackage(process.platform, process.arch);
  if (!pkgName) throw new Error("当前平台暂不支持 Agent Mail 连接器");
  const parentDir = path.dirname(qqmailInstallDir());
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  const partialDir = path.join(parentDir, `.partial-${crypto.randomUUID()}`);
  const archivePath = path.join(parentDir, `.download-${crypto.randomUUID()}.tgz`);
  try {
    const metaResponse = await proxyAwareFetch(
      `${AGENTLY_NPM_REGISTRY}/${pkgName.replace("/", "%2F")}`,
      { signal: AbortSignal.timeout(30000) },
    );
    if (!metaResponse.ok) {
      throw new Error(`读取 Agent Mail CLI 包元数据失败：HTTP ${metaResponse.status}`);
    }
    const meta = (await metaResponse.json()) as {
      "dist-tags"?: { latest?: string };
      versions?: Record<string, { dist?: { tarball?: string; integrity?: string } }>;
    };
    let version = AGENTLY_CLI_VERSION;
    let dist = meta.versions?.[version]?.dist;
    if (!dist?.tarball || !dist.integrity) {
      const latest = meta.versions?.[meta["dist-tags"]?.latest || ""]?.dist;
      const latestTag = meta["dist-tags"]?.latest;
      if (!latestTag || !latest?.tarball || !latest.integrity) {
        throw new Error("Agent Mail CLI 包元数据缺少 tarball/integrity");
      }
      version = latestTag;
      dist = latest;
      console.warn(
        `[native-connectors] agently-cli pinned ${AGENTLY_CLI_VERSION} missing; using ${version}`,
      );
    }
    const response = await proxyAwareFetch(dist.tarball!, {
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) throw new Error(`下载 Agent Mail CLI 失败：HTTP ${response.status}`);
    const declaredSize = Number(response.headers.get("content-length") || "0");
    if (declaredSize > AGENTLY_CLI_ARCHIVE_MAX_BYTES) {
      throw new Error("Agent Mail CLI 下载包超过安全限制");
    }
    const archive = Buffer.from(
      await readBodyWithLimit(response.body, AGENTLY_CLI_ARCHIVE_MAX_BYTES),
    );
    if (archive.length === 0 || archive.length > AGENTLY_CLI_ARCHIVE_MAX_BYTES) {
      throw new Error("Agent Mail CLI 下载包大小异常");
    }
    if (!verifyNpmSriIntegrity(archive, dist.integrity!)) {
      throw new Error("Agent Mail CLI 完整性校验失败");
    }
    fs.mkdirSync(partialDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(archivePath, archive, { mode: 0o600 });
    const binaryMember = `package/bin/${qqmailBinaryName()}`;
    await extractTar({
      file: archivePath,
      cwd: partialDir,
      filter: (memberPath) =>
        memberPath === binaryMember ||
        memberPath === "package/bin/agently-cli" ||
        memberPath === "package/bin/agently-cli.exe" ||
        memberPath.endsWith("/LICENSE"),
    });
    const extractedBinary = path.join(partialDir, binaryMember);
    if (!fs.existsSync(extractedBinary)) {
      throw new Error("Agent Mail CLI 运行文件提取失败");
    }
    const stat = fs.lstatSync(extractedBinary);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Agent Mail CLI 运行文件无效");
    if (process.platform !== "win32") fs.chmodSync(extractedBinary, 0o755);
    const stagedBinDir = path.join(partialDir, "bin");
    fs.mkdirSync(stagedBinDir, { recursive: true, mode: 0o700 });
    const stagedBinary = path.join(stagedBinDir, qqmailBinaryName());
    if (path.resolve(extractedBinary) !== path.resolve(stagedBinary)) {
      fs.renameSync(extractedBinary, stagedBinary);
    }
    const finalDir = qqmailInstallDir();
    if (fs.existsSync(finalDir)) fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(partialDir, finalDir);
    const result = await resolveInstalledAgentlyCliBinaryPath();
    if (!result) throw new Error("Agent Mail CLI 安装未完成");
    return result;
  } finally {
    fs.rmSync(archivePath, { force: true });
    fs.rmSync(partialDir, { recursive: true, force: true });
  }
}

async function ensureAgentlyCliBinaryInstalled(): Promise<string> {
  const existing = await resolveAgentlyCliBinaryPath();
  if (existing) return existing;
  if (qqmailInstallPromise) return await qqmailInstallPromise;
  qqmailInstallPromise = installAgentlyCliBinary().finally(() => {
    qqmailInstallPromise = null;
  });
  return await qqmailInstallPromise;
}

async function runAgentlyCliCommand(
  args: string[],
  timeoutMs = 15000,
  binaryPathOverride?: string,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const binaryPath = binaryPathOverride || (await resolveAgentlyCliBinaryPath());
  if (!binaryPath) throw new Error("Agent Mail CLI 尚未安装");
  return await new Promise((resolve) => {
    execFile(
      binaryPath,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          ...process.env,
          NO_COLOR: "1",
        },
      },
      (error, stdout, stderr) => {
        const execErr = error as (NodeJS.ErrnoException & { status?: number | null }) | null;
        const status =
          typeof execErr?.status === "number"
            ? execErr.status
            : typeof execErr?.code === "number"
              ? execErr.code
              : error
                ? 1
                : 0;
        resolve({
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          code: status,
        });
      },
    );
  });
}

function ensureQqmailSkill(binaryPath: string): void {
  const skillDir = qqmailSkillDir();
  const skillPath = path.join(skillDir, "SKILL.md");
  const markerPath = path.join(skillDir, ".near-managed");
  const directoryExists = fs.existsSync(skillDir);
  const markerExists = fs.existsSync(markerPath);
  assertManagedSkillDirectory(directoryExists, markerExists);
  const content = buildQqmailManagedSkill(binaryPath);
  if (!directoryExists) {
    const parentDir = path.dirname(skillDir);
    const partialDir = path.join(parentDir, `.qqmail.partial-${crypto.randomUUID()}`);
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    try {
      fs.mkdirSync(partialDir, { mode: 0o700 });
      fs.writeFileSync(path.join(partialDir, "SKILL.md"), content, {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.writeFileSync(path.join(partialDir, ".near-managed"), "managed by Near\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(partialDir, skillDir);
    } catch (error) {
      fs.rmSync(partialDir, { recursive: true, force: true });
      throw error;
    }
    return;
  }
  const tempPath = `${skillPath}.tmp`;
  fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tempPath, skillPath);
}

function removeQqmailSkill(): void {
  const skillDir = qqmailSkillDir();
  const markerPath = path.join(skillDir, ".near-managed");
  if (!fs.existsSync(markerPath)) return;
  fs.rmSync(skillDir, { recursive: true, force: true });
}

async function getQqmailStatus(): Promise<NativeConnectorStatusResult> {
  try {
    let binaryPath = await resolveAgentlyCliBinaryPath();
    const managedSkillMarker = path.join(qqmailSkillDir(), ".near-managed");
    if (!binaryPath && fs.existsSync(managedSkillMarker)) {
      binaryPath = await ensureAgentlyCliBinaryInstalled();
    }
    if (!binaryPath) {
      tryPersistQqmailConnectorStatus(false);
      return { ok: true, available: true, connected: false, label: "可用" };
    }
    const statusResult = await runAgentlyCliCommand(["auth", "status"], 10000, binaryPath);
    const combined = `${statusResult.stdout}\n${statusResult.stderr}`;
    const parsed = parseQqmailAuthStatus(combined);
    if (!parsed.connected) {
      removeQqmailSkill();
      tryPersistQqmailConnectorStatus(false);
      return {
        ok: true,
        available: true,
        connected: false,
        label: parsed.label || "可用",
        error: parsed.error,
      };
    }
    const meResult = await runAgentlyCliCommand(["+me"], 10000, binaryPath);
    const account =
      parseQqmailMeAccount(`${meResult.stdout}\n${meResult.stderr}`) || undefined;
    try {
      ensureQqmailSkill(binaryPath);
    } catch (error) {
      tryPersistQqmailConnectorStatus(false);
      return {
        ok: false,
        available: true,
        connected: false,
        label: "连接异常",
        error: error instanceof Error ? error.message : String(error),
      };
    }
    tryPersistQqmailConnectorStatus(true, account);
    return {
      ok: true,
      available: true,
      connected: true,
      label: "已连接",
      account,
    };
  } catch (error) {
    tryPersistQqmailConnectorStatus(false);
    return {
      ok: false,
      available: false,
      connected: false,
      label: "暂不可用",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

type QqmailProgressPhase =
  | "installing"
  | "opening_browser"
  | "waiting"
  | "success"
  | "disconnected"
  | "error";

function sendQqmailProgress(
  phase: QqmailProgressPhase,
  extra?: { authUrl?: string },
): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("native-connector-qqmail-progress", {
    phase,
    ...(extra?.authUrl ? { authUrl: extra.authUrl } : {}),
  });
}

function startQqmailLogin(): Promise<NativeConnectorStatusResult> {
  if (qqmailAuthBusy) {
    return Promise.resolve({
      ok: false,
      available: true,
      connected: false,
      label: "连接中",
      error: "Agent Mail 正在等待浏览器授权",
    });
  }
  qqmailAuthBusy = true;
  return new Promise((resolve) => {
    let opened = false;
    let output = "";
    let settled = false;
    let proc: ChildProcess | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const finish = async (result?: NativeConnectorStatusResult, terminate = false) => {
      if (settled) return;
      settled = true;
      cancelActiveQqmailLogin = null;
      if (timeout) clearTimeout(timeout);
      const currentProc = proc;
      if (terminate && currentProc && currentProc.exitCode === null) {
        await new Promise<void>((done) => {
          const fallback = setTimeout(done, 2000);
          currentProc.once("close", () => {
            clearTimeout(fallback);
            done();
          });
          try {
            currentProc.kill("SIGTERM");
          } catch {
            done();
          }
        });
      }
      if (proc && qqmailAuthProcess === proc) qqmailAuthProcess = null;
      qqmailAuthBusy = false;
      const status = result ?? (await getQqmailStatus());
      if (status.error === "已取消") {
        sendQqmailProgress("disconnected");
      } else {
        sendQqmailProgress(status.connected ? "success" : "error");
      }
      resolve(status);
    };
    cancelActiveQqmailLogin = (reason) => {
      void finish(
        {
          ok: false,
          available: true,
          connected: false,
          label: "可用",
          error: reason || "已取消",
        },
        true,
      );
    };
    const consume = (chunk: Buffer) => {
      output = `${output}${chunk.toString("utf8")}`.slice(-32768);
      const authUrl = extractQqmailAuthUrl(output);
      if (!opened && authUrl) {
        opened = true;
        sendQqmailProgress("opening_browser", { authUrl });
        void shell
          .openExternal(authUrl)
          .then(() => sendQqmailProgress("waiting", { authUrl }))
          .catch(() =>
            finish(
              {
                ok: false,
                available: true,
                connected: false,
                label: "连接失败",
                error: "无法打开 Agent Mail 授权页面",
              },
              true,
            ),
          );
      }
    };
    void ensureAgentlyCliBinaryInstalled()
      .then((binaryPath) => {
        if (settled) return;
        proc = spawn(binaryPath, ["auth", "login"], {
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            NO_COLOR: "1",
            // Prefer Near-controlled browser open.
            BROWSER: process.platform === "win32" ? "echo" : "/bin/true",
          },
        });
        qqmailAuthProcess = proc;
        timeout = setTimeout(() => {
          void finish(
            {
              ok: false,
              available: true,
              connected: false,
              label: "连接失败",
              error: "Agent Mail 授权已超时，请重试",
            },
            true,
          );
        }, 10 * 60 * 1000);
        proc.stdout?.on("data", consume);
        proc.stderr?.on("data", consume);
        proc.on("error", (error) => {
          void finish({
            ok: false,
            available: true,
            connected: false,
            label: "连接失败",
            error: error.message || String(error),
          });
        });
        proc.on("close", (code) => {
          if (settled) return;
          if (code === 0) {
            void getQqmailStatus().then((status) => {
              if (status.connected) {
                void finish(status);
              } else {
                void finish({
                  ok: false,
                  available: true,
                  connected: false,
                  label: "连接失败",
                  error: status.error || "授权完成但未检测到登录状态",
                });
              }
            });
            return;
          }
          // Official docs: do not retry on failure.
          void finish({
            ok: false,
            available: true,
            connected: false,
            label: "连接失败",
            error:
              code == null
                ? "Agent Mail 授权未完成"
                : `Agent Mail 授权失败（退出码 ${code}）`,
          });
        });
      })
      .catch((error) => {
        void finish({
          ok: false,
          available: true,
          connected: false,
          label: "连接失败",
          error: error instanceof Error ? error.message : String(error),
        });
      });
  });
}

async function configureTapdConnector(
  sessionId: string,
  accessToken: string,
): Promise<{ ok: boolean; error?: string }> {
  const token = accessToken.trim();
  if (!sessionId.trim()) return { ok: false, error: "请先打开一个会话" };
  if (!token || token.length > 4096) return { ok: false, error: "请填写有效的 TAPD Access Token" };
  try {
    const validationController = new AbortController();
    const validationTimeout = setTimeout(() => validationController.abort(), 15000);
    let validationResponse: Response;
    try {
      validationResponse = await proxyAwareFetch("https://api.tapd.cn/workspaces/projects", {
        headers: { Authorization: `Bearer ${token}` },
        signal: validationController.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        return { ok: false, error: "TAPD Token 校验超时，请检查网络后重试" };
      }
      throw error;
    } finally {
      clearTimeout(validationTimeout);
    }
    const validationPayload = await validationResponse.json().catch(() => null);
    if (!validationResponse.ok || !isTapdValidationSuccess(validationPayload)) {
      return { ok: false, error: "TAPD Token 校验失败，请确认令牌有效且具备项目访问权限" };
    }
    const rawResponse = await fetch(`${getStudioUrl()}/api/mcp/raw`, {
      headers: { "x-agx-desktop-token": getStudioToken() },
    });
    if (!rawResponse.ok && rawResponse.status !== 404) {
      return { ok: false, error: `读取 MCP 配置失败：HTTP ${rawResponse.status}` };
    }
    const rawResult = rawResponse.ok
      ? await rawResponse.json() as { text?: string }
      : { text: "{}" };
    const document = JSON.parse(rawResult.text || "{}") as Record<string, unknown>;
    const disconnectResponse = await fetch(`${getStudioUrl()}/api/mcp/disconnect`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-agx-desktop-token": getStudioToken(),
      },
      body: JSON.stringify({ session_id: sessionId.trim(), name: "tapd" }),
    });
    if (!disconnectResponse.ok) {
      return { ok: false, error: `更新 TAPD 前断开旧连接失败：HTTP ${disconnectResponse.status}` };
    }
    // tapd-mcp-server v2 ships no package "main"/"exports" (bin-only layout);
    // resolve its bin entry directly, falling back to the package entry on v1.
    const tapdBinPath = path.join(
      path.dirname(require.resolve("@xihe-lab/tapd-mcp-server/package.json")),
      "dist/bin/tapd-mcp-server.js",
    );
    const entrypoint = fs.existsSync(tapdBinPath)
      ? tapdBinPath
      : require.resolve("@xihe-lab/tapd-mcp-server");
    const nextDocument = mergeTapdMcpDocument(
      document,
      buildTapdMcpEntry(process.execPath, entrypoint, token),
    );
    const saveResponse = await fetch(`${getStudioUrl()}/api/mcp/raw`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "x-agx-desktop-token": getStudioToken(),
      },
      body: JSON.stringify({
        path: "~/.agenticx/mcp.json",
        text: `${JSON.stringify(nextDocument, null, 2)}\n`,
      }),
    });
    if (!saveResponse.ok) return { ok: false, error: `保存 MCP 配置失败：HTTP ${saveResponse.status}` };
    const connectResponse = await fetch(`${getStudioUrl()}/api/mcp/connect`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-agx-desktop-token": getStudioToken(),
      },
      body: JSON.stringify({ session_id: sessionId.trim(), name: "tapd" }),
    });
    if (!connectResponse.ok) {
      const body = await connectResponse.text().catch(() => "");
      return { ok: false, error: `TAPD MCP 连接失败：HTTP ${connectResponse.status} ${body.slice(0, 160)}` };
    }
    const result = await connectResponse.json() as { ok?: boolean; error?: string };
    return result.ok ? { ok: true } : { ok: false, error: result.error || "TAPD MCP 连接失败" };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// ── WeChat iLink Sidecar ──────────────────────────────────────────

function getWechatSidecarPath(): string {
  if (app.isPackaged) {
    // electron-builder: mac/win extraResources map bundled-backend/... -> resources/backend/
    const backendExe = path.join(process.resourcesPath, "backend", "agx-wechat-sidecar.exe");
    if (fs.existsSync(backendExe)) return backendExe;
    const backendPath = path.join(process.resourcesPath, "backend", "agx-wechat-sidecar");
    if (fs.existsSync(backendPath)) return backendPath;
    const resExe = path.join(process.resourcesPath, "agx-wechat-sidecar.exe");
    if (fs.existsSync(resExe)) return resExe;
    const resPath = path.join(process.resourcesPath, "agx-wechat-sidecar");
    if (fs.existsSync(resPath)) return resPath;
    const arch = process.arch === "x64" ? "x64" : "arm64";
    const bundledExe = path.join(process.resourcesPath, "bundled-backend", arch, "agx-wechat-sidecar.exe");
    if (fs.existsSync(bundledExe)) return bundledExe;
    const bundled = path.join(process.resourcesPath, "bundled-backend", arch, "agx-wechat-sidecar");
    if (fs.existsSync(bundled)) return bundled;
    return process.platform === "win32" ? backendExe : backendPath;
  }
  const sidecarDir = path.join(__dirname, "..", "..", "packaging", "wechat-sidecar");
  const devExe = path.join(sidecarDir, "agx-wechat-sidecar.exe");
  if (fs.existsSync(devExe)) return devExe;
  const devPath = path.join(sidecarDir, "agx-wechat-sidecar");
  if (fs.existsSync(devPath)) return devPath;
  return process.platform === "win32" ? "agx-wechat-sidecar.exe" : "agx-wechat-sidecar";
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

let wechatRestartCount = 0;
const WECHAT_MAX_RESTARTS = 3;
let wechatHealthTimer: ReturnType<typeof setInterval> | null = null;

async function startWechatSidecar(): Promise<void> {
  if (wechatSidecarProcess && !wechatSidecarProcess.killed) return;
  const binaryPath = getWechatSidecarPath();
  if (!fs.existsSync(binaryPath)) {
    console.info("[wechat-sidecar] binary not found:", binaryPath);
    return;
  }
  try {
    const port = await findFreePort();
    const dataDir = getAgxHomeDir();
    const args = ["--port", String(port), "--data-dir", dataDir];
    // Minimal spawn context for diagnosing unknown runtime flags.
    console.info("[wechat-sidecar] spawn command", {
      binaryPath,
      args,
      nodeOptions: process.env.NODE_OPTIONS ?? "",
      electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? "",
    });
    wechatSidecarProcess = spawn(binaryPath, args, {
      cwd: os.homedir(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    wechatSidecarPort = port;
    wechatSidecarProcess.stdout?.on("data", (chunk: Buffer) => {
      const line = chunk.toString().trim();
      if (line) console.info("[wechat-sidecar]", line);
    });
    wechatSidecarProcess.stderr?.on("data", (chunk: Buffer) => {
      const line = chunk.toString().trim();
      if (line) console.warn("[wechat-sidecar:err]", line);
    });
    wechatSidecarProcess.on("exit", (code) => {
      if (!isQuitting) {
        console.info(`[wechat-sidecar] exited (code=${String(code)})`);
        if (wechatRestartCount < WECHAT_MAX_RESTARTS) {
          wechatRestartCount++;
          console.info(`[wechat-sidecar] auto-restart attempt ${wechatRestartCount}/${WECHAT_MAX_RESTARTS}`);
          setTimeout(() => void startWechatSidecar(), 2000);
        }
      }
      wechatSidecarProcess = null;
      wechatSidecarPort = 0;
    });
    wechatRestartCount = 0;
    startWechatHealthCheck();
    console.info("[wechat-sidecar] started on port", port);
  } catch (err) {
    console.error("[wechat-sidecar] start failed:", err);
  }
}

function stopWechatSidecar(): void {
  stopWechatHealthCheck();
  if (!wechatSidecarProcess) return;
  try { wechatSidecarProcess.kill("SIGTERM"); } catch { /* noop */ }
  wechatSidecarProcess = null;
  wechatSidecarPort = 0;
}

function startWechatHealthCheck(): void {
  stopWechatHealthCheck();
  wechatHealthTimer = setInterval(async () => {
    if (!wechatSidecarPort || !wechatSidecarProcess) return;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(`http://127.0.0.1:${wechatSidecarPort}/health`, { signal: controller.signal });
      clearTimeout(timeout);
      if (!resp.ok) throw new Error(`health check: ${resp.status}`);
    } catch {
      console.warn("[wechat-sidecar] health check failed");
    }
  }, 30_000);
}

function stopWechatHealthCheck(): void {
  if (wechatHealthTimer) {
    clearInterval(wechatHealthTimer);
    wechatHealthTimer = null;
  }
}

// ── Connector Runtime Sidecar（连接器网关·内置形态）──────────────
// 按需拉起的本地连接器网关：市场安装内置形态 / 连接管理时 ensure；
// runtime token 注入 mcp.json 供对话侧访问 /mcp，admin token 只留主进程
// 经代理 IPC 转发管理面调用；桌面退出时回收进程。

type ConnectorRuntimeEnsureResult =
  | { ok: true; port: number; runtimeToken: string }
  | { ok: false; error: "binary_not_found" | "health_timeout" | "start_failed" };

let connectorRuntimeProcess: ChildProcess | null = null;
let connectorRuntimePort = 0;
let connectorRuntimeRuntimeToken = "";
let connectorRuntimeAdminToken = "";
let connectorRuntimeRestartCount = 0;
const CONNECTOR_RUNTIME_MAX_RESTARTS = 3;
let connectorRuntimeHealthTimer: ReturnType<typeof setInterval> | null = null;
let connectorRuntimeStarting: Promise<ConnectorRuntimeEnsureResult> | null = null;
/** 复用了同机已在运行的实例（例如由 Python 后端拉起）：不持有子进程，退出时不回收。 */
let connectorRuntimeAdopted = false;

function connectorRuntimeDataDir(): string {
  return path.join(getAgxHomeDir(), "connector-runtime");
}

/** 读取 data-dir 下 0600 token 文件（与 master.key 同信任级；由网关在启动时落盘）。 */
function readConnectorRuntimeToken(dataDir: string, name: "runtime.token" | "admin.token"): string {
  try {
    return fs.readFileSync(path.join(dataDir, name), "utf8").trim();
  } catch {
    return "";
  }
}

/** sidecar.json：网关监听后写入 {pid, addr}；用于复用实例与沿用端口（mcp.json 里的 URL 保持稳定）。 */
function readConnectorRuntimeSidecarInfo(dataDir: string): { pid: number; port: number } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, "sidecar.json"), "utf8")) as {
      pid?: number;
      addr?: string;
    };
    const port = Number(String(raw.addr ?? "").split(":").pop());
    if (!Number.isInteger(port) || port <= 0) return null;
    return { pid: Number(raw.pid) || 0, port };
  } catch {
    return null;
  }
}

function isPidAlive(pid: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isLocalPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
  });
}

/**
 * 网关是 Go 进程，只认环境变量代理：把系统代理（如 Clash 127.0.0.1:7897）显式传给它，
 * 本地目标一律直连（NO_PROXY），代理不可达时网关自身回落直连——开/关代理都不受影响。
 */
async function connectorRuntimeProxyEnv(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const noProxy = new Set(
    String(env.NO_PROXY ?? env.no_proxy ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  for (const h of ["localhost", "127.0.0.1", "::1", ".local"]) noProxy.add(h);
  env.NO_PROXY = Array.from(noProxy).join(",");
  if (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy) return env;
  try {
    const rule = await session.defaultSession.resolveProxy("https://example.com");
    const m = /^(?:PROXY|HTTPS)\s+([^\s;]+)/i.exec(rule.trim());
    if (m) {
      const proxyUrl = rule.trim().toUpperCase().startsWith("HTTPS") ? `https://${m[1]}` : `http://${m[1]}`;
      env.HTTPS_PROXY = proxyUrl;
      env.HTTP_PROXY = proxyUrl;
    }
  } catch {
    /* no system proxy info: direct */
  }
  return env;
}

/** 复用已在运行的网关实例（Python 后端或上次桌面会话拉起）。 */
async function tryAdoptConnectorRuntime(dataDir: string): Promise<ConnectorRuntimeEnsureResult | null> {
  const info = readConnectorRuntimeSidecarInfo(dataDir);
  if (!info || !isPidAlive(info.pid)) return null;
  const runtimeToken = readConnectorRuntimeToken(dataDir, "runtime.token");
  const adminToken = readConnectorRuntimeToken(dataDir, "admin.token");
  if (!runtimeToken || !adminToken) return null;
  if (!(await waitForConnectorRuntimeHealth(info.port, 1_500))) return null;
  connectorRuntimePort = info.port;
  connectorRuntimeRuntimeToken = runtimeToken;
  connectorRuntimeAdminToken = adminToken;
  connectorRuntimeAdopted = true;
  console.info("[connector-runtime] adopted running instance on port", info.port);
  return { ok: true, port: info.port, runtimeToken };
}

/** 二进制位置：打包后在 resources/sidecar/（electron-builder extraResources），开发态用 stage 目录。 */
function getConnectorRuntimeBinaryPath(): string {
  const exe = process.platform === "win32" ? "connector-runtime.exe" : "connector-runtime";
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "sidecar", exe);
  }
  const archDir = process.platform === "win32" ? "win-amd64" : process.arch === "x64" ? "x64" : "arm64";
  // dist-electron/main.js → ../bundled-sidecar/<arch>/ （再多一层 .. 会落到仓库根，开发态找不到二进制）
  return path.join(__dirname, "..", "bundled-sidecar", archDir, exe);
}

async function ensureConnectorRuntime(): Promise<ConnectorRuntimeEnsureResult> {
  if (connectorRuntimeProcess && !connectorRuntimeProcess.killed && connectorRuntimePort) {
    return { ok: true, port: connectorRuntimePort, runtimeToken: connectorRuntimeRuntimeToken };
  }
  if (connectorRuntimeAdopted && connectorRuntimePort) {
    if (await waitForConnectorRuntimeHealth(connectorRuntimePort, 1_500)) {
      return { ok: true, port: connectorRuntimePort, runtimeToken: connectorRuntimeRuntimeToken };
    }
    connectorRuntimeAdopted = false;
    connectorRuntimePort = 0;
  }
  if (!connectorRuntimeStarting) {
    connectorRuntimeStarting = startConnectorRuntime().finally(() => {
      connectorRuntimeStarting = null;
    });
  }
  return connectorRuntimeStarting;
}

async function startConnectorRuntime(): Promise<ConnectorRuntimeEnsureResult> {
  const binaryPath = getConnectorRuntimeBinaryPath();
  if (!fs.existsSync(binaryPath)) {
    console.info("[connector-runtime] binary not found:", binaryPath);
    return { ok: false, error: "binary_not_found" };
  }
  try {
    const dataDir = connectorRuntimeDataDir();
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const adopted = await tryAdoptConnectorRuntime(dataDir);
    if (adopted) return adopted;
    // 沿用上次端口与 token：已写入 mcp.json 的网关条目跨重启保持可用。
    const prev = readConnectorRuntimeSidecarInfo(dataDir);
    const port = prev && (await isLocalPortFree(prev.port)) ? prev.port : await findFreePort();
    const runtimeToken =
      readConnectorRuntimeToken(dataDir, "runtime.token") || crypto.randomBytes(24).toString("hex");
    const adminToken =
      readConnectorRuntimeToken(dataDir, "admin.token") || crypto.randomBytes(24).toString("hex");
    const args = [
      "serve",
      "--addr", `127.0.0.1:${port}`,
      "--runtime-token", runtimeToken,
      "--admin-token", adminToken,
      "--data-dir", dataDir,
    ];
    console.info("[connector-runtime] spawn", { binaryPath, port });
    connectorRuntimeProcess = spawn(binaryPath, args, {
      cwd: os.homedir(),
      stdio: ["ignore", "pipe", "pipe"],
      env: await connectorRuntimeProxyEnv(),
    });
    connectorRuntimePort = port;
    connectorRuntimeRuntimeToken = runtimeToken;
    connectorRuntimeAdminToken = adminToken;
    connectorRuntimeProcess.stdout?.on("data", (chunk: Buffer) => {
      const line = chunk.toString().trim();
      if (line) console.info("[connector-runtime]", line);
    });
    connectorRuntimeProcess.stderr?.on("data", (chunk: Buffer) => {
      const line = chunk.toString().trim();
      if (line) console.warn("[connector-runtime:err]", line);
    });
    connectorRuntimeProcess.on("exit", (code) => {
      if (!isQuitting) {
        console.info(`[connector-runtime] exited (code=${String(code)})`);
        if (connectorRuntimeRestartCount < CONNECTOR_RUNTIME_MAX_RESTARTS) {
          connectorRuntimeRestartCount++;
          console.info(
            `[connector-runtime] auto-restart attempt ${connectorRuntimeRestartCount}/${CONNECTOR_RUNTIME_MAX_RESTARTS}`,
          );
          setTimeout(() => void ensureConnectorRuntime(), 2000);
        }
      }
      connectorRuntimeProcess = null;
      connectorRuntimePort = 0;
      connectorRuntimeRuntimeToken = "";
      connectorRuntimeAdminToken = "";
    });
    // 等待 /healthz 就绪再放行（安装流程要立即写入可用的 mcp.json）。
    const ready = await waitForConnectorRuntimeHealth(port, 10_000);
    if (!ready) {
      stopConnectorRuntime();
      return { ok: false, error: "health_timeout" };
    }
    startConnectorRuntimeHealthCheck();
    connectorRuntimeRestartCount = 0;
    console.info("[connector-runtime] started on port", port);
    return { ok: true, port, runtimeToken };
  } catch (err) {
    console.error("[connector-runtime] start failed:", err);
    return { ok: false, error: "start_failed" };
  }
}

async function waitForConnectorRuntimeHealth(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1500);
      const resp = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: controller.signal });
      clearTimeout(timeout);
      if (resp.ok) return true;
    } catch { /* not ready yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function startConnectorRuntimeHealthCheck(): void {
  stopConnectorRuntimeHealthCheck();
  connectorRuntimeHealthTimer = setInterval(async () => {
    if (!connectorRuntimePort || !connectorRuntimeProcess) return;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(`http://127.0.0.1:${connectorRuntimePort}/healthz`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!resp.ok) throw new Error(`health check: ${resp.status}`);
    } catch {
      console.warn("[connector-runtime] health check failed");
    }
  }, 30_000);
}

function stopConnectorRuntimeHealthCheck(): void {
  if (connectorRuntimeHealthTimer) {
    clearInterval(connectorRuntimeHealthTimer);
    connectorRuntimeHealthTimer = null;
  }
}

function stopConnectorRuntime(): void {
  stopConnectorRuntimeHealthCheck();
  connectorRuntimeAdopted = false;
  if (!connectorRuntimeProcess) return;
  try { connectorRuntimeProcess.kill("SIGTERM"); } catch { /* noop */ }
  connectorRuntimeProcess = null;
  connectorRuntimePort = 0;
  connectorRuntimeRuntimeToken = "";
  connectorRuntimeAdminToken = "";
}

type ConnectorRuntimeAdminResult = {
  ok: boolean;
  status: number;
  body?: unknown;
  error?: string;
};

/** 管理面代理：admin token 只驻留主进程，渲染层只发 method/path/body。 */
async function connectorRuntimeAdmin(req: {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
}): Promise<ConnectorRuntimeAdminResult> {
  const ensure = await ensureConnectorRuntime();
  if (!ensure.ok) return { ok: false, status: 0, error: ensure.error };
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    const resp = await fetch(`http://127.0.0.1:${connectorRuntimePort}${req.path}`, {
      method: req.method,
      headers: {
        Authorization: `Bearer ${connectorRuntimeAdminToken}`,
        ...(req.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const text = await resp.text();
    let body: unknown = text;
    try { body = text ? JSON.parse(text) : null; } catch { /* keep raw text */ }
    return { ok: resp.ok, status: resp.status, body };
  } catch {
    return { ok: false, status: 0, error: "request_failed" };
  }
}

type PtyTerminalSession = {
  kind: "pty";
  pty: import("node-pty").IPty;
  wc: Electron.WebContents;
};

type BridgeTerminalSession = {
  kind: "bridge";
  wc: Electron.WebContents;
  baseUrl: string;
  token: string;
  sessionId: string;
  abort: AbortController;
};

type TerminalSession = PtyTerminalSession | BridgeTerminalSession;

const terminalSessions = new Map<string, TerminalSession>();

/**
 * node-pty's Unix spawn path execs `prebuilds/<plat>-<arch>/spawn-helper`.
 * Some npm/mirror extracts drop the execute bit (mode 644), which surfaces as
 * `Error: posix_spawnp failed` even though `/bin/zsh` itself is fine.
 */
function ensureNodePtySpawnHelperExecutable(): void {
  if (process.platform === "win32") return;
  const platArch = `${process.platform}-${process.arch}`;
  const candidates = [
    path.join(__dirname, "..", "node_modules", "node-pty", "prebuilds", platArch, "spawn-helper"),
    path.join(process.cwd(), "node_modules", "node-pty", "prebuilds", platArch, "spawn-helper"),
    path.join(__dirname, "..", "node_modules", "node-pty", "build", "Release", "spawn-helper"),
    path.join(process.cwd(), "node_modules", "node-pty", "build", "Release", "spawn-helper"),
  ];
  for (const helper of candidates) {
    try {
      if (!fs.existsSync(helper)) continue;
      const st = fs.statSync(helper);
      if ((st.mode & 0o111) !== 0) return;
      fs.chmodSync(helper, st.mode | 0o755);
      console.warn("[terminal] restored execute bit on node-pty spawn-helper:", helper);
      return;
    } catch (err) {
      console.warn("[terminal] failed to chmod node-pty spawn-helper:", helper, err);
    }
  }
}

function requireNodePty(): typeof import("node-pty") | null {
  try {
    ensureNodePtySpawnHelperExecutable();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("node-pty") as typeof import("node-pty");
  } catch (err) {
    console.error("[terminal] failed to load node-pty:", err);
    return null;
  }
}

function killTerminalSession(id: string): void {
  const sess = terminalSessions.get(id);
  if (!sess) return;
  unregisterShellTabPtyForSession(id);
  terminalSessions.delete(id);
  if (sess.kind === "bridge") {
    try {
      sess.abort.abort();
    } catch {
      // noop
    }
    return;
  }
  try {
    sess.pty.kill();
  } catch {
    // noop
  }
}

function killAllTerminalSessions(): void {
  for (const id of [...terminalSessions.keys()]) {
    killTerminalSession(id);
  }
  shellTabPtyByTabId.clear();
}

/** Escape minimal HTML for inline error pages (load failures). */
function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseHttpUrl(value: string): URL | null {
  try {
    const u = new URL(value);
    if (u.protocol === "http:" || u.protocol === "https:") return u;
    return null;
  } catch {
    return null;
  }
}

function shouldOpenInExternalBrowser(targetUrl: string, appUrl: string): boolean {
  const target = parseHttpUrl(targetUrl);
  if (!target) return false;
  const appParsed = parseHttpUrl(appUrl);
  if (!appParsed) return true;
  return target.origin !== appParsed.origin;
}

/** Prefer WorkPanel in-app browser over system Chrome for http(s) navigations. */
function shouldRouteToInAppBrowser(targetUrl: string, appUrl: string): boolean {
  return shouldOpenInExternalBrowser(targetUrl, appUrl);
}

/**
 * WorkPanel remote browser uses <webview> (not iframe) so sites with
 * X-Frame-Options / CSP frame-ancestors still load. Guest window.open /
 * target=_blank stays inside the same webview instead of system Chrome.
 *
 * Electron also asks the `openExternal` permission for those navigations and,
 * if granted, opens the OS browser (often twice). Deny it for this partition.
 */
function denyWebviewOpenExternal(partition: string): void {
  const browserSession = session.fromPartition(partition);
  browserSession.setPermissionCheckHandler((_wc, permission) => {
    if (permission === "openExternal") return false;
    return true;
  });
  browserSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === "openExternal") {
      callback(false);
      return;
    }
    callback(true);
  });
}

app.on("web-contents-created", (_event, contents) => {
  if (contents.getType() !== "webview") return;
  denyWebviewOpenExternal("persist:near-workpanel-browser");
  contents.setWindowOpenHandler(({ url }) => {
    if (!parseHttpUrl(url)) return { action: "deny" };
    // Single navigation path: tell renderer to update the WorkPanel tab + loadURL
    // once. Calling contents.loadURL here races redirects and floods
    // GUEST_VIEW_MANAGER_CALL / ERR_ABORTED in the console.
    const host = contents.hostWebContents;
    if (host && !host.isDestroyed()) {
      host.send("in-app-browser-open", url);
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("in-app-browser-open", url);
    }
    return { action: "deny" };
  });
});

function createWindow(): void {
  // Idempotent guard: `whenReady.then` awaits `startStudioServe()` /
  // `waitServeReady()` for ~5s on cold start. During that await the macOS
  // `activate` event can fire first (initial Dock/Finder activation) and
  // hit our `app.on("activate")` handler, which sees `mainWindow === null`
  // and calls `createWindow()` — spawning window A. When the whenReady
  // awaits later resolve, the whenReady callback calls `createWindow()`
  // again, which used to unconditionally `new BrowserWindow(...)` and
  // overwrite the `mainWindow` pointer, leaving window A orphaned but
  // still visible. That's the "two Near windows on DMG launch" bug.
  // Bail out early when a live main window already exists.
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (startHidden) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  mainWindowReadyToShow = false;
  mainWindowRevealPending = false;
  const vibrancyEnabled = process.env.AGX_ENABLE_VIBRANCY === "1";
  const devPort = process.env.AGX_DEV_PORT || "5713";
  const devUrl =
    process.env.VITE_DEV_SERVER_URL ?? `http://localhost:${devPort}`;
  const appEntryUrl = app.isPackaged
    ? `file://${path.join(__dirname, "..", "dist", "index.html")}`
    : devUrl;
  const savedBounds = loadLayoutData().mainWindow ?? {};
  // Reject bounds that fell outside all displays (e.g. the external monitor
  // that held the window last time was unplugged). We can't use
  // screen.getAllDisplays() before app.whenReady on some platforms, so we
  // simply clamp obviously-bad coordinates; the OS otherwise handles clipping.
  const boundsOverride: {
    x?: number;
    y?: number;
    width: number;
    height: number;
  } = {
    width:
      typeof savedBounds.width === "number" && savedBounds.width >= 680
        ? Math.floor(savedBounds.width)
        : 900,
    height:
      typeof savedBounds.height === "number" && savedBounds.height >= 480
        ? Math.floor(savedBounds.height)
        : 700,
  };
  if (
    typeof savedBounds.x === "number" &&
    typeof savedBounds.y === "number" &&
    Number.isFinite(savedBounds.x) &&
    Number.isFinite(savedBounds.y) &&
    savedBounds.x > -20000 &&
    savedBounds.y > -20000 &&
    savedBounds.x < 20000 &&
    savedBounds.y < 20000
  ) {
    boundsOverride.x = Math.floor(savedBounds.x);
    boundsOverride.y = Math.floor(savedBounds.y);
  }
  if (typeof boundsOverride.x === "number" && typeof boundsOverride.y === "number") {
    const candidate = {
      x: boundsOverride.x,
      y: boundsOverride.y,
      width: boundsOverride.width,
      height: boundsOverride.height,
    };
    const minVisibleWidth = 120;
    const minVisibleHeight = 80;
    const hasVisibleIntersection = screen.getAllDisplays().some((display) => {
      const area = display.workArea;
      const overlapWidth = Math.max(
        0,
        Math.min(candidate.x + candidate.width, area.x + area.width) - Math.max(candidate.x, area.x),
      );
      const overlapHeight = Math.max(
        0,
        Math.min(candidate.y + candidate.height, area.y + area.height) - Math.max(candidate.y, area.y),
      );
      return overlapWidth >= minVisibleWidth && overlapHeight >= minVisibleHeight;
    });
    if (!hasVisibleIntersection) {
      const primaryArea = screen.getPrimaryDisplay().workArea;
      boundsOverride.x = Math.round(primaryArea.x + (primaryArea.width - boundsOverride.width) / 2);
      boundsOverride.y = Math.round(primaryArea.y + Math.max(20, (primaryArea.height - boundsOverride.height) / 6));
    }
  }
  const transparentMainWindow = process.platform !== "win32";
  const mainWindowBackgroundColor = transparentMainWindow ? "#00000000" : "#14141c";
  mainWindow = new BrowserWindow({
    ...boundsOverride,
    title: DESKTOP_DISPLAY_NAME,
    minWidth: 680,
    minHeight: 480,
    show: false,
    alwaysOnTop: false,
    skipTaskbar: false,
    transparent: transparentMainWindow,
    autoHideMenuBar: true,
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 14, y: 14 },
        }
      : process.platform === "win32"
        ? {
            titleBarStyle: "hidden" as const,
            titleBarOverlay: winTitleBarOverlayForTheme("dark"),
          }
        : {}),
    ...(vibrancyEnabled ? { vibrancy: "under-window" as const, visualEffectState: "followWindow" as const } : {}),
    backgroundColor: mainWindowBackgroundColor,
    roundedCorners: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      // WorkPanel in-app browser (baidu etc. block iframes via X-Frame-Options).
      webviewTag: true,
      additionalArguments: [
        `--agx-backend-scope=${encodeURIComponent(getInjectedBackendScope())}`,
        `--agx-connection-mode=${getInjectedConnectionMode()}`,
      ],
    }
  });
  if (savedBounds.isMaximized) {
    mainWindow.maximize();
  }

  // Debounced bounds persistence. Resize/move fire at very high frequency
  // on drag; collapsing to 400ms reduces JSON rewrites during a single drag.
  let boundsSaveTimer: NodeJS.Timeout | null = null;
  const scheduleBoundsSave = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    // Focus mode forces a tiny capsule size; never persist that to disk —
    // otherwise the next cold start would launch as a tiny 560x120 window.
    if (focusModeActive) return;
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(() => {
      boundsSaveTimer = null;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const isMax = mainWindow.isMaximized();
      // When maximized, getBounds() returns the maximized (screen-filling)
      // size. Use getNormalBounds() so the "restored" size survives a cycle.
      const normal = mainWindow.getNormalBounds();
      saveLayoutData({
        mainWindow: {
          x: normal.x,
          y: normal.y,
          width: normal.width,
          height: normal.height,
          isMaximized: isMax,
        },
      });
    }, 400);
  };
  mainWindow.on("move", scheduleBoundsSave);
  mainWindow.on("resize", scheduleBoundsSave);
  mainWindow.on("maximize", scheduleBoundsSave);
  mainWindow.on("unmaximize", scheduleBoundsSave);
  updateSplashStage("loading-ui");

  const tryRouteToInAppBrowser = (targetUrl: string): boolean => {
    if (!shouldRouteToInAppBrowser(targetUrl, appEntryUrl)) return false;
    // Deny popup / top-level nav and let WorkPanel navigate the current browser tab.
    // Chat/settings still open system browser via explicit `open-external` IPC.
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("in-app-browser-open", targetUrl);
    }
    return true;
  };
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (tryRouteToInAppBrowser(url)) return { action: "deny" };
    return { action: "allow" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!tryRouteToInAppBrowser(url)) return;
    event.preventDefault();
  });
  mainWindow.once("ready-to-show", () => {
    mainWindowReadyToShow = true;
    if (mainWindowRevealPending) {
      showMainWindowSafely();
    }
  });
  mainWindow.webContents.once("did-finish-load", () => {
    onMainWindowDidFinishLoad();
  });
  if (app.isPackaged) {
    const indexPath = path.join(__dirname, "..", "dist", "index.html");
    void mainWindow.loadFile(indexPath).catch((err) => {
      const detail = escapeHtmlText(String(err));
      void mainWindow
        ?.loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent(
            `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font-family:SF Pro Text,PingFang SC,sans-serif;background:#14141c;color:rgba(255,255,255,.7);padding:1.5rem;box-sizing:border-box;-webkit-app-region:drag"><div style="text-align:center;max-width:36rem"><h3 style="margin:0">无法加载 ${DESKTOP_DISPLAY_NAME} 界面</h3><p style="margin-top:.75rem;font-size:.85rem;opacity:.85;white-space:pre-wrap;word-break:break-all">${detail}</p><p style="margin-top:.5rem;font-size:.8rem;opacity:.6">请重新安装应用或从源码构建。</p></div></body></html>`
          )}`
        )
        .then(() => {
          void revealMainWindowAfterSplash({ fade: false });
        });
    });
  } else {
    const swallow = (_err: unknown) => {
      // Window may be destroyed mid-load when user picks "退出" from the
      // startup dialog; ignore those rejections rather than crashing.
    };
    void mainWindow.loadURL(devUrl).catch(() => {
      const distFallback = path.join(__dirname, "..", "dist", "index.html");
      if (fs.existsSync(distFallback)) {
        void mainWindow?.loadFile(distFallback).catch(() => {
          void mainWindow
            ?.loadURL(
              `data:text/html;charset=utf-8,${encodeURIComponent(
                `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font-family:SF Pro Text,PingFang SC,sans-serif;background:#14141c;color:rgba(255,255,255,.7);-webkit-app-region:drag"><div style="text-align:center"><h3 style="margin:0">无法连接到开发服务器</h3><p style="margin-top:.5rem;font-size:.85rem;opacity:.6">请确保已运行 <code>npm run dev</code></p></div></body></html>`
              )}`
            )
            .then(() => {
              void revealMainWindowAfterSplash({ fade: false });
            })
            .catch(swallow);
        });
      } else {
        void mainWindow
          ?.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(
            `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font-family:SF Pro Text,PingFang SC,sans-serif;background:#14141c;color:rgba(255,255,255,.7);-webkit-app-region:drag"><div style="text-align:center"><h3 style="margin:0">无法连接到开发服务器</h3><p style="margin-top:.5rem;font-size:.85rem;opacity:.6">请确保已运行 <code>npm run dev</code></p></div></body></html>`
          )}`)
          .then(() => {
            void revealMainWindowAfterSplash({ fade: false });
          })
          .catch(swallow);
      }
    });
  }
  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  if (typeof startNearBrowserBridge === "function") {
    startNearBrowserBridge(() => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null), {
      // SP5: inject_context dispatch target — the same studio URL/token every
      // other main-process studio call uses; read per request.
      injectContextStudio: { url: getStudioUrl, token: getStudioToken },
      // SP7b: copilot_chat dispatch target — same studio getters as inject.
      copilotChatStudio: { url: getStudioUrl, token: getStudioToken },
    });
  } else {
    console.error("[main] startNearBrowserBridge missing; browser bridge skipped");
  }
  // SP6: keep the Chrome/Edge NM host registration in sync with the running
  // app (idempotent overwrite; dev = repo shim + system node, installed =
  // bundled shim + ELECTRON_RUN_AS_NODE). Matches scripts/install-extension-dev.sh
  // output so the two paths never fight over the same files.
  try {
    installNmHost({ mode: app.isPackaged ? "installed" : "dev" });
  } catch (err) {
    console.warn("[main] NM host install failed (browser extension channel stays unregistered):", err);
  }
}

function trayLabels(locale?: AppLocale): { toggleWindow: string; settings: string; quit: string } {
  const en = resolveMenuLocale(locale) === "en";
  return {
    toggleWindow: en ? "Show/Hide Window" : "打开/隐藏窗口",
    settings: en ? "Settings" : "设置",
    quit: en ? "Quit" : "退出",
  };
}

function applyTrayMenu(locale?: AppLocale): void {
  if (!tray) return;
  const labels = trayLabels(locale);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: labels.toggleWindow,
        click: () => {
          if (!mainWindow) return;
          if (mainWindow.isVisible()) {
            mainWindow.hide();
          } else {
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      { label: labels.settings, click: () => mainWindow?.webContents.send("open-settings") },
      { type: "separator" },
      { label: labels.quit, click: () => app.quit() },
    ]),
  );
}

function createTray(): void {
  const isMac = process.platform === "darwin";
  const isWin = process.platform === "win32";
  const iconName = isMac ? "trayTemplate.png" : (isWin ? "icon.ico" : "icon.png");
  const iconPath =
    process.env.NODE_ENV === "development"
      ? path.resolve(process.cwd(), "assets", iconName)
      : path.join(process.resourcesPath, "assets", iconName);
  if (!fs.existsSync(iconPath)) {
    return;
  }
  const icon = nativeImage.createFromPath(iconPath);
  if (process.platform === "darwin") {
    icon.setTemplateImage(true);
  }
  tray = new Tray(icon);
  applyTrayMenu();
  tray.on("click", () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
  tray.setToolTip(DESKTOP_DISPLAY_NAME);
}

/**
 * Register IPC handlers that must be available before agx serve starts.
 * The renderer may invoke these immediately on load (before the backend is ready),
 * so they need to be registered as early as possible in app.whenReady().
 */
function registerEarlyIpc(): void {
  registerCuaIpcHandlers();
  registerChromeCookieImportIpc();
  ipcMain.handle("notify-task-complete", async (_event, raw: unknown) => {
    const parsed = parseTaskCompleteNotifyPayload(raw);
    if (!parsed.ok) return parsed;
    const cfg = loadAutomationConfigFromAgx(loadAgxConfig());
    const osFocused = BrowserWindow.getFocusedWindow() != null;
    const windowActive = osFocused && !parsed.showBanner;
    const showBanner = resolveTaskCompleteBanner({
      desktopNotify: cfg.desktop_notify,
      windowActive,
    });
    const playSound = parsed.playSound;
    if (!showBanner && !playSound) return { ok: true, skipped: true };
    const delivery = planTaskCompleteDelivery({ showBanner, playSound });
    const via = resolveBannerTransport({
      notificationSupported: Notification.isSupported(),
      platform: process.platform,
    });
    console.warn("[desktop-notify] deliver", {
      showBanner,
      playSound,
      osFocused,
      rendererWantsBanner: parsed.showBanner,
      via,
    });
    if (delivery.useNotification) {
      try {
        if (via === "osascript") {
          showOsascriptNotification(execFile, parsed.title, parsed.body);
        } else if (via === "electron") {
          deliverTaskCompleteNotification({
            NotificationCtor: Notification,
            payload: parsed,
            silent: delivery.notificationSilent,
            onClick: () => {
              showMainWindowSafely();
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send("desktop-notify:activate", {
                  paneId: parsed.paneId,
                  sessionId: parsed.sessionId,
                });
              }
            },
          });
        }
      } catch (err) {
        console.warn("[desktop-notify] notification failed:", err);
        return { ok: false, error: String(err) };
      }
    }
    if (delivery.playStandaloneSound) {
      playCompletionSound(execFile, process.platform);
    }
    return { ok: true };
  });
  ipcMain.handle("open-external", async (_event, url: unknown) => {
    const href = String(url ?? "").trim();
    if (!/^https?:\/\//i.test(href)) {
      return { ok: false, error: "Only http(s) URLs are allowed" };
    }
    await shell.openExternal(href);
    return { ok: true };
  });

  ipcMain.handle("clipboard-write-png", async (_event, buffer: unknown) => {
    let nodeBuf: Buffer | null = null;
    if (Buffer.isBuffer(buffer)) {
      nodeBuf = buffer;
    } else if (buffer instanceof ArrayBuffer) {
      nodeBuf = Buffer.from(buffer);
    } else if (ArrayBuffer.isView(buffer)) {
      nodeBuf = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    }
    if (!nodeBuf || nodeBuf.length === 0) {
      return { ok: false, error: "invalid buffer" };
    }
    try {
      const image = nativeImage.createFromBuffer(nodeBuf);
      if (image.isEmpty()) {
        return { ok: false, error: "empty image" };
      }
      await clipboard.write([
        new ClipboardItem({ "image/png": new Blob([new Uint8Array(image.toPNG())]) }),
      ]);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  });

  ipcMain.handle("download-png-to-downloads", async (_event, payload: unknown) => {
    const p =
      payload && typeof payload === "object"
        ? (payload as { buffer?: unknown; defaultFileName?: unknown })
        : {};
    const defaultFileName = String(p.defaultFileName ?? "widget.png").trim() || "widget.png";

    let nodeBuf: Buffer | null = null;
    const buffer = p.buffer;
    if (Buffer.isBuffer(buffer)) {
      nodeBuf = buffer;
    } else if (buffer instanceof ArrayBuffer) {
      nodeBuf = Buffer.from(buffer);
    } else if (ArrayBuffer.isView(buffer)) {
      nodeBuf = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    }
    if (!nodeBuf || nodeBuf.length === 0) {
      return { ok: false, error: "invalid buffer" };
    }

    try {
      const downloadsDir = app.getPath("downloads");
      const parsed = path.parse(defaultFileName);
      const baseName = parsed.name || "widget";
      const ext = parsed.ext || ".png";
      let targetPath = path.join(downloadsDir, `${baseName}${ext}`);
      let suffix = 1;
      while (fs.existsSync(targetPath)) {
        targetPath = path.join(downloadsDir, `${baseName}-${suffix}${ext}`);
        suffix += 1;
      }
      fs.writeFileSync(targetPath, nodeBuf);
      return { ok: true, path: targetPath };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  });

  ipcMain.on("get-agx-home-dir-sync", (event) => {
    event.returnValue = getAgxHomeDir();
  });

  ipcMain.handle("get-agx-home-dir", async () => {
    const resolved = getAgxHomeDir();
    const envOverride = Boolean(
      String(process.env.AGX_HOME ?? "").trim() || String(process.env.AGENTICX_HOME ?? "").trim(),
    );
    return {
      ok: true,
      resolved,
      defaultDir: defaultAgenticxHomeDir(),
      envOverride,
      restartRequired: false,
    };
  });

  ipcMain.handle("pick-agx-home-dir", async () => {
    const focused = BrowserWindow.getFocusedWindow();
    const result = focused
      ? await dialog.showOpenDialog(focused, { properties: ["openDirectory", "createDirectory"] })
      : await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
    if (result.canceled || !result.filePaths?.[0]) {
      return { ok: false, cancelled: true };
    }
    return { ok: true, path: result.filePaths[0] };
  });

  ipcMain.handle("set-agx-home-dir", async (_event, rawPath: unknown) => {
    const text = String(rawPath ?? "").trim();
    if (!text) {
      return { ok: false, error: "empty_path" };
    }
    const applied = applyConfiguredDataDir(text);
    if (!applied.ok) {
      return { ok: false, error: applied.error };
    }
    try {
      mirrorNearDataDirInConfig(applied.resolved);
    } catch (error) {
      return { ok: false, error: String(error) };
    }
    return { ok: true, resolved: applied.resolved, restartRequired: true };
  });

  ipcMain.handle("get-api-base", async () => {
    if (!isRemoteMode()) {
      await waitForStudio(60_000);
    }
    return getStudioUrl();
  });
  ipcMain.handle("wait-for-studio", async (_event, timeoutMs?: number) => {
    const ms =
      typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : 60_000;
    const ok = await waitForStudio(ms);
    return { ok };
  });
  ipcMain.handle("enterprise-sync-capabilities", async () => scheduleEnterpriseCapabilitySync());
  const collabRoomWatchers = new Map<string, AbortController>();
  const collabRoomWatchSeq = new Map<string, number>();
  const abortCollabRoomWatch = (roomId: string) => {
    const ac = collabRoomWatchers.get(roomId);
    if (ac) {
      ac.abort();
      collabRoomWatchers.delete(roomId);
    }
  };
  const abortAllCollabRoomWatches = () => {
    for (const ac of collabRoomWatchers.values()) ac.abort();
    collabRoomWatchers.clear();
  };
  const resolveCollabRoomDeps = (): { baseUrl: string; token: string } | null => {
    const cfg = loadAgxConfig();
    if (!hasEnterprisePat(cfg)) return null;
    const baseUrl = normalizePortalBase(cfg.enterprise?.base_url);
    const token = String(cfg.enterprise?.token ?? "").trim();
    if (!baseUrl || !token) return null;
    return { baseUrl, token };
  };
  const toCollabRoomRendererEvent = (evt: { type: string; data: unknown }): { type: string; [k: string]: unknown } => {
    if (evt.data && typeof evt.data === "object" && !Array.isArray(evt.data)) {
      return { ...(evt.data as Record<string, unknown>), type: evt.type };
    }
    return { type: evt.type, data: evt.data };
  };
  const trackCollabRoomSeq = (roomId: string, event: { type: string; [k: string]: unknown }) => {
    let seq: number | undefined;
    if (event.type === "room_cursor" && typeof event.last_seq === "number") {
      seq = event.last_seq;
    } else if (event.type === "room_message") {
      const message = event.message as { seq?: unknown } | undefined;
      if (typeof message?.seq === "number") seq = message.seq;
    }
    if (typeof seq !== "number") return;
    collabRoomWatchSeq.set(roomId, Math.max(collabRoomWatchSeq.get(roomId) ?? 0, seq));
  };
  const collabWatchAfterSeq = (roomId: string): number => {
    let cached = 0;
    try {
      cached = maxCachedSeq(roomId);
    } catch {
      cached = 0;
    }
    return Math.max(collabRoomWatchSeq.get(roomId) ?? 0, cached);
  };
  const collabClientDeps = () => {
    const deps = resolveCollabRoomDeps();
    if (!deps) return null;
    return { ...deps, fetchImpl: proxyAwareFetch };
  };
  ipcMain.handle("collab-room-list", async () => {
    const deps = resolveCollabRoomDeps();
    if (!deps) return { ok: false, error: "未登录企业账号，无法加载云房间" };
    return fetchCollabRooms({ ...deps, fetchImpl: proxyAwareFetch });
  });
  const teamFlows = createTeamFlowBridge(collabClientDeps);
  ipcMain.handle("team-flow-shares-list", () => teamFlows.listTeamFlowShares());
  ipcMain.handle("team-flow-share", (_event, input: TeamFlowShareInput) => teamFlows.shareTeamFlow(input));
  let projectLinkRevision = 0;
  ipcMain.handle("team-workspace-command", async (_event, input: TeamWorkspaceCommandInput) => {
    const deps = collabClientDeps();
    if (!deps) return { ok: false, error: "enterprise-login-required" };
    const result = await teamWorkspaceCommand(deps, input);
    if (result.ok && (input.action === "link" || input.action === "unlink" || input.action === "dissolve")) {
      const current = resolveCollabRoomDeps();
      if (current?.token !== deps.token || current.baseUrl !== deps.baseUrl) return result;
      projectLinkRevision++;
      try {
        const cached = readProjectsCache();
        if (cached) writeProjectsCache(updateTeamProjectLinks(cached.projects, input));
      } catch {
        /* A failed cache write must not turn a committed team change into a failure. */
      }
    }
    return result;
  });
  ipcMain.handle("collab-room-get", async (_event, roomIdRaw: unknown) => {
    const deps = resolveCollabRoomDeps();
    if (!deps) return { ok: false, error: "未登录企业账号，无法加载云房间" };
    const roomId = typeof roomIdRaw === "string" ? roomIdRaw.trim() : "";
    if (!roomId) return { ok: false, error: "房间不存在" };
    return fetchCollabRoom({ ...deps, fetchImpl: proxyAwareFetch }, roomId);
  });
  ipcMain.handle("collab-room-messages", async (_event, roomIdRaw: unknown, _optsRaw?: unknown) => {
    const roomId = typeof roomIdRaw === "string" ? roomIdRaw.trim() : "";
    if (!roomId) return { ok: false, error: "房间不存在" };
    let cached;
    try {
      cached = readRoomMessages(roomId);
    } catch {
      return { ok: false, error: "房间不存在" };
    }
    const deps = collabClientDeps();
    if (!deps) return { ok: false, error: "未登录企业账号，无法加载云房间" };
    let after = 0;
    try {
      after = maxCachedSeq(roomId);
    } catch {
      return { ok: false, error: "房间不存在" };
    }
    const result = await fetchCollabRoomMessages(deps, roomId, { afterSeq: after, limit: 500 });
    if (!result.ok) {
      if (isCollabUnavailableError(result.error) && cached.length > 0) {
        return { ok: true, data: { messages: cached, from_cache: true } };
      }
      return result;
    }
    const batch = Array.isArray(result.data.messages) ? result.data.messages.filter(isCachedRoomMessage) : [];
    if (batch.length > 0) {
      try {
        appendRoomMessages(roomId, batch);
      } catch {
        return { ok: false, error: "房间不存在" };
      }
    }
    let merged = cached;
    try {
      merged = readRoomMessages(roomId);
    } catch {
      merged = cached;
    }
    return { ok: true, data: { messages: merged, from_cache: false } };
  });
  ipcMain.handle("collab-room-send", async (_event, roomIdRaw: unknown, contentRaw: unknown, clientMsgIdRaw?: unknown) => {
    const deps = collabClientDeps();
    if (!deps) return { ok: false, error: "未登录企业账号，无法加载云房间" };
    const roomId = typeof roomIdRaw === "string" ? roomIdRaw.trim() : "";
    if (!roomId) return { ok: false, error: "房间不存在" };
    const content = typeof contentRaw === "string" ? contentRaw : "";
    const provided = typeof clientMsgIdRaw === "string" ? clientMsgIdRaw.trim() : "";
    const clientMsgId = provided || crypto.randomUUID();
    try {
      enqueueOutbox({
        client_msg_id: clientMsgId,
        room_id: roomId,
        content,
        created_at: Date.now(),
        attempts: 0,
      });
    } catch {
      return { ok: false, error: "房间不存在" };
    }
    const result = await sendCollabRoomMessage(deps, roomId, content, clientMsgId);
    if (result.ok) {
      removeOutbox(clientMsgId);
      if (isCachedRoomMessage(result.data.message)) {
        try {
          appendRoomMessages(roomId, [result.data.message]);
        } catch {
          /* ignore */
        }
      }
      return { ok: true, data: { message: result.data.message } };
    }
    if (isCollabClientStatus(result.status)) {
      removeOutbox(clientMsgId);
      return { ok: false, error: result.error };
    }
    markOutboxFailed(clientMsgId, result.error);
    return { ok: true, data: { pending: true, client_msg_id: clientMsgId } };
  });
  ipcMain.handle("collab-outbox-list", async (_event, roomIdRaw: unknown) => {
    const roomId = typeof roomIdRaw === "string" ? roomIdRaw.trim() : "";
    if (!roomId) return { ok: true, data: { items: [] } };
    try {
      return { ok: true, data: { items: listOutbox(roomId) } };
    } catch {
      return { ok: false, error: "房间不存在" };
    }
  });
  ipcMain.handle("collab-room-watch", async (event, roomIdRaw: unknown) => {
    const deps = resolveCollabRoomDeps();
    if (!deps) return { ok: false, error: "未登录企业账号，无法加载云房间" };
    const roomId = typeof roomIdRaw === "string" ? roomIdRaw.trim() : "";
    if (!roomId) return { ok: false, error: "房间不存在" };
    abortCollabRoomWatch(roomId);
    const ac = new AbortController();
    collabRoomWatchers.set(roomId, ac);
    const sender = event.sender;
    const onDestroyed = () => abortCollabRoomWatch(roomId);
    sender.once("destroyed", onDestroyed);
    const run = async () => {
      const backoff = [1000, 2000, 5000];
      let retries = 0;
      while (!ac.signal.aborted) {
        let gone = false;
        try {
          await streamRoomEvents(
            { ...deps, fetchImpl: proxyAwareFetch },
            roomId,
            {
              onEvent: (evt) => {
                const payload = toCollabRoomRendererEvent(evt);
                trackCollabRoomSeq(roomId, payload);
                if (payload.type === "room_message" && isCachedRoomMessage(payload.message)) {
                  try {
                    appendRoomMessages(roomId, [payload.message]);
                  } catch {
                    /* ignore */
                  }
                }
                if (payload.type === "room_cursor") requestOutboxFlush();
                if (payload.type === "room_closed" && payload.reason === "gone") gone = true;
                if (!sender.isDestroyed()) {
                  sender.send("collab-room-event", { roomId, event: payload });
                }
              },
              onClosed: () => undefined,
            },
            ac.signal,
            collabWatchAfterSeq(roomId),
          );
        } catch {
          /* streamRoomEvents maps errors to onClosed */
        }
        if (ac.signal.aborted) break;
        if (gone) {
          abortCollabRoomWatch(roomId);
          break;
        }
        if (retries >= 5) break;
        if (!sender.isDestroyed()) {
          sender.send("collab-room-event", { roomId, event: { type: "room_closed", reason: "retry" } });
        }
        const delay = backoff[Math.min(retries, backoff.length - 1)];
        retries += 1;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      sender.removeListener("destroyed", onDestroyed);
    };
    void run();
    return { ok: true };
  });
  ipcMain.handle("collab-room-unwatch", async (_event, roomIdRaw: unknown) => {
    const roomId = typeof roomIdRaw === "string" ? roomIdRaw.trim() : "";
    if (roomId) abortCollabRoomWatch(roomId);
    return { ok: true };
  });
  ipcMain.handle("local-spaces-list", async () => readLocalSpaces());
  ipcMain.handle("local-spaces-create", async (_event, payload: unknown) => {
    const body = payload && typeof payload === "object" ? (payload as { path?: unknown; name?: unknown }) : {};
    return createLocalSpace({
      path: typeof body.path === "string" ? body.path : "",
      name: typeof body.name === "string" ? body.name : undefined,
    });
  });
  ipcMain.handle("local-spaces-remove", async (_event, payload: unknown) => {
    const body = payload && typeof payload === "object" ? (payload as { id?: unknown }) : {};
    return removeLocalSpace(typeof body.id === "string" ? body.id : "");
  });
  ipcMain.handle("local-spaces-assign", async (_event, payload: unknown) => {
    const body =
      payload && typeof payload === "object" ? (payload as { sessionId?: unknown; spaceId?: unknown }) : {};
    return assignSessionToSpace({
      sessionId: typeof body.sessionId === "string" ? body.sessionId : "",
      spaceId: typeof body.spaceId === "string" ? body.spaceId : "",
    });
  });
  ipcMain.handle("collab-project-list", async () => {
    const deps = collabClientDeps();
    if (!deps) return { ok: false, error: "enterprise-login-required" };
    const revision = projectLinkRevision;
    const result = await fetchCollabProjects(deps);
    if (result.ok) {
      try {
        // A list started before a team change must not overwrite the updated links.
        if (revision === projectLinkRevision) writeProjectsCache(result.data.projects);
      } catch {
        /* ignore */
      }
      return { ok: true, data: { projects: result.data.projects, from_cache: false } };
    }
    if (isCollabUnavailableError(result.error)) {
      const cached = readProjectsCache();
      if (cached) return { ok: true, data: { projects: cached.projects, from_cache: true } };
    }
    return result;
  });
  ipcMain.handle("collab-project-create", async (_event, inputRaw: unknown) => {
    const deps = resolveCollabRoomDeps();
    if (!deps) return { ok: false, error: "enterprise-login-required" };
    const body = inputRaw && typeof inputRaw === "object" ? (inputRaw as Record<string, unknown>) : {};
    return createCollabProject(
      { ...deps, fetchImpl: proxyAwareFetch },
      {
        name: typeof body.name === "string" ? body.name : "",
        instructions: typeof body.instructions === "string" ? body.instructions : undefined,
        settings:
          body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)
            ? (body.settings as { connectors: string[]; experts: string[]; skills: string[] })
            : undefined,
        member_user_ids: Array.isArray(body.member_user_ids)
          ? (body.member_user_ids as { user_id: string; display_name: string }[])
          : undefined,
      },
    );
  });
  const collabDepsOrLogin = () => {
    const deps = resolveCollabRoomDeps();
    if (!deps) return { ok: false as const, error: "enterprise-login-required" };
    return { ok: true as const, deps: { ...deps, fetchImpl: proxyAwareFetch } };
  };
  const readCollabId = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  const readCollabMembers = (value: unknown): { user_id: string; display_name: string }[] => {
    if (!Array.isArray(value)) return [];
    const members: { user_id: string; display_name: string }[] = [];
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const row = item as { user_id?: unknown; display_name?: unknown };
      const userId = typeof row.user_id === "string" ? row.user_id.trim() : "";
      const displayName = typeof row.display_name === "string" ? row.display_name.trim() : "";
      if (!userId || !displayName) continue;
      members.push({ user_id: userId, display_name: displayName });
    }
    return members;
  };
  const readCollabStrings = (value: unknown): string[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
  };
  ipcMain.handle("collab-project-get", async (_event, projectIdRaw: unknown) => {
    const ready = collabDepsOrLogin();
    if (!ready.ok) return ready;
    const projectId = readCollabId(projectIdRaw);
    if (!projectId) return { ok: false, error: "房间不存在" };
    const result = await fetchCollabProject(ready.deps, projectId);
    if (result.ok) {
      try {
        writeProjectCache(projectId, result.data);
      } catch {
        /* ignore */
      }
      return { ok: true, data: { ...result.data, from_cache: false } };
    }
    if (isCollabUnavailableError(result.error)) {
      try {
        const cached = readProjectCache(projectId);
        if (isCachedProjectDetail(cached)) {
          return { ok: true, data: { project: cached.project, rooms: cached.rooms, from_cache: true } };
        }
      } catch {
        /* invalid id */
      }
    }
    return result;
  });
  ipcMain.handle("collab-project-add-member", async (_event, projectIdRaw: unknown, inputRaw: unknown) => {
    const ready = collabDepsOrLogin();
    if (!ready.ok) return ready;
    const projectId = readCollabId(projectIdRaw);
    if (!projectId) return { ok: false, error: "房间不存在" };
    const body = inputRaw && typeof inputRaw === "object" ? (inputRaw as Record<string, unknown>) : {};
    return addCollabProjectMember(ready.deps, projectId, {
      user_id: typeof body.user_id === "string" ? body.user_id : "",
      display_name: typeof body.display_name === "string" ? body.display_name : "",
    });
  });
  ipcMain.handle("collab-project-open-direct", async (_event, projectIdRaw: unknown, inputRaw: unknown) => {
    const ready = collabDepsOrLogin();
    if (!ready.ok) return ready;
    const projectId = readCollabId(projectIdRaw);
    if (!projectId) return { ok: false, error: "房间不存在" };
    const body = inputRaw && typeof inputRaw === "object" ? (inputRaw as Record<string, unknown>) : {};
    return openCollabDirectRoom(ready.deps, projectId, {
      peer_user_id: typeof body.peer_user_id === "string" ? body.peer_user_id : "",
      peer_display_name: typeof body.peer_display_name === "string" ? body.peer_display_name : "",
    });
  });
  ipcMain.handle("collab-room-create-sub", async (_event, roomIdRaw: unknown, inputRaw: unknown) => {
    const ready = collabDepsOrLogin();
    if (!ready.ok) return ready;
    const roomId = readCollabId(roomIdRaw);
    if (!roomId) return { ok: false, error: "房间不存在" };
    const body = inputRaw && typeof inputRaw === "object" ? (inputRaw as Record<string, unknown>) : {};
    return createCollabSubRoom(ready.deps, roomId, {
      title: typeof body.title === "string" ? body.title : "",
      member_user_ids: readCollabMembers(body.member_user_ids),
      agent_ids: readCollabStrings(body.agent_ids),
      seed_message_ids: readCollabStrings(body.seed_message_ids),
    });
  });
  ipcMain.handle("collab-room-merge", async (_event, roomIdRaw: unknown, inputRaw: unknown) => {
    const ready = collabDepsOrLogin();
    if (!ready.ok) return ready;
    const roomId = readCollabId(roomIdRaw);
    if (!roomId) return { ok: false, error: "房间不存在" };
    const body = inputRaw && typeof inputRaw === "object" ? (inputRaw as Record<string, unknown>) : {};
    const mode = body.mode === "all" || body.mode === "selected" || body.mode === "summary" ? body.mode : null;
    if (!mode) return { ok: false, error: "云房间服务暂时不可用" };
    return mergeCollabRoom(ready.deps, roomId, {
      target_room_id: typeof body.target_room_id === "string" ? body.target_room_id : "",
      mode,
      message_ids: readCollabStrings(body.message_ids),
      summary_text: typeof body.summary_text === "string" ? body.summary_text : undefined,
    });
  });
  ipcMain.handle("collab-room-approve-merge", async (_event, roomIdRaw: unknown, seqRaw: unknown) => {
    const ready = collabDepsOrLogin();
    if (!ready.ok) return ready;
    const roomId = readCollabId(roomIdRaw);
    if (!roomId) return { ok: false, error: "房间不存在" };
    const seq = typeof seqRaw === "number" ? seqRaw : Number(seqRaw);
    if (!Number.isInteger(seq) || seq < 1) return { ok: false, error: "房间不存在" };
    return approveCollabMerge(ready.deps, roomId, seq);
  });
  ipcMain.handle("collab-room-summarize", async (_event, roomIdRaw: unknown, inputRaw: unknown) => {
    const ready = collabDepsOrLogin();
    if (!ready.ok) return ready;
    const roomId = readCollabId(roomIdRaw);
    if (!roomId) return { ok: false, error: "房间不存在" };
    const body = inputRaw && typeof inputRaw === "object" ? (inputRaw as Record<string, unknown>) : {};
    return summarizeCollabRoom(ready.deps, roomId, { message_ids: readCollabStrings(body.message_ids) });
  });
  ipcMain.handle("collab-directory-search", async (_event, queryRaw: unknown) => {
    const ready = collabDepsOrLogin();
    if (!ready.ok) return ready;
    return searchCollabDirectory(ready.deps, typeof queryRaw === "string" ? queryRaw : "");
  });
  ipcMain.handle("desktop-share-create", async (_event, payloadRaw: unknown) => {
    const deps = resolveCollabRoomDeps(); // portal base_url，禁止回退网关托管地址（地址陷阱）
    if (!deps) return { ok: false, status: 401, error: "未登录企业账号，无法发起分享" };
    const payload = (payloadRaw && typeof payloadRaw === "object" ? payloadRaw : {}) as Record<string, unknown>;
    const granteeId = typeof payload.granteeId === "string" ? payload.granteeId.trim() : "";
    if (!granteeId) return { ok: false, status: 400, error: "请选择受授人" };
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    if (messages.length === 0) return { ok: false, status: 400, error: "没有可分享的内容" };
    // ED-131 制品采集：仅渲染层给了工作区路径与会话下界时才走；失败降级纯对话分享。
    const artifactWorkspacePaths = Array.isArray(payload.artifactWorkspacePaths)
      ? payload.artifactWorkspacePaths.filter(
          (p): p is string => typeof p === "string" && p.trim().length > 0,
        ).slice(0, 3)
      : [];
    const artifactSinceMs =
      typeof payload.artifactSinceMs === "number" && Number.isFinite(payload.artifactSinceMs)
        ? payload.artifactSinceMs
        : 0;
    let artifacts: DesktopShareCreateInput["artifacts"];
    if (artifactWorkspacePaths.length > 0 && artifactSinceMs > 0) {
      try {
        artifacts = (
          await collectShareArtifacts({
            roots: artifactWorkspacePaths,
            sinceMs: artifactSinceMs,
          })
        ).artifacts;
      } catch {
        artifacts = undefined;
      }
    }
    const result = await createDesktopShare(
      { ...deps, fetchImpl: proxyAwareFetch },
      {
        granteeId,
        allowDownload: payload.allowDownload === true,
        title: typeof payload.title === "string" ? payload.title : undefined,
        desktopSourceSessionId:
          typeof payload.desktopSourceSessionId === "string" ? payload.desktopSourceSessionId : undefined,
        messages: messages as DesktopShareCreateInput["messages"],
        artifacts,
      },
    );
    if (result.ok) {
      // 登记只在主进程：显示名取渲染层 payload（仅本地展示，永不进门户请求体——client 已逐键拼装）
      recordDesktopShare({
        shareId: result.data.shareId,
        desktopSourceSessionId: result.data.desktopSourceSessionId ?? "",
        granteeId: result.data.granteeId,
        granteeDisplayName: typeof payload.granteeDisplayName === "string" ? payload.granteeDisplayName : "",
        title: typeof payload.title === "string" ? payload.title : "",
        createdAt: new Date().toISOString(),
        expiresAt: result.data.expiresAt,
      });
    }
    return result;
  });
  ipcMain.handle("desktop-share-revoke", async (_event, shareIdRaw: unknown) => {
    const deps = resolveCollabRoomDeps();
    if (!deps) return { ok: false, status: 401, error: "未登录企业账号，无法撤销分享" };
    const shareId = typeof shareIdRaw === "string" ? shareIdRaw.trim() : "";
    if (!shareId) return { ok: false, status: 400, error: "分享不存在或已撤销" };
    const result = await revokeDesktopShare({ ...deps, fetchImpl: proxyAwareFetch }, shareId);
    if (result.ok || result.status === 404) removeDesktopShare(shareId);
    return result;
  });
  ipcMain.handle("desktop-share-list", async (_event, sessionIdRaw: unknown) => {
    const sessionId = typeof sessionIdRaw === "string" ? sessionIdRaw.trim() : "";
    return { ok: true, data: { shares: listDesktopSharesForSession(sessionId) } };
  });
  startOutboxFlusher(collabClientDeps, (roomId, event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      win.webContents.send("collab-room-event", { roomId, event });
    }
  });
  app.on("before-quit", () => {
    stopOutboxFlusher();
    abortAllCollabRoomWatches();
  });
  ipcMain.handle("get-api-auth-token", async () => getStudioToken());
  ipcMain.handle("get-platform", async () => process.platform);
  ipcMain.handle("get-system-locale", async () => app.getLocale());
  ipcMain.handle("get-connection-mode", async () => getInjectedConnectionMode());
  ipcMain.handle("get-backend-scope-sync", async () => getInjectedBackendScope());
  ipcMain.handle("get-connection-mode-sync", async () => getInjectedConnectionMode());
  ipcMain.on("agx-query-backend-scope", (event) => {
    event.returnValue = getInjectedBackendScope();
  });
  ipcMain.on("agx-query-connection-mode", (event) => {
    event.returnValue = getInjectedConnectionMode();
  });
  ipcMain.handle("sync-title-bar-overlay", async (_event, theme: unknown) => {
    if (process.platform !== "win32") return { ok: true, skipped: true };
    const mode: WinTitleBarTheme =
      theme === "light" || theme === "dim" || theme === "dark" ? theme : "dark";
    applyWinTitleBarOverlay(mode);
    return { ok: true };
  });

  // macOS + transparent windows do not zoom when the title-bar drag region is
  // double-clicked. The renderer asks us to fill or restore the whole window.
  let windowDragStop: (() => void) | null = null;
  const stopWindowDrag = () => {
    const stop = windowDragStop;
    windowDragStop = null;
    stop?.();
  };
  ipcMain.handle("window-toggle-zoom", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || focusModeActive) return { ok: false };
    if (win.isMaximized()) {
      win.unmaximize();
      return { ok: true, maximized: false };
    }
    win.maximize();
    return { ok: true, maximized: true };
  });
  ipcMain.handle("window-drag-start", (event) => {
    stopWindowDrag();
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || focusModeActive) return { ok: false };
    const cursorNow = screen.getCursorScreenPoint();
    if (win.isMaximized()) {
      const maxBounds = win.getBounds();
      const normal = win.getNormalBounds();
      const ratio = (cursorNow.x - maxBounds.x) / Math.max(1, maxBounds.width);
      win.unmaximize();
      win.setBounds({
        x: Math.round(cursorNow.x - normal.width * Math.min(1, Math.max(0, ratio))),
        y: Math.round(cursorNow.y - 18),
        width: normal.width,
        height: normal.height,
      });
    }
    const cursor = screen.getCursorScreenPoint();
    const [winX, winY] = win.getPosition();
    const offsetX = cursor.x - winX;
    const offsetY = cursor.y - winY;
    const timer = setInterval(() => {
      if (win.isDestroyed()) {
        stopWindowDrag();
        return;
      }
      const point = screen.getCursorScreenPoint();
      win.setPosition(Math.round(point.x - offsetX), Math.round(point.y - offsetY));
    }, 16);
    const onBlur = () => stopWindowDrag();
    win.on("blur", onBlur);
    windowDragStop = () => {
      clearInterval(timer);
      if (!win.isDestroyed()) win.removeListener("blur", onBlur);
    };
    return { ok: true };
  });
  ipcMain.handle("window-drag-end", () => {
    stopWindowDrag();
    return { ok: true };
  });

  /**
   * 「灵巧模式」胶囊窗口：右上角圆形语音 HUD（VoiceFocus）。Enter 会快照 bounds、无边框置顶透明背景；
   * Exit 恢复最小尺寸 / 缩放 / vibrancy / 红黄绿按钮。
   */
  ipcMain.handle("focus-mode-enter", async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    if (focusModeActive) return { ok: true, alreadyActive: true };
    try {
      focusModeWasMaximized = mainWindow.isMaximized();
      const baseBounds = focusModeWasMaximized
        ? mainWindow.getNormalBounds()
        : mainWindow.getBounds();
      focusModePreviousBounds = {
        x: baseBounds.x,
        y: baseBounds.y,
        width: baseBounds.width,
        height: baseBounds.height,
      };
      focusModeActive = true;
      if (focusModeWasMaximized) {
        // unmaximize() emits resize which we skip via focusModeActive guard
        mainWindow.unmaximize();
      }
      mainWindow.setResizable(true);
      mainWindow.setMinimumSize(160, 40);
      mainWindow.setMaximumSize(2000, 200);
      mainWindow.setResizable(false);
      if (process.platform === "win32") {
        try {
          mainWindow.setTitleBarOverlay({ color: "#14141c", symbolColor: "#ffffff", height: 0 });
        } catch {
          // ignore
        }
      }
      // macOS 专属：隐藏红绿黄；关闭系统阴影，让 CSS 自己绘制圆角+阴影。
      if (process.platform === "darwin") {
        try {
          mainWindow.setWindowButtonVisibility(false);
        } catch {
          // older Electron builds may not have it on non-standard titlebar
        }
        try {
          // Focus mode: DO NOT use macOS vibrancy. Any vibrancy material
          // (sidebar/under-window/hud/…) paints a translucent gray under the
          // window which makes our CSS look "wrapped in a dark frame".
          // We want the window truly transparent so our CSS frosted layer is
          // the ONLY visible shell.
          mainWindow.setVibrancy(null);
        } catch {
          // ignore
        }
      }
      try {
        mainWindow.setBackgroundColor(process.platform === "win32" ? "#14141c" : "#00000000");
      } catch {
        // ignore
      }
      mainWindow.setHasShadow(false);
      mainWindow.setMovable(true);
      mainWindow.setAlwaysOnTop(true, "floating");
      const capsuleWidth = 192;
      const capsuleHeight = 60;
      const { screen } = await import("electron");
      const display = screen.getDisplayMatching(baseBounds) ?? screen.getPrimaryDisplay();
      const area = display.workArea;
      // 锚定在屏幕右上角，右边距 / 上边距 各留 24px。
      const nextX = Math.round(area.x + area.width - capsuleWidth - 24);
      const nextY = Math.round(area.y + 24);
      mainWindow.setBounds({
        x: nextX,
        y: nextY,
        width: capsuleWidth,
        height: capsuleHeight,
      });
      // Belt + suspenders: some macOS builds clamp setBounds height to the
      // previous minimum; explicitly setSize after also seems to win.
      try {
        mainWindow.setSize(capsuleWidth, capsuleHeight, false);
      } catch {
        /* ignore */
      }
      return { ok: true };
    } catch (error) {
      // Best-effort rollback to avoid leaving focus-mode state half-applied.
      focusModeActive = false;
      try {
        mainWindow.setMinimumSize(680, 480);
        // Enter focus-mode sets setMaximumSize(2000, 200) for the capsule; must reset
        // or the main window stays vertically capped after exit / rollback.
        mainWindow.setMaximumSize(0, 0);
        mainWindow.setResizable(true);
        mainWindow.setAlwaysOnTop(false);
        mainWindow.setHasShadow(true);
        if (process.platform === "darwin") {
          try {
            mainWindow.setWindowButtonVisibility(true);
          } catch {
            // ignore
          }
          try {
            const defaultVibrancyEnabled = process.env.AGX_ENABLE_VIBRANCY === "1";
            if (defaultVibrancyEnabled) {
              mainWindow.setVibrancy("under-window");
            } else {
              mainWindow.setVibrancy(null);
            }
          } catch {
            // ignore
          }
        }
        if (focusModePreviousBounds) {
          mainWindow.setBounds(focusModePreviousBounds);
        }
        if (focusModeWasMaximized) {
          mainWindow.maximize();
        }
        if (process.platform === "win32") {
          applyWinTitleBarOverlay(winTitleBarOverlayTheme);
        }
      } catch {
        // ignore rollback failures
      }
      focusModePreviousBounds = null;
      focusModeWasMaximized = false;
      return { ok: false, error: String(error) };
    }
  });

  ipcMain.handle("focus-mode-exit", async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    if (!focusModeActive) return { ok: true, alreadyInactive: true };
    try {
      mainWindow.setMinimumSize(680, 480);
      // Clears focus-mode capsule cap (setMaximumSize(2000, 200)); otherwise height stays locked ~200.
      mainWindow.setMaximumSize(0, 0);
      mainWindow.setResizable(true);
      if (process.platform === "darwin") {
        try {
          mainWindow.setWindowButtonVisibility(true);
        } catch {
          // ignore
        }
        try {
          // Restore the app-level vibrancy behavior when leaving focus mode.
          const defaultVibrancyEnabled = process.env.AGX_ENABLE_VIBRANCY === "1";
          if (defaultVibrancyEnabled) {
            mainWindow.setVibrancy("under-window");
          } else {
            mainWindow.setVibrancy(null);
          }
        } catch {
          // ignore
        }
      }
      try {
        mainWindow.setBackgroundColor(process.platform === "win32" ? "#14141c" : "#00000000");
      } catch {
        // ignore
      }
      mainWindow.setHasShadow(true);
      mainWindow.setAlwaysOnTop(false);
      if (focusModePreviousBounds) {
        mainWindow.setBounds(focusModePreviousBounds);
      }
      if (focusModeWasMaximized) {
        mainWindow.maximize();
      }
      focusModePreviousBounds = null;
      focusModeWasMaximized = false;
      // Flip the flag LAST so any resize events above are still suppressed.
      focusModeActive = false;
      if (process.platform === "win32") {
        applyWinTitleBarOverlay(winTitleBarOverlayTheme);
      }
      return { ok: true };
    } catch (error) {
      focusModeActive = false;
      return { ok: false, error: String(error) };
    }
  });

  ipcMain.handle("load-config", async () => {
    const cfg = loadAgxConfig();
    // Lite / 首次 Pro-Lite 选择已废弃：旧配置里若仍为「未完成 onboarding」，
    // 一次性写回 true，避免偶发 loadConfig 失败或竞态时反复出现欢迎页。
    if (cfg.onboarding_completed === false) {
      cfg.onboarding_completed = true;
      saveAgxConfig(cfg);
    }
    const acct = cfg.agx_account;
    // Provider/active model fields: in remote mode, read from the connected
    // backend so the UI reflects the actually-used config (the local file is
    // not what the remote model loader sees). Other fields — userMode,
    // onboarding, agxAccount — remain Desktop-local concerns.
    let defaultProvider = cfg.default_provider ?? "";
    let providers: Record<string, ProviderConfig> = cfg.providers ?? {};
    let activeProvider = cfg.active_provider ?? "";
    let activeModel = cfg.active_model ?? "";
    if (isRemoteMode()) {
      try {
        await waitForStudio();
      } catch {
        // best-effort
      }
      const r = await studioFetchJson("/api/config/providers");
      if (r.ok && r.data && r.data.ok !== false) {
        defaultProvider = String(r.data.defaultProvider ?? "");
        const p = r.data.providers;
        providers = p && typeof p === "object" ? (p as Record<string, ProviderConfig>) : {};
        activeProvider = String(r.data.activeProvider ?? "");
        activeModel = String(r.data.activeModel ?? "");
      }
    }
    return {
      defaultProvider,
      providers,
      userMode: cfg.user_mode ?? "pro",
      onboardingCompleted: true,
      runMode: normalizeDesktopRunMode(cfg.run_mode ?? cfg.confirm_strategy),
      activeProvider,
      activeModel,
      agxAccount: {
        loggedIn: Boolean(acct?.access_token),
        email: acct?.user_email ?? "",
        displayName: acct?.user_display_name ?? "",
      },
    };
  });

  // Session list: renderer may call this as soon as the window loads; register before agx serve / registerIpc().
  // Wait for the studio backend to finish booting so the renderer doesn't get
  // a misleading empty list during the cold-start window (issue #11).
  ipcMain.handle("list-sessions", async (_event, avatarId?: string) => {
    try {
      // Align with waitServeReady: a 30s barrier returns {ok:false, sessions:[]}
      // while `agx serve` is still importing after an editable install, and the
      // sidebar then paints an empty history until the next 5s poll.
      await waitForStudio(getServeStartupTimeoutMs());
      const params = avatarId ? `?avatar_id=${encodeURIComponent(avatarId)}` : "";
      const resp = await fetch(`${getStudioUrl()}/api/sessions${params}`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      if (!resp.ok) return { ok: false, sessions: [] };
      return await resp.json();
    } catch {
      return { ok: false, sessions: [] };
    }
  });

  ipcMain.handle("get-session-loop-review", async (_event, sessionId: string, refresh?: boolean) => {
    try {
      await waitForStudio();
      const sid = String(sessionId ?? "").trim();
      if (!sid) return { ok: false, error: "sessionId is required" };
      const q = refresh ? "?refresh=true" : "";
      const resp = await fetch(
        `${getStudioUrl()}/api/sessions/${encodeURIComponent(sid)}/loop-review${q}`,
        { headers: { "x-agx-desktop-token": getStudioToken() } },
      );
      if (!resp.ok) return { ok: false };
      return await resp.json();
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle("interrupt-session", async (_event, sessionId: string) => {
    try {
      const sid = String(sessionId ?? "").trim();
      if (!sid) return { ok: false, error: "sessionId is required" };
      const resp = await fetch(`${getStudioUrl()}/api/session/interrupt`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ session_id: sid }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "system-search",
    async (_event, payload: { query?: string; category?: SystemSearchCategory }) => {
      const query = String(payload?.query ?? "");
      const category = (payload?.category ?? "all") as SystemSearchCategory;
      return runSystemSearch(query, category);
    }
  );

  ipcMain.handle("system-search:preview", async (_event, filePath: unknown) => {
    return previewSystemSearchFile(String(filePath ?? ""));
  });

  ipcMain.handle("system-search:open", async (_event, filePath: unknown) => {
    return openSystemSearchPath(String(filePath ?? ""));
  });

  ipcMain.handle("system-search:reveal", async (_event, filePath: unknown) => {
    return revealSystemSearchPath(String(filePath ?? ""));
  });

  ipcMain.handle("system-search:get-info", async (_event, filePath: unknown) => {
    return getSystemSearchInfo(String(filePath ?? ""));
  });

  ipcMain.handle("system-search:open-with", async (_event, filePath: unknown) => {
    return openSystemSearchWith(String(filePath ?? ""));
  });
}

function maSessionId(value: unknown): string | null {
  return typeof value === "string" && MA_SESSION_ID_RE.test(value) ? value : null;
}

function maInvalidRequest() {
  return { ok: false as const, status: 400, code: "invalid_request", message: "invalid_request" };
}

function maLoginRequired() {
  return { ok: false as const, status: 0, code: "enterprise_login_required", message: "请先登录企业账号" };
}

function clampMaLimit(value: unknown): number {
  const parsed = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 500;
  return Math.min(500, Math.max(1, parsed));
}

function registerManagedSessionIpc(): void {
  ipcMain.handle("ma-get-session", async (_event, payload?: { sessionId?: unknown }) => {
    const sessionId = maSessionId(payload?.sessionId);
    if (!sessionId) return maInvalidRequest();
    const gate = resolveMaEndpoint(loadAgxConfig());
    if (!gate) return maLoginRequired();
    return maRequest(gate, "GET", `/sessions/${encodeURIComponent(sessionId)}`);
  });

  ipcMain.handle("ma-list-events", async (_event, payload?: { sessionId?: unknown; afterSeq?: unknown; limit?: unknown }) => {
    const sessionId = maSessionId(payload?.sessionId);
    if (!sessionId) return maInvalidRequest();
    const gate = resolveMaEndpoint(loadAgxConfig());
    if (!gate) return maLoginRequired();
    const query: Record<string, string | number | string[]> = { limit: clampMaLimit(payload?.limit) };
    if (typeof payload?.afterSeq === "number" && Number.isFinite(payload.afterSeq)) {
      query.after_seq = Math.max(0, Math.floor(payload.afterSeq));
    }
    return maRequest(gate, "GET", `/sessions/${encodeURIComponent(sessionId)}/events`, { query });
  });

  ipcMain.handle("ma-post-events", async (_event, payload?: { sessionId?: unknown; events?: unknown }) => {
    const sessionId = maSessionId(payload?.sessionId);
    if (!sessionId) return maInvalidRequest();
    const events = payload?.events;
    if (!Array.isArray(events) || events.length < 1 || events.length > 10) return maInvalidRequest();
    const gate = resolveMaEndpoint(loadAgxConfig());
    if (!gate) return maLoginRequired();
    return maRequest(gate, "POST", `/sessions/${encodeURIComponent(sessionId)}/events`, { body: { events } });
  });

  ipcMain.handle("ma-stream-open", async (event, payload?: { streamId?: unknown; sessionId?: unknown; afterSeq?: unknown }) => {
    const streamId = typeof payload?.streamId === "string" ? payload.streamId : "";
    if (!MA_STREAM_ID_RE.test(streamId)) return { ok: false as const, code: "invalid_request" };
    const sessionId = maSessionId(payload?.sessionId);
    if (!sessionId) return { ok: false as const, code: "invalid_request" };
    const gate = resolveMaEndpoint(loadAgxConfig());
    if (!gate) return { ok: false as const, code: "enterprise_login_required" };
    const afterSeq = typeof payload?.afterSeq === "number" && Number.isFinite(payload.afterSeq)
      ? Math.max(0, Math.floor(payload.afterSeq))
      : 0;
    const sender = event.sender;
    const ownerId = sender.id;
    if (!maStreamOwners.has(ownerId)) {
      maStreamOwners.add(ownerId);
      sender.once("destroyed", () => {
        maStreamOwners.delete(ownerId);
        maStreams.closeOwner(ownerId);
      });
    }
    maStreams.close(streamId);
    maStreams.open(streamId, gate, sessionId, afterSeq, {
      frame: (frame) => {
        if (!sender.isDestroyed()) sender.send("ma-stream-frame", frame);
      },
      state: (state) => {
        if (!sender.isDestroyed()) sender.send("ma-stream-state", state);
      },
    }, ownerId);
    return { ok: true as const };
  });

  ipcMain.handle("ma-stream-close", async (_event, payload?: { streamId?: unknown }) => {
    const streamId = typeof payload?.streamId === "string" ? payload.streamId : "";
    if (streamId) maStreams.close(streamId);
    return { ok: true as const };
  });

  ipcMain.handle("ma-create-session", async (_event, payload?: { agentId?: string; environmentId?: string; title?: string }) => {
    const ep = resolveMaEndpoint(loadAgxConfig());
    if (!ep) return maLoginRequired();
    const built = buildCreateSessionBody(payload);
    if (!built.ok) return built;
    return maRequest(ep, "POST", "/sessions", { body: built.body });
  });
}

function registerIpc(): void {
  // get-api-base, get-api-auth-token, get-platform, get-connection-mode, load-config
  // are registered early in registerEarlyIpc() — skip here to avoid duplicate handler errors.

  ipcMain.handle("load-remote-server", async () => {
    const cfg = loadAgxConfig();
    const rs = cfg.remote_server;
    return {
      enabled: rs?.enabled ?? false,
      url: rs?.url ?? "",
      token: rs?.token ?? "",
    };
  });

  ipcMain.handle("save-remote-server", async (_event, payload: {
    enabled: boolean;
    url: string;
    token: string;
  }) => {
    const cfg = loadAgxConfig();
    const prev = cfg.remote_server ?? {};
    const prevEnabled = Boolean(prev.enabled);
    const prevUrl = String(prev.url ?? "").trim().replace(/\/+$/, "");
    const nextEnabled = Boolean(payload.enabled);
    const nextUrl = String(payload.url || "").trim().replace(/\/+$/, "");
    const modeChanged = prevEnabled !== nextEnabled || (nextEnabled && prevUrl !== nextUrl);
    cfg.remote_server = {
      enabled: nextEnabled,
      url: nextUrl,
      token: (payload.token || "").trim(),
    };
    saveAgxConfig(cfg);
    return { ok: true, restart_required: true, mode_changed: modeChanged };
  });

  ipcMain.handle("app-relaunch", async () => {
    app.relaunch();
    app.exit(0);
    return { ok: true };
  });

  ipcMain.handle("test-remote-server", async (_event, payload: {
    url: string;
    token: string;
  }) => {
    const url = (payload.url || "").trim().replace(/\/+$/, "");
    if (!url) return { ok: false, error: "URL is required" };
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      const resp = await fetch(`${url}/api/session`, {
        headers: { "x-agx-desktop-token": (payload.token || "").trim() },
        signal: controller.signal,
      });
      clearTimeout(timer);
      return { ok: resp.ok, status: resp.status };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("agx-account-login-start", async () => {
    clearAgxAccountLoginPoll();
    const base = getAgxAccountWebBase();
    const deviceId = crypto.randomUUID();
    try {
      const initRes = await fetch(`${base}/api/auth/device/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: deviceId }),
      });
      const initJson = (await initRes.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!initRes.ok || !initJson.ok) {
        return {
          ok: false,
          error:
            typeof initJson.error === "string" && initJson.error
              ? initJson.error
              : `init_http_${initRes.status}`,
        };
      }
    } catch (err) {
      return { ok: false, error: String(err) };
    }

    const openUrl = `${base}/auth?desktop=1&device_id=${encodeURIComponent(deviceId)}`;
    void shell.openExternal(openUrl);
    agxAccountLoginDeviceId = deviceId;
    agxAccountLoginPollTicks = 0;

    agxAccountLoginPollTimer = setInterval(() => {
      void (async () => {
        const id = agxAccountLoginDeviceId;
        if (!id) return;
        agxAccountLoginPollTicks += 1;
        if (agxAccountLoginPollTicks > 144) {
          clearAgxAccountLoginPoll();
          mainWindow?.webContents.send("agx-account-login-timeout", {});
          return;
        }
        try {
          const pollRes = await fetch(
            `${getAgxAccountWebBase()}/api/auth/device/poll?device_id=${encodeURIComponent(id)}`
          );
          const data = (await pollRes.json().catch(() => ({}))) as {
            ok?: boolean;
            status?: string;
            access_token?: string;
            refresh_token?: string;
            supabase_url?: string;
            user?: { email?: string; display_name?: string };
          };
          if (!pollRes.ok || data.ok === false) return;
          if (data.status === "completed" && data.access_token) {
            clearAgxAccountLoginPoll();
            const cfg = loadAgxConfig();
            cfg.agx_account = {
              user_email: String(data.user?.email ?? ""),
              user_display_name: String(
                data.user?.display_name ?? data.user?.email ?? ""
              ),
              access_token: String(data.access_token),
              refresh_token: String(data.refresh_token ?? ""),
              supabase_url: String(data.supabase_url ?? ""),
              updated_at: new Date().toISOString(),
            };
            saveAgxConfig(cfg);
            mainWindow?.webContents.send("agx-account-changed", {
              email: cfg.agx_account.user_email ?? "",
              displayName: cfg.agx_account.user_display_name ?? "",
            });
          }
        } catch {
          // ignore transient network errors
        }
      })();
    }, 2500);

    return { ok: true, device_id: deviceId, open_url: openUrl };
  });

  ipcMain.handle("agx-account-login-cancel", async () => {
    clearAgxAccountLoginPoll();
    return { ok: true };
  });

  ipcMain.handle("agx-account-logout", async () => {
    const cfg = loadAgxConfig();
    delete cfg.agx_account;
    saveAgxConfig(cfg);
    mainWindow?.webContents.send("agx-account-changed", { email: "", displayName: "" });
    return { ok: true };
  });

  ipcMain.handle("load-agx-account", async () => {
    const cfg = loadAgxConfig();
    const a = cfg.agx_account;
    return {
      ok: true,
      loggedIn: Boolean(a?.access_token),
      email: a?.user_email ?? "",
      displayName: a?.user_display_name ?? "",
    };
  });

  ipcMain.handle("load-enterprise-account", async () => {
    const cfg = loadAgxConfig();
    const ent = cfg.enterprise;
    return {
      ok: true,
      loggedIn: hasEnterprisePat(cfg),
      email: ent?.user_email ?? "",
      displayName: ent?.user_display_name ?? "",
      portalUrl: normalizePortalBase(ent?.base_url || ent?.default_portal_url || ""),
      traceUpload: ent?.trace_upload !== false,
      traceContent: normalizeAgentActionPolicy(ent?.agent_action_policy).trace_content,
    };
  });

  ipcMain.handle("enterprise-login-start", async (_event, payload?: { portalUrl?: string }) => {
    clearEnterpriseLoginPoll();
    const cfg = loadAgxConfig();
    const baseUrl =
      normalizePortalBase(payload?.portalUrl) ||
      normalizePortalBase(cfg.enterprise?.default_portal_url);
    if (!baseUrl) return { ok: false, error: "请先填写企业门户地址" };

    const started = await startEnterpriseDeviceAuth(
      { baseUrl, fetchImpl: proxyAwareFetch },
      os.hostname(),
    );
    if (!started.ok) return { ok: false, error: started.error };

    // 先记住地址：即使这次没批准，下次也不用重填。
    const withPortal = loadAgxConfig();
    withPortal.enterprise = { ...(withPortal.enterprise ?? {}), default_portal_url: baseUrl };
    saveAgxConfig(withPortal);

    void shell.openExternal(started.data.verificationUrl);

    const interval = Math.max(started.data.pollIntervalMs, 1500);
    const maxTicks = Math.ceil((started.data.expiresIn * 1000) / interval) + 4;
    enterpriseLoginCtx = {
      deviceId: started.data.deviceId,
      deviceSecret: started.data.deviceSecret,
      baseUrl,
    };
    enterpriseLoginPollTicks = 0;
    enterpriseLoginFailStreak = 0;

    enterpriseLoginPollTimer = setInterval(() => {
      void (async () => {
        const ctx = enterpriseLoginCtx;
        if (!ctx) return;
        enterpriseLoginPollTicks += 1;
        if (enterpriseLoginPollTicks > maxTicks) {
          clearEnterpriseLoginPoll();
          mainWindow?.webContents.send("enterprise-login-timeout", {});
          return;
        }
        const polled = await pollEnterpriseDeviceAuth(
          { baseUrl: ctx.baseUrl, fetchImpl: proxyAwareFetch },
          { deviceId: ctx.deviceId, deviceSecret: ctx.deviceSecret },
        );
        if (!polled.ok) {
          // 单拍抖动不算失败；连续失败才放弃。
          enterpriseLoginFailStreak += 1;
          if (enterpriseLoginFailStreak >= 10) {
            const error = polled.error;
            clearEnterpriseLoginPoll();
            mainWindow?.webContents.send("enterprise-login-failed", { error });
          }
          return;
        }
        enterpriseLoginFailStreak = 0;

        if (polled.data.status === "pending") return;
        if (polled.data.status === "gone") {
          const error = polled.data.error;
          clearEnterpriseLoginPoll();
          mainWindow?.webContents.send("enterprise-login-failed", { error });
          return;
        }

        const next = loadAgxConfig();
        // 展开既有对象：capabilities / managed_* 是能力同步的地盘，不能被登录覆盖掉。
        next.enterprise = {
          ...(next.enterprise ?? {}),
          enabled: true,
          base_url: ctx.baseUrl,
          token: polled.data.token,
          default_portal_url: ctx.baseUrl,
          user_email: polled.data.user.email,
          user_display_name: polled.data.user.displayName,
        };
        saveAgxConfig(next);
        clearEnterpriseLoginPoll();
        mainWindow?.webContents.send("enterprise-account-changed", {
          loggedIn: true,
          email: polled.data.user.email,
          displayName: polled.data.user.displayName,
          portalUrl: ctx.baseUrl,
        });
        void scheduleEnterpriseCapabilitySync().catch(() => null);
      })();
    }, interval);

    return { ok: true, verification_url: started.data.verificationUrl };
  });

  ipcMain.handle("enterprise-login-cancel", async () => {
    const ctx = enterpriseLoginCtx;
    if (ctx) {
      await cancelEnterpriseDeviceAuth(
        { baseUrl: ctx.baseUrl, fetchImpl: proxyAwareFetch },
        { deviceId: ctx.deviceId, deviceSecret: ctx.deviceSecret },
      );
    }
    clearEnterpriseLoginPoll();
    return { ok: true };
  });

  ipcMain.handle("enterprise-logout", async () => {
    clearEnterpriseLoginPoll();
    const cfg = loadAgxConfig();
    if (cfg.enterprise) {
      // 只清登录相关字段；default_portal_url 留着预填，托管能力清单不归这里管。
      delete cfg.enterprise.enabled;
      delete cfg.enterprise.token;
      delete cfg.enterprise.user_email;
      delete cfg.enterprise.user_display_name;
      saveAgxConfig(cfg);
    }
    mainWindow?.webContents.send("enterprise-account-changed", {
      loggedIn: false,
      email: "",
      displayName: "",
      portalUrl: normalizePortalBase(cfg.enterprise?.default_portal_url ?? ""),
    });
    return { ok: true };
  });

  ipcMain.handle("set-enterprise-trace-upload", async (_event, payload?: { enabled?: unknown }) => {
    if (typeof payload?.enabled !== "boolean") return { ok: false, error: "invalid-payload" };
    const cfg = loadAgxConfig();
    cfg.enterprise = { ...(cfg.enterprise ?? {}), trace_upload: payload.enabled };
    saveAgxConfig(cfg);
    return { ok: true, traceUpload: payload.enabled };
  });

  registerManagedSessionIpc();

  ipcMain.handle("load-gateway-im", async () => {
    const cfg = loadAgxConfig();
    const gw = cfg.gateway;
    return {
      enabled: gw?.enabled ?? false,
      url: gw?.url ?? "",
      deviceId: gw?.device_id ?? "",
      token: gw?.token ?? "",
      studioBaseUrl: gw?.studio_base_url ?? "",
    };
  });

  ipcMain.handle("save-gateway-im", async (_event, payload: {
    enabled: boolean;
    url: string;
    deviceId: string;
    token: string;
    studioBaseUrl: string;
  }) => {
    const cfg = loadAgxConfig();
    cfg.gateway = {
      enabled: payload.enabled,
      url: (payload.url || "").trim().replace(/\/+$/, ""),
      device_id: (payload.deviceId || "").trim(),
      token: (payload.token || "").trim(),
      studio_base_url: (payload.studioBaseUrl || "").trim().replace(/\/+$/, ""),
    };
    saveAgxConfig(cfg);
    return { ok: true, restart_required: true };
  });

  ipcMain.handle("load-feishu-config", async () => {
    const cfg = loadAgxConfig();
    const lc = cfg.feishu_longconn;
    return {
      enabled: lc?.enabled ?? false,
      appId: lc?.app_id ?? "",
      appSecret: lc?.app_secret ?? "",
    };
  });

  ipcMain.handle("save-feishu-config", async (_event, payload: {
    enabled: boolean;
    appId: string;
    appSecret: string;
  }) => {
    const cfg = loadAgxConfig();
    cfg.feishu_longconn = {
      enabled: payload.enabled,
      app_id: (payload.appId || "").trim(),
      app_secret: (payload.appSecret || "").trim(),
    };
    saveAgxConfig(cfg);
    // Restart feishu process with new config
    stopFeishuProcess();
    if (payload.enabled) startFeishuProcess();
    return { ok: true };
  });

  ipcMain.handle("load-gateway-adapters", async () => {
    return readGatewayAdapterForm(loadAgxConfig());
  });

  ipcMain.handle("save-gateway-adapters", async (_event, form: GatewayAdapterForm) => {
    const merged = mergeGatewayAdapters(loadAgxConfig(), form);
    saveAgxConfig(merged);
    return { ok: true };
  });

  ipcMain.handle("load-feishu-binding", async () => {
    try {
      const raw = fs.readFileSync(configPath("feishu_binding.json"), "utf-8");
      const data = JSON.parse(raw) as Record<string, unknown>;
      return { ok: true, bindings: data };
    } catch {
      return { ok: true, bindings: {} as Record<string, unknown> };
    }
  });

  ipcMain.handle("save-feishu-desktop-binding", async (_event, payload: {
    sessionId: string | null;
    avatarId?: string | null;
    avatarName?: string | null;
    provider?: string | null;
    model?: string | null;
  }) => {
    let data: Record<string, unknown> = {};
    try {
      const raw = fs.readFileSync(configPath("feishu_binding.json"), "utf-8");
      data = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      /* empty */
    }
    const sid = (payload.sessionId || "").trim();
    if (!sid) {
      delete data[FEISHU_DESKTOP_BINDING_KEY];
    } else {
      const aid = (payload.avatarId ?? "").toString().trim();
      const aname = (payload.avatarName ?? "").toString().trim();
      const provider = (payload.provider ?? "").toString().trim();
      const model = (payload.model ?? "").toString().trim();
      data[FEISHU_DESKTOP_BINDING_KEY] = {
        session_id: sid,
        avatar_id: aid || null,
        avatar_name: aname || null,
        provider: provider || null,
        model: model || null,
        bound_at: new Date().toISOString(),
      };
    }
    fs.mkdirSync(getAgxHomeDir(), { recursive: true });
    fs.writeFileSync(configPath("feishu_binding.json"), JSON.stringify(data, null, 2), "utf-8");
    return { ok: true };
  });

  ipcMain.handle("native-connector-status", async (_event, payload: { id?: string }) => {
    const id = String(payload?.id || "").trim();
    if (id === "tencent-meeting") return await getTmeetStatus();
    if (id === "github") return await getGithubStatus();
    if (id === "feishu") return await getFeishuStatus();
    if (id === "wecom") return await getWecomStatus();
    if (id === "qqmail") return await getQqmailStatus();
    if (id === "tapd") {
      return { ok: true, available: true, connected: false, label: "可用" };
    }
    return { ok: true, available: false, connected: false, label: "暂不可用" };
  });

  ipcMain.handle("native-connector-tmeet-login", async () => {
    try {
      return await startTmeetLogin();
    } catch (error) {
      return {
        ok: false,
        available: false,
        connected: false,
        label: "连接失败",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle("native-connector-tmeet-logout", async () => {
    try {
      await runTmeetCommand(["auth", "logout"]);
      const status = await getTmeetStatus();
      if (!status.ok || status.connected) {
        return {
          ...status,
          ok: false,
          error: status.error || "腾讯会议仍处于登录状态，断开未生效",
        };
      }
      removeTmeetSkill();
      sendTmeetProgress("disconnected");
      return status;
    } catch (error) {
      const status = await getTmeetStatus();
      return {
        ...status,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle("native-connector-github-login", async () => {
    try {
      return await startGithubLogin();
    } catch (error) {
      return {
        ok: false,
        available: false,
        connected: false,
        label: "连接失败",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle("native-connector-github-cancel", async () => {
    if (cancelActiveGithubLogin) {
      cancelActiveGithubLogin("已取消");
      return { ok: true, available: true, connected: false, label: "可用" };
    }
    if (githubAuthProcess && githubAuthProcess.exitCode === null) {
      try {
        githubAuthProcess.kill("SIGTERM");
      } catch {
        // ignore
      }
      githubAuthProcess = null;
      githubAuthBusy = false;
    }
    sendGithubProgress("disconnected");
    return { ok: true, available: true, connected: false, label: "可用" };
  });

  ipcMain.handle("native-connector-github-logout", async () => {
    try {
      const before = await getGithubStatus();
      const logoutArgs = ["auth", "logout", "--hostname", "github.com"];
      if (before.account) logoutArgs.push("--user", before.account);
      const binaryPath = await resolveGhBinaryPath();
      if (!binaryPath) throw new Error("GitHub CLI 尚未安装");
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(binaryPath, logoutArgs, {
          stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env, NO_COLOR: "1" },
        });
        let settled = false;
        const done = (error?: Error) => {
          if (settled) return;
          settled = true;
          if (error) reject(error);
          else resolve();
        };
        // Some gh versions confirm logout interactively; send newline to accept default.
        proc.stdin?.write("y\n");
        proc.stdin?.end();
        proc.on("error", (error) => done(error));
        proc.on("exit", (code) => {
          if (code === 0) done();
          else done(new Error("GitHub CLI 登出失败"));
        });
      });
      const status = await getGithubStatus();
      if (!status.ok || status.connected) {
        return {
          ...status,
          ok: false,
          error: status.error || "GitHub 仍处于登录状态，断开未生效",
        };
      }
      removeGithubSkill();
      sendGithubProgress("disconnected");
      return status;
    } catch (error) {
      const status = await getGithubStatus();
      return {
        ...status,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle("native-connector-feishu-login", async () => {
    try {
      return await startFeishuLogin();
    } catch (error) {
      return {
        ok: false,
        available: false,
        connected: false,
        label: "连接失败",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle("native-connector-feishu-cancel", async () => {
    if (cancelActiveFeishuLogin) {
      cancelActiveFeishuLogin("已取消");
      return { ok: true, available: true, connected: false, label: "可用" };
    }
    if (feishuAuthProcess && feishuAuthProcess.exitCode === null) {
      try {
        feishuAuthProcess.kill("SIGTERM");
      } catch {
        // ignore
      }
      feishuAuthProcess = null;
      feishuAuthBusy = false;
    }
    sendFeishuProgress("disconnected");
    return { ok: true, available: true, connected: false, label: "可用" };
  });

  ipcMain.handle("native-connector-feishu-logout", async () => {
    try {
      const binaryPath = await resolveLarkCliBinaryPath();
      if (!binaryPath) throw new Error("飞书 CLI 尚未安装");
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(binaryPath, ["auth", "logout"], {
          stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env, NO_COLOR: "1" },
        });
        let settled = false;
        const done = (error?: Error) => {
          if (settled) return;
          settled = true;
          if (error) reject(error);
          else resolve();
        };
        proc.stdin?.write("y\n");
        proc.stdin?.end();
        proc.on("error", (error) => done(error));
        proc.on("exit", (code) => {
          if (code === 0) done();
          else done(new Error("飞书 CLI 登出失败"));
        });
      });
      const status = await getFeishuStatus();
      if (!status.ok || status.connected) {
        return {
          ...status,
          ok: false,
          error: status.error || "飞书仍处于登录状态，断开未生效",
        };
      }
      removeFeishuSkill();
      sendFeishuProgress("disconnected");
      return status;
    } catch (error) {
      const status = await getFeishuStatus();
      return {
        ...status,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle(
    "native-connector-wecom-login",
    async (_event, payload: { mode?: string; botId?: string; botSecret?: string }) => {
      try {
        return await startWecomLogin({
          mode: payload?.mode,
          botId: String(payload?.botId || ""),
          botSecret: String(payload?.botSecret || ""),
        });
      } catch (error) {
        return {
          ok: false,
          available: false,
          connected: false,
          label: "连接失败",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  ipcMain.handle("native-connector-wecom-cancel", async () => {
    if (cancelActiveWecomLogin) {
      cancelActiveWecomLogin("已取消");
      return { ok: true, available: true, connected: false, label: "可用" };
    }
    if (wecomAuthPty) {
      try {
        wecomAuthPty.kill();
      } catch {
        // ignore
      }
      wecomAuthPty = null;
      wecomAuthBusy = false;
    }
    sendWecomProgress("disconnected");
    return { ok: true, available: true, connected: false, label: "可用" };
  });

  ipcMain.handle("native-connector-wecom-logout", async () => {
    try {
      clearWecomLocalCredentials();
      removeWecomSkill();
      tryPersistWecomConnectorStatus(false);
      sendWecomProgress("disconnected");
      const status = await getWecomStatus();
      if (status.connected) {
        return {
          ...status,
          ok: false,
          error: status.error || "企业微信仍处于连接状态，断开未生效",
        };
      }
      return status;
    } catch (error) {
      const status = await getWecomStatus();
      return {
        ...status,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle("native-connector-qqmail-login", async () => {
    try {
      return await startQqmailLogin();
    } catch (error) {
      return {
        ok: false,
        available: false,
        connected: false,
        label: "连接失败",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle("native-connector-qqmail-cancel", async () => {
    if (cancelActiveQqmailLogin) {
      cancelActiveQqmailLogin("已取消");
      return { ok: true, available: true, connected: false, label: "可用" };
    }
    if (qqmailAuthProcess) {
      try {
        qqmailAuthProcess.kill("SIGTERM");
      } catch {
        // ignore
      }
      qqmailAuthProcess = null;
      qqmailAuthBusy = false;
    }
    sendQqmailProgress("disconnected");
    return { ok: true, available: true, connected: false, label: "可用" };
  });

  ipcMain.handle("native-connector-qqmail-logout", async () => {
    try {
      const binaryPath = await resolveAgentlyCliBinaryPath();
      if (binaryPath) {
        await runAgentlyCliCommand(["auth", "logout"], 15000, binaryPath);
      }
      removeQqmailSkill();
      tryPersistQqmailConnectorStatus(false);
      sendQqmailProgress("disconnected");
      const status = await getQqmailStatus();
      if (status.connected) {
        return {
          ...status,
          ok: false,
          error: status.error || "Agent Mail 仍处于连接状态，断开未生效",
        };
      }
      return status;
    } catch (error) {
      const status = await getQqmailStatus();
      return {
        ...status,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle(
    "native-connector-tapd-configure",
    async (_event, payload: { sessionId?: string; accessToken?: string }) =>
      await configureTapdConnector(
        String(payload?.sessionId || ""),
        String(payload?.accessToken || ""),
      ),
  );

  // ── WeChat iLink Sidecar IPC ──────────────────────────────────

  ipcMain.handle("wechat-sidecar-start", async () => {
    await startWechatSidecar();
    return { ok: true, port: wechatSidecarPort };
  });

  ipcMain.handle("wechat-sidecar-stop", async () => {
    stopWechatSidecar();
    return { ok: true };
  });

  ipcMain.handle("wechat-sidecar-port", async () => {
    return { port: wechatSidecarPort, running: !!wechatSidecarProcess && !wechatSidecarProcess.killed };
  });

  ipcMain.handle("wechat-clear-credentials", async () => {
    try {
      const credsPath = path.join(getAgxHomeDir(), "wechat_credentials.json");
      if (fs.existsSync(credsPath)) fs.unlinkSync(credsPath);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  // ── Connector Runtime Sidecar IPC ─────────────────────────────

  ipcMain.handle("connector-runtime-ensure", async () => {
    const r = await ensureConnectorRuntime();
    return r.ok
      ? { ok: true, port: r.port, runtimeToken: r.runtimeToken }
      : { ok: false, error: r.error };
  });

  ipcMain.handle("connector-runtime-status", async () => {
    return {
      running: (!!connectorRuntimeProcess && !connectorRuntimeProcess.killed) || connectorRuntimeAdopted,
      port: connectorRuntimePort,
    };
  });

  ipcMain.handle(
    "connector-runtime-admin",
    async (
      _event,
      payload: { method?: string; path?: string; body?: unknown },
    ): Promise<ConnectorRuntimeAdminResult> => {
      const method = String(payload?.method ?? "GET").toUpperCase();
      const reqPath = String(payload?.path ?? "");
      if (!reqPath.startsWith("/admin/")) return { ok: false, status: 0, error: "forbidden_path" };
      if (method !== "GET" && method !== "POST" && method !== "PUT" && method !== "DELETE") {
        return { ok: false, status: 0, error: "forbidden_method" };
      }
      return await connectorRuntimeAdmin({ method, path: reqPath, body: payload?.body });
    },
  );

  ipcMain.handle("load-wechat-binding", async () => {
    try {
      const raw = fs.readFileSync(configPath("wechat_binding.json"), "utf-8");
      const data = JSON.parse(raw) as Record<string, unknown>;
      return { ok: true, bindings: data };
    } catch {
      return { ok: true, bindings: {} as Record<string, unknown> };
    }
  });

  ipcMain.handle("save-wechat-desktop-binding", async (_event, payload: {
    sessionId: string | null;
    avatarId?: string | null;
    avatarName?: string | null;
    provider?: string | null;
    model?: string | null;
  }) => {
    let data: Record<string, unknown> = {};
    try {
      const raw = fs.readFileSync(configPath("wechat_binding.json"), "utf-8");
      data = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      /* empty */
    }
    const sid = (payload.sessionId || "").trim();
    if (!sid) {
      delete data[WECHAT_DESKTOP_BINDING_KEY];
    } else {
      const aid = (payload.avatarId ?? "").toString().trim();
      const aname = (payload.avatarName ?? "").toString().trim();
      const provider = (payload.provider ?? "").toString().trim();
      const model = (payload.model ?? "").toString().trim();
      data[WECHAT_DESKTOP_BINDING_KEY] = {
        session_id: sid,
        avatar_id: aid || null,
        avatar_name: aname || null,
        provider: provider || null,
        model: model || null,
        bound_at: new Date().toISOString(),
      };
    }
    fs.mkdirSync(getAgxHomeDir(), { recursive: true });
    fs.writeFileSync(configPath("wechat_binding.json"), JSON.stringify(data, null, 2), "utf-8");
    return { ok: true };
  });

  ipcMain.handle("list-avatars", async () => fetchListAvatarsCore());

  ipcMain.handle(
    "preload-core-data",
    async (
      _event,
      payload: { avatarId?: string; sessionId?: string }
    ): Promise<{
      ok: boolean;
      avatars: { ok: boolean; avatars: unknown[] };
      sessions: { ok: boolean; sessions: unknown[] };
      groups: { ok: boolean; groups: unknown[] };
      taskspaces: { ok: boolean; workspaces: unknown[]; error?: string };
      messages: { ok: boolean; messages: unknown[]; error?: string };
    }> => {
      const avatarId = String(payload?.avatarId ?? "").trim() || undefined;
      const sessionId = String(payload?.sessionId ?? "").trim() || undefined;

      const studioOk = await waitForStudio(PRELOAD_READY_BUDGET_MS);
      if (!studioOk) {
        return {
          ok: false,
          avatars: { ok: false, avatars: [] },
          sessions: { ok: false, sessions: [] },
          groups: { ok: false, groups: [] },
          taskspaces: { ok: false, workspaces: [], error: "studio_not_ready" },
          messages: { ok: false, messages: [], error: "studio_not_ready" },
        };
      }

      const [avatars, sessions, groups, taskspaces, messages] = await Promise.all([
        withFetchTimeout(fetchListAvatarsOnce(), { ok: false, avatars: [] }),
        withFetchTimeout(fetchListSessionsOnce(avatarId), { ok: false, sessions: [] }),
        withFetchTimeout(fetchListGroupsOnce(), { ok: false, groups: [] }),
        sessionId
          ? withFetchTimeout(fetchListTaskspacesCore(sessionId), {
              ok: false,
              workspaces: [],
              error: "timeout",
            })
          : Promise.resolve({ ok: false, workspaces: [] as unknown[], error: "skipped" }),
        sessionId
          ? withFetchTimeout(fetchSessionMessagesCore(sessionId), {
              ok: false,
              messages: [],
              error: "timeout",
            })
          : Promise.resolve({ ok: false, messages: [] as unknown[], error: "skipped" }),
      ]);

      const anyOk =
        avatars.ok || sessions.ok || groups.ok || taskspaces.ok || messages.ok;
      return { ok: anyOk, avatars, sessions, groups, taskspaces, messages };
    }
  );

  ipcMain.handle("create-avatar", async (_event, payload: {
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
  }) => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/avatars`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // ── Backend Python dependency diagnose + one-click repair ──────────
  // For end-users running Near without a bundled backend: detect missing
  // desktop-runtime pieces (chromadb, onnxruntime, numpy, PDF libs, …) and
  // install agenticx[desktop-runtime] into ~/.agenticx/.venv on user action.
  const DESKTOP_RUNTIME_DIAGNOSE_PY = [
    "import importlib, json, os, sys",
    "missing = []",
    'for n in ("chromadb", "onnxruntime", "numpy"):',
    "    try:",
    "        importlib.import_module(n)",
    "    except Exception:",
    "        missing.append(n)",
    "pdf_ok = False",
    'for n in ("fitz", "pypdf"):',
    "    try:",
    "        importlib.import_module(n)",
    "        pdf_ok = True",
    "        break",
    "    except Exception:",
    "        pass",
    'if not pdf_ok:',
    '    missing.append("pdf (PyMuPDF or pypdf)")',
    "proxy_blob = ''.join(",
    '    str(os.environ.get(k, "")) for k in ("ALL_PROXY", "all_proxy", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy")',
    ").lower()",
    "if 'socks' in proxy_blob:",
    "    try:",
    "        importlib.import_module('socksio')",
    "    except Exception:",
    '        missing.append("socksio (SOCKS 代理需要，向量化/Embedding 会用到)")',
    'print(json.dumps({"executable": sys.executable, "missing": missing}))',
  ].join("\n");

  ipcMain.handle("diagnose-backend-deps", async () => {
    const augmentedPath = buildAugmentedPath();
    const bundled = resolveBundledBackend();
    if (bundled) {
      // Packaged build: deps are bundled. Report healthy unless the binary check fails.
      return new Promise((resolve) => {
        const proc = spawnBundledServer(bundled, ["--check-desktop-runtime"], {
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, PATH: augmentedPath },
        });
        let err = "";
        proc.stderr?.on("data", (c: Buffer) => { err += c.toString("utf-8"); });
        proc.on("close", (code) => {
          resolve({
            ok: true,
            usingBundled: true,
            pythonPath: bundled,
            missing: code === 0 ? [] : ["(bundled backend dependency check failed)"],
            detail: err.slice(-2000),
          });
        });
        proc.on("error", () => resolve({ ok: true, usingBundled: true, pythonPath: bundled, missing: ["(could not run bundled check)"] }));
      });
    }
    const py = resolveBackendPython(augmentedPath);
    if (!py) {
      return {
        ok: false,
        error: "未找到可用的 Python 解释器（检测后端依赖需要）",
        missing: ["chromadb", "onnxruntime", "numpy", "pdf (PyMuPDF or pypdf)", "socksio (SOCKS 代理)"],
      };
    }
    return new Promise((resolve) => {
      const proc = spawn(py, ["-c", DESKTOP_RUNTIME_DIAGNOSE_PY], {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, PATH: augmentedPath },
        shell: false,
      });
      let out = "";
      let err = "";
      proc.stdout?.on("data", (c: Buffer) => { out += c.toString("utf-8"); });
      proc.stderr?.on("data", (c: Buffer) => { err += c.toString("utf-8"); });
      proc.on("close", () => {
        try {
          const parsed = JSON.parse(out.trim().split("\n").pop() || "{}");
          resolve({ ok: true, usingBundled: false, pythonPath: String(parsed.executable || py), missing: Array.isArray(parsed.missing) ? parsed.missing : [] });
        } catch {
          resolve({
            ok: false,
            usingBundled: false,
            pythonPath: py,
            error: (err || out).slice(-2000),
            missing: ["chromadb", "onnxruntime", "numpy", "pdf (PyMuPDF or pypdf)", "socksio (SOCKS 代理)"],
          });
        }
      });
      proc.on("error", (e) =>
        resolve({
          ok: false,
          pythonPath: py,
          error: String(e),
          missing: ["chromadb", "onnxruntime", "numpy", "pdf (PyMuPDF or pypdf)", "socksio (SOCKS 代理)"],
        }),
      );
    });
  });

  ipcMain.handle("repair-backend-deps", async (event) => {
    const augmentedPath = buildAugmentedPath();
    const venvDir = backendRepairVenvDir();
    const venvPy = pythonForVenvDir(venvDir);
    const venvBinDir = path.dirname(venvPy);
    const send = (phase: string, line?: string, pct?: number) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send("backend-deps-progress", { phase, line, pct });
      }
    };
    const runStep = (cmd: string, args: string[], phase: string): Promise<number> =>
      new Promise((resolve) => {
        send(phase, `$ ${path.basename(cmd)} ${args.join(" ")}`);
        const proc = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PATH: augmentedPath, PIP_DISABLE_PIP_VERSION_CHECK: "1" }, shell: false });
        proc.stdout?.on("data", (c: Buffer) => { c.toString("utf-8").split("\n").forEach((l) => l.trim() && send(phase, l.trim())); });
        proc.stderr?.on("data", (c: Buffer) => { c.toString("utf-8").split("\n").forEach((l) => l.trim() && send(phase, l.trim())); });
        proc.on("close", (code) => resolve(code ?? 1));
        proc.on("error", (e) => { send(phase, String(e)); resolve(1); });
      });

    try {
      if (!fs.existsSync(venvPy)) {
        const basePy = findBasePython(augmentedPath, [userManagedVenvBinDir(), venvBinDir]);
        if (!basePy) {
          send("error", "未找到 Python 3.10+，无法创建虚拟环境。请先安装 Python。");
          return { ok: false, error: "no base python found" };
        }
        send("creating-venv", `使用 ${basePy} 创建 ${venvDir}`, 5);
        const code = await runStep(basePy, ["-m", "venv", venvDir], "creating-venv");
        if (code !== 0 || !fs.existsSync(venvPy)) {
          send("error", "创建虚拟环境失败");
          return { ok: false, error: "venv creation failed" };
        }
      }
      send("upgrading-pip", "升级 pip...", 20);
      await runStep(venvPy, ["-m", "pip", "install", "-q", "-U", "pip"], "upgrading-pip");
      const srcRoot = findAgenticxSourceRoot();
      const installLabel = srcRoot
        ? `从本地源码安装 agenticx[desktop-runtime]（${srcRoot}）…`
        : "从 PyPI 安装 agenticx[desktop-runtime]（chromadb、PDF 等）…";
      send("installing", installLabel, 35);
      const installArgs = srcRoot
        ? ["-m", "pip", "install", "-e", `${srcRoot}[desktop-runtime]`]
        : ["-m", "pip", "install", "agenticx[desktop-runtime]"];
      const installCode = await runStep(venvPy, installArgs, "installing");
      if (installCode !== 0) {
        send("error", "依赖安装失败，请查看上方日志");
        return { ok: false, error: "pip install failed" };
      }
      // PyPI 0.4.x desktop-runtime 可能尚未包含 socksio；SOCKS 代理下向量化必装。
      send("installing", "安装 SOCKS 代理依赖 socksio（向量化/Embedding）…", 72);
      const socksCode = await runStep(venvPy, ["-m", "pip", "install", "socksio>=1.0.0,<2"], "installing");
      if (socksCode !== 0) {
        send("error", "socksio 安装失败");
        return { ok: false, error: "socksio install failed" };
      }
      const verifySocks = await runStep(
        venvPy,
        ["-c", "import importlib; importlib.import_module('socksio')"],
        "installing",
      );
      if (verifySocks !== 0) {
        send("error", "socksio 安装后仍无法导入，请查看上方 pip 日志");
        return { ok: false, error: "socksio verify failed" };
      }
      send("done", "后端依赖修复完成。请完全退出并重启 Near 使其生效。", 100);
      return { ok: true, venvPython: venvPy };
    } catch (err) {
      send("error", String(err));
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("update-avatar", async (_event, payload: {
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
    default_provider?: string;
    default_model?: string;
    color?: string;
    portrait_style?: string;
  }) => {
    const { id, ...body } = payload;
    try {
      const resp = await fetch(`${getStudioUrl()}/api/avatars/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${text.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("delete-avatar", async (_event, id: string) => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/avatars/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("get-tools-status", async () => {
    try {
      const resp = await fetchStudioBackend("/api/tools/status");
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, tools: [], error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, tools: [], error: String(err) };
    }
  });

  ipcMain.handle("get-tools-registry", async () => {
    try {
      const resp = await fetchStudioBackend("/api/tools/registry");
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, tools: [], error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, tools: [], error: String(err) };
    }
  });

  ipcMain.handle("get-tools-policy", async () => {
    try {
      const resp = await fetchStudioBackend("/api/tools/policy");
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, tools_enabled: {}, tools_options: {}, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, tools_enabled: {}, tools_options: {}, error: String(err) };
    }
  });

  ipcMain.handle(
    "save-tools-policy",
    async (
      _event,
      payload: {
        tools_enabled?: Record<string, boolean>;
        tools_options?: Record<string, unknown>;
      },
    ) => {
    try {
      const body: Record<string, unknown> = { tools_enabled: payload?.tools_enabled ?? {} };
      if (payload && "tools_options" in payload) {
        body.tools_options = payload.tools_options;
      }
      const resp = await fetch(`${getStudioUrl()}/api/tools/policy`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-agx-desktop-token": getStudioToken(),
        },
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("install-tool", async (event, payload: { requestId: string; toolId: string }) => {
    const requestId = String(payload?.requestId || "").trim();
    const toolId = String(payload?.toolId || "").trim();
    if (!requestId) return { ok: false, error: "requestId is required" };
    if (!toolId) return { ok: false, error: "toolId is required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/tools/install`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-agx-desktop-token": getStudioToken(),
        },
        body: JSON.stringify({ tool_id: toolId }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        event.sender.send("tool-install-progress", {
          requestId,
          tool_id: toolId,
          phase: "error",
          percent: 0,
          message: `HTTP ${resp.status}: ${body.slice(0, 300)}`,
        });
        return { ok: false, error: `HTTP ${resp.status}` };
      }
      if (!resp.body) {
        event.sender.send("tool-install-progress", {
          requestId,
          tool_id: toolId,
          phase: "error",
          percent: 0,
          message: "Empty stream body",
        });
        return { ok: false, error: "Empty stream body" };
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      const flushChunk = (rawChunk: string) => {
        const lines = rawChunk.split("\n");
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of lines) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (eventName !== "progress" || dataLines.length === 0) return;
        const jsonText = dataLines.join("\n");
        try {
          const payloadData = JSON.parse(jsonText) as Record<string, unknown>;
          event.sender.send("tool-install-progress", {
            requestId,
            ...payloadData,
          });
        } catch (err) {
          event.sender.send("tool-install-progress", {
            requestId,
            tool_id: toolId,
            phase: "error",
            percent: 0,
            message: `Failed to parse install stream: ${String(err)}`,
          });
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() ?? "";
        for (const chunk of chunks) flushChunk(chunk);
      }
      const tail = buffer.trim();
      if (tail) flushChunk(tail);
      return { ok: true };
    } catch (err) {
      event.sender.send("tool-install-progress", {
        requestId,
        tool_id: toolId,
        phase: "error",
        percent: 0,
        message: String(err),
      });
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "create-session",
    async (
      _event,
      payload: {
        avatar_id?: string;
        name?: string;
        inherit_from_session_id?: string;
        session_mode?: "code_dev" | "daily_office";
        provider?: string;
        model?: string;
      }
    ) => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const b = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${b.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("rename-session", async (_event, payload: { sessionId: string; name: string }) => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/sessions/${encodeURIComponent(payload.sessionId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ name: payload.name }),
      });
      if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  const revokeSharesAfterLocalDelete = (sessionIds: readonly string[]) => {
    if (sessionIds.length === 0) return;
    // resolveCollabRoomDeps 作用域限于 registerEarlyIpc，此处同口径自解析 enterprise.base_url（禁止 ma 地址）。
    const cfg = loadAgxConfig();
    if (!hasEnterprisePat(cfg)) return;
    const baseUrl = normalizePortalBase(cfg.enterprise?.base_url);
    const token = String(cfg.enterprise?.token ?? "").trim();
    if (!baseUrl || !token) return;
    void revokeSharesForLocalSessions({ baseUrl, token, fetchImpl: proxyAwareFetch }, sessionIds)
      .catch(() => undefined); // 尽力而为：远程失败不改变本地删除结果，条目留在注册表待重试面
  };

  ipcMain.handle("delete-session", async (_event, sessionId: string) => {
    const sid = String(sessionId || "").trim();
    if (!sid) return { ok: false, error: "sessionId is required" };
    try {
      const resp = await fetch(
        `${getStudioUrl()}/api/session?session_id=${encodeURIComponent(sid)}`,
        {
          method: "DELETE",
          headers: { "x-agx-desktop-token": getStudioToken() },
        }
      );
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      const result = await resp.json();
      if (result?.ok !== false) {
        clearWechatDesktopBindingIfDeleted([sid]);
        revokeSharesAfterLocalDelete([sid]);
      }
      return result;
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("delete-sessions-batch", async (_event, sessionIds: string[]) => {
    const ids = Array.isArray(sessionIds)
      ? Array.from(new Set(sessionIds.map((id) => String(id || "").trim()).filter(Boolean)))
      : [];
    if (ids.length === 0) return { ok: true, deleted: [], failed: [] };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/sessions/batch-delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ session_ids: ids }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}`, deleted: [], failed: ids };
      }
      const result = (await resp.json()) as {
        ok?: boolean;
        deleted?: string[];
        failed?: string[];
      };
      if (result?.ok !== false) {
        const deleted =
          Array.isArray(result?.deleted) && result.deleted.length > 0
            ? result.deleted
            : ids.filter((sid) => !new Set((result?.failed ?? []).map((x) => String(x || "").trim())).has(sid));
        clearWechatDesktopBindingIfDeleted(deleted);
        revokeSharesAfterLocalDelete(deleted);
      }
      return result;
    } catch (err) {
      return { ok: false, error: String(err), deleted: [], failed: ids };
    }
  });

  ipcMain.handle("pin-session", async (_event, payload: { sessionId: string; pinned: boolean }) => {
    const sid = String(payload?.sessionId || "").trim();
    if (!sid) return { ok: false, error: "sessionId is required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/sessions/${encodeURIComponent(sid)}/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ pinned: !!payload.pinned }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("layout-get", async () => {
    const data = loadLayoutData();
    const theme = normalizeLayoutTheme(data.theme);
    return {
      ok: true,
      panes: Array.isArray(data.panes) ? data.panes : [],
      activePaneId: typeof data.activePaneId === "string" ? data.activePaneId : "",
      theme: theme ?? "",
      locale: normalizeLayoutLocale(data.locale) ?? "",
    };
  });

  ipcMain.handle("ui-prefs-set", async (_event, payload: { theme?: unknown; locale?: unknown }) => {
    try {
      const patch: Partial<LayoutFile> = {};
      const theme = normalizeLayoutTheme(payload?.theme);
      if (theme) patch.theme = theme;
      const locale = normalizeLayoutLocale(payload?.locale);
      if (locale) patch.locale = locale;
      if (!patch.theme && !patch.locale) return { ok: false, error: "invalid ui prefs" };
      saveLayoutData(patch);
      if (locale) {
        if (process.platform === "darwin") {
          Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate(locale)));
        }
        applyTrayMenu(locale);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("layout-set", async (_event, payload: { panes?: LayoutPaneSnapshot[]; activePaneId?: string }) => {
    try {
      const panes = Array.isArray(payload?.panes)
        ? payload.panes
            .map((p) => ({
              id: String(p?.id ?? "").trim(),
              avatarId: typeof p?.avatarId === "string" ? p.avatarId : null,
              sessionId: String(p?.sessionId ?? "").trim(),
              modelProvider: String(p?.modelProvider ?? "").trim(),
              modelName: String(p?.modelName ?? "").trim(),
            }))
            .filter((p) => p.id)
        : undefined;
      const activePaneId = String(payload?.activePaneId ?? "").trim();
      const patch: Partial<LayoutFile> = {};
      if (panes !== undefined) patch.panes = panes;
      if (activePaneId) patch.activePaneId = activePaneId;
      saveLayoutData(patch);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("set-session-model", async (_event, payload: { sessionId: string; provider: string; model: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    if (!sid) return { ok: false, error: "sessionId is required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/sessions/${encodeURIComponent(sid)}/model`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({
          provider: String(payload?.provider || "").trim(),
          model: String(payload?.model || "").trim(),
        }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("set-session-harness", async (_event, payload: { sessionId: string; harnessId: string | null; options?: Record<string, unknown> }) => {
    const sid = String(payload?.sessionId || "").trim();
    if (!sid) return { ok: false, error: "sessionId is required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/sessions/${encodeURIComponent(sid)}/harness`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({
          harness_id: payload?.harnessId ?? null,
          options: payload?.options ?? undefined,
        }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // Mid-session harness switch with context handoff (harness-control-surface SP5b).
  // Busy (turn in flight) fails with HTTP 409; plan failures fail with 400 and
  // the session keeps its previous binding (fail closed).
  ipcMain.handle("switch-session-harness", async (_event, payload: { sessionId: string; harnessId: string; strategy?: string; manualContext?: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    if (!sid) return { ok: false, error: "sessionId is required" };
    const harnessId = String(payload?.harnessId || "").trim();
    if (!harnessId) return { ok: false, error: "harnessId is required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/sessions/${encodeURIComponent(sid)}/harness/switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({
          harness_id: harnessId,
          strategy: payload?.strategy || undefined,
          manual_context: payload?.manualContext || undefined,
        }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("fork-session", async (_event, payload: { sessionId: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    if (!sid) return { ok: false, error: "sessionId is required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/sessions/${encodeURIComponent(sid)}/fork`, {
        method: "POST",
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("continue-from-message", async (_event, payload: { sessionId: string; messageId: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    const mid = String(payload?.messageId || "").trim();
    if (!sid) return { ok: false, error: "sessionId is required" };
    if (!mid) return { ok: false, error: "messageId is required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/sessions/${encodeURIComponent(sid)}/continue-from`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ message_id: mid }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("archive-sessions", async (_event, payload: { sessionId: string; avatarId?: string | null }) => {
    const sid = String(payload?.sessionId || "").trim();
    const avatarId = String(payload?.avatarId || "").trim();
    if (!sid) return { ok: false, error: "sessionId is required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/sessions/archive-before`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ session_id: sid, avatar_id: avatarId || undefined }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("list-taskspaces", async (_event, sessionId: string) => {
    const sid = String(sessionId || "").trim();
    if (!sid) return { ok: false, workspaces: [], error: "sessionId is required" };
    try {
      const resp = await fetch(
        `${getStudioUrl()}/api/taskspace/workspaces?session_id=${encodeURIComponent(sid)}`,
        {
          headers: { "x-agx-desktop-token": getStudioToken() },
        }
      );
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, workspaces: [], error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, workspaces: [], error: String(err) };
    }
  });

  ipcMain.handle("add-taskspace", async (_event, payload: { sessionId: string; path?: string; label?: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    const dirPath = String(payload?.path || "").trim();
    const label = String(payload?.label || "").trim();
    if (!sid) return { ok: false, error: "sessionId is required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/taskspace/workspaces`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ session_id: sid, path: dirPath || undefined, label: label || undefined }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("remove-taskspace", async (_event, payload: { sessionId: string; taskspaceId: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    const taskspaceId = String(payload?.taskspaceId || "").trim();
    if (!sid || !taskspaceId) return { ok: false, error: "sessionId and taskspaceId are required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/taskspace/workspaces`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ session_id: sid, taskspace_id: taskspaceId }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("choose-directory", async () => {
    if (remoteConfig) {
      return { ok: false, error: "远程模式不支持本地目录选择" };
    }
    const focused = BrowserWindow.getFocusedWindow() ?? mainWindow ?? null;
    try {
      const result = focused
        ? await dialog.showOpenDialog(focused, { properties: ["openDirectory"] })
        : await dialog.showOpenDialog({ properties: ["openDirectory"] });
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }
      return { ok: true, path: result.filePaths[0] };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("choose-files", async (_event, options?: { filters?: { name?: unknown; extensions?: unknown }[] }) => {
    if (remoteConfig) {
      return { ok: false, error: "远程模式不支持本地文件选择" };
    }
    const filters = Array.isArray(options?.filters)
      ? options.filters
          .map((filter) => ({
            name: String(filter?.name ?? "").trim(),
            extensions: (Array.isArray(filter?.extensions) ? filter.extensions : [])
              .map((ext) => String(ext).trim().replace(/^\./, ""))
              .filter(Boolean),
          }))
          .filter((filter) => filter.name && filter.extensions.length > 0)
      : [];
    const dialogOptions: Electron.OpenDialogOptions = { properties: ["openFile", "multiSelections"] };
    if (filters.length > 0) dialogOptions.filters = filters;
    const focused = BrowserWindow.getFocusedWindow() ?? mainWindow ?? null;
    try {
      const result = focused
        ? await dialog.showOpenDialog(focused, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, canceled: true, paths: [] as string[] };
      }
      return { ok: true, paths: result.filePaths };
    } catch (err) {
      return { ok: false, paths: [] as string[], error: String(err) };
    }
  });

  ipcMain.handle("list-taskspace-files", async (_event, payload: { sessionId: string; taskspaceId: string; path?: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    const taskspaceId = String(payload?.taskspaceId || "").trim();
    const relPath = String(payload?.path || ".").trim() || ".";
    if (!sid || !taskspaceId) return { ok: false, files: [], error: "sessionId and taskspaceId are required" };
    try {
      const query = `session_id=${encodeURIComponent(sid)}&taskspace_id=${encodeURIComponent(taskspaceId)}&path=${encodeURIComponent(relPath)}`;
      const resp = await fetch(`${getStudioUrl()}/api/taskspace/files?${query}`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, files: [], error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, files: [], error: String(err) };
    }
  });

  ipcMain.handle("read-taskspace-file", async (_event, payload: { sessionId: string; taskspaceId: string; path: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    const taskspaceId = String(payload?.taskspaceId || "").trim();
    const relPath = String(payload?.path || "").trim();
    if (!sid || !taskspaceId || !relPath) {
      return { ok: false, error: "sessionId, taskspaceId and path are required" };
    }
    try {
      const query = `session_id=${encodeURIComponent(sid)}&taskspace_id=${encodeURIComponent(taskspaceId)}&path=${encodeURIComponent(relPath)}`;
      const resp = await fetch(`${getStudioUrl()}/api/taskspace/file?${query}`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("load-session-messages", async (_event, sessionId: string) => {
    const sid = String(sessionId || "").trim();
    if (!sid) return { ok: false, messages: [], error: "sessionId is required" };
    const diskFull = readSessionMessagesFromDisk(configPath("sessions"), sid);
    if (diskFull) return diskFull;
    await waitForStudio(PRELOAD_READY_BUDGET_MS);
    return withFetchTimeout(
      (async () => {
        try {
          const resp = await fetch(
            `${getStudioUrl()}/api/session/messages?session_id=${encodeURIComponent(sid)}`,
            {
              headers: { "x-agx-desktop-token": getStudioToken() },
            }
          );
          if (!resp.ok) {
            const body = await resp.text().catch(() => "");
            return { ok: false, messages: [], error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
          }
          return await resp.json();
        } catch (err) {
          return { ok: false, messages: [], error: String(err) };
        }
      })(),
      { ok: false, messages: [], error: "timeout" },
      SESSION_MESSAGES_FETCH_TIMEOUT_MS
    );
  });

  ipcMain.handle(
    "load-session-messages-page",
    async (
      _event,
      sessionId: string,
      options: SessionMessagesPageOptions = {}
    ) => {
      const sid = String(sessionId || "").trim();
      if (!sid) return { ok: false, messages: [], error: "sessionId is required" };
      const wantTail =
        typeof options.tailRounds === "number" && Number.isFinite(options.tailRounds);
      if (wantTail) {
        const diskTail = readSessionMessagesTailFromDisk(configPath("sessions"), sid);
        if (diskTail) return diskTail;
      }
      await waitForStudio(PRELOAD_READY_BUDGET_MS);
      return withFetchTimeout(
        fetchSessionMessagesPageCore(sid, options),
        { ok: false, messages: [], error: "timeout" },
        SESSION_MESSAGES_FETCH_TIMEOUT_MS
      );
    }
  );

  ipcMain.handle("fork-avatar", async (_event, payload: { sessionId: string; name: string; role?: string }) => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/avatars/fork`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ session_id: payload.sessionId, name: payload.name, role: payload.role }),
      });
      if (!resp.ok) {
        const b = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${b.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("generate-avatar", async (_event, payload: { description: string }) => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/avatars/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const b = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${b.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("list-groups", async () => {
    await waitForStudio();
    return fetchListGroupsOnce();
  });

  ipcMain.handle("create-group", async (_event, payload: { name: string; avatar_ids: string[]; routing?: string }) => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/groups`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const b = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${b.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("update-group", async (_event, payload: { id: string; name?: string; avatar_ids?: string[]; routing?: string }) => {
    const { id, ...body } = payload;
    try {
      const resp = await fetch(`${getStudioUrl()}/api/groups/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        const b = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${b.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("delete-group", async (_event, id: string) => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/groups/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("load-email-config", async () => {
    const cfg = loadAgxConfig();
    return { ok: true, config: loadEmailConfigFromAgx(cfg) };
  });

  ipcMain.handle("load-computer-use-config", async () => {
    const cfg = loadAgxConfig();
    return { ok: true, config: { enabled: loadComputerUseEnabled(cfg) } };
  });

  ipcMain.handle("load-browser-control-config", async () => {
    const cfg = loadAgxConfig();
    return { ok: true, config: { enabled: loadBrowserControlEnabled(cfg) } };
  });

  ipcMain.handle("load-trinity-config", async () => {
    const cfg = loadAgxConfig();
    return { ok: true, config: loadTrinityConfig(cfg) };
  });

  ipcMain.handle("save-computer-use-config", async (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") return { ok: false, error: "invalid payload: object required" };
    const p = payload as { enabled?: unknown };
    let enabled: boolean;
    try {
      enabled = parseBooleanStrict(p.enabled, "enabled");
    } catch (err) {
      return { ok: false, error: String(err) };
    }
    try {
      const cfg = loadAgxConfig();
      const prevRaw = cfg.computer_use;
      const prev =
        prevRaw && typeof prevRaw === "object" && !Array.isArray(prevRaw)
          ? { ...(prevRaw as Record<string, unknown>) }
          : {};
      prev.enabled = enabled;
      cfg.computer_use = prev;
      saveAgxConfig(cfg);
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[save-computer-use-config]", err);
      return { ok: false, error: msg || "config_write_failed" };
    }
  });

  ipcMain.handle("save-browser-control-config", async (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") return { ok: false, error: "invalid payload: object required" };
    const p = payload as { enabled?: unknown };
    let enabled: boolean;
    try {
      enabled = parseBooleanStrict(p.enabled, "enabled");
    } catch (err) {
      return { ok: false, error: String(err) };
    }
    try {
      const cfg = loadAgxConfig();
      const prevRaw = cfg.browser_control;
      const prev =
        prevRaw && typeof prevRaw === "object" && !Array.isArray(prevRaw)
          ? { ...(prevRaw as Record<string, unknown>) }
          : {};
      prev.enabled = enabled;
      cfg.browser_control = prev;
      saveAgxConfig(cfg);
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[save-browser-control-config]", err);
      return { ok: false, error: msg || "config_write_failed" };
    }
  });

  ipcMain.handle("save-trinity-config", async (_event, payload: unknown) => {
    const checked = validateTrinityConfigPayload(payload);
    if (!checked.ok) return { ok: false, error: checked.error };
    try {
      const cfg = loadAgxConfig();
      const root = cfg as Record<string, unknown>;
      root.agent_harness_trinity = { ...checked.config };
      saveAgxConfig(cfg);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("load-turn-archive-config", async () => {
    const cfg = loadAgxConfig();
    return { ok: true, config: loadTurnArchiveConfig(cfg) };
  });

  ipcMain.handle("save-turn-archive-config", async (_event, payload: unknown) => {
    const checked = validateTurnArchiveConfigPayload(payload);
    if (!checked.ok) return { ok: false, error: checked.error };
    try {
      const cfg = loadAgxConfig();
      const root = cfg as Record<string, unknown>;
      const prevMemory = root.memory;
      const mergedMemory =
        prevMemory && typeof prevMemory === "object" && !Array.isArray(prevMemory)
          ? { ...(prevMemory as Record<string, unknown>) }
          : {};
      mergedMemory.turn_archive = { ...checked.config };
      root.memory = mergedMemory;
      saveAgxConfig(cfg);
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[save-turn-archive-config]", err);
      return { ok: false, error: msg || "config_write_failed" };
    }
  });

  ipcMain.handle("load-automation-config", async () => {
    const cfg = loadAgxConfig();
    return { ok: true, config: loadAutomationConfigFromAgx(cfg) };
  });

  ipcMain.handle("save-automation-config", async (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") return { ok: false, error: "invalid payload: object required" };
    const p = payload as Record<string, unknown>;
    const keys = [
      "prevent_sleep",
      "open_at_login",
      "desktop_notify",
      "desktop_sound",
      "notify_bootstrapped",
    ] as const;
    try {
      const cfg = loadAgxConfig();
      const root = cfg as Record<string, unknown>;
      const loaded = loadAutomationConfigFromAgx(cfg);
      const merged: AutomationConfig = { ...loaded };
      for (const key of keys) {
        if (p[key] !== undefined) {
          merged[key] = parseBooleanStrict(p[key], key);
        }
      }
      const prev = root.automation;
      root.automation = {
        ...(prev && typeof prev === "object" && !Array.isArray(prev)
          ? (prev as Record<string, unknown>)
          : {}),
        ...merged,
      };
      saveAgxConfig(cfg);
      applyPreventSleepFromConfig(cfg);
      applyLoginItemFromConfig(cfg);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  const clampStallDetectSeconds = (raw: unknown) => {
    const envDetect = process.env.AGX_STALL_DETECT_SILENCE_SECONDS;
    const n =
      envDetect !== undefined ? Number(envDetect) : Number(raw ?? 90);
    if (!Number.isFinite(n)) return 90;
    return Math.max(30, Math.min(300, Math.round(n)));
  };

  const readUnattendedRuntime = (raw: Record<string, unknown>) => {
    const nested =
      raw.unattended && typeof raw.unattended === "object" && !Array.isArray(raw.unattended)
        ? (raw.unattended as Record<string, unknown>)
        : {};
    const pick = (key: string, flatKey: string, fallback: unknown) =>
      nested[key] ?? raw[flatKey] ?? fallback;
    const maxCont = Number(pick("max_continuations_per_session", "unattended_max_continuations_per_session", 20));
    const maxHours = Number(pick("max_wall_clock_hours", "unattended_max_wall_clock_hours", 6));
    const stallAfter = Number(pick("stall_continue_after_seconds", "unattended_stall_continue_after_seconds", 120));
    return {
      unattended_enabled: Boolean(pick("enabled", "unattended_enabled", false)),
      unattended_max_continuations_per_session: Number.isFinite(maxCont)
        ? Math.max(1, Math.min(100, Math.round(maxCont)))
        : 20,
      unattended_max_wall_clock_hours: Number.isFinite(maxHours)
        ? Math.max(0.5, Math.min(48, maxHours))
        : 6,
      unattended_stall_continue_after_seconds: Number.isFinite(stallAfter)
        ? Math.max(30, Math.min(600, Math.round(stallAfter)))
        : 120,
      unattended_auto_resume_exhausted: Boolean(
        pick("auto_resume_exhausted", "unattended_auto_resume_exhausted", true),
      ),
      unattended_auto_resume_interrupted: Boolean(
        pick("auto_resume_interrupted", "unattended_auto_resume_interrupted", true),
      ),
    };
  };

  const readStallNudgeRuntime = (raw: Record<string, unknown>) => {
    const detectSec = clampStallDetectSeconds(raw.stall_detect_silence_seconds);
    const envEnabled = process.env.AGX_STALL_AUTO_NUDGE_ENABLED;
    const envAfter = process.env.AGX_STALL_AUTO_NUDGE_AFTER_SECONDS;
    const envMax = process.env.AGX_STALL_AUTO_NUDGE_MAX_PER_SESSION;
    const enabledFromEnv =
      envEnabled === "1" ? true : envEnabled === "0" ? false : undefined;
    const afterRaw = envAfter !== undefined ? Number(envAfter) : Number(raw.stall_auto_nudge_after_seconds ?? 120);
    const maxRaw = envMax !== undefined ? Number(envMax) : Number(raw.stall_auto_nudge_max_per_session ?? 2);
    let afterSec = Number.isFinite(afterRaw)
      ? Math.max(60, Math.min(300, Math.round(afterRaw)))
      : 120;
    if (afterSec < detectSec) afterSec = detectSec;
    return {
      stall_detect_silence_seconds: detectSec,
      stall_auto_nudge_enabled:
        enabledFromEnv !== undefined
          ? enabledFromEnv
          : Boolean(raw.stall_auto_nudge_enabled ?? false),
      stall_auto_nudge_after_seconds: afterSec,
      stall_auto_nudge_max_per_session: Number.isFinite(maxRaw)
        ? Math.max(1, Math.min(5, Math.round(maxRaw)))
        : 2,
    };
  };

  // LLM round-timeout patience mode (Cursor-style wait + auto resume).
  // The backend honors AGX_LLM_STALL_PATIENCE_* env overrides at call time;
  // these keys are the persisted config.yaml runtime.* source.
  const readStallPatienceRuntime = (raw: Record<string, unknown>) => {
    const maxRaw = Number(raw.llm_stall_patience_max_attempts ?? 3);
    const budgetRaw = Number(raw.llm_stall_patience_budget_seconds ?? 900);
    return {
      llm_stall_patience_enabled: Boolean(raw.llm_stall_patience_enabled ?? true),
      llm_stall_patience_max_attempts: Number.isFinite(maxRaw)
        ? Math.max(1, Math.min(10, Math.round(maxRaw)))
        : 3,
      llm_stall_patience_budget_seconds: Number.isFinite(budgetRaw)
        ? Math.max(60, Math.min(3600, Math.round(budgetRaw)))
        : 900,
    };
  };

  const readTokenBudgetRuntime = (raw: Record<string, unknown>) => {
    const nested =
      raw.token_budget && typeof raw.token_budget === "object" && !Array.isArray(raw.token_budget)
        ? (raw.token_budget as Record<string, unknown>)
        : {};
    const sessionRaw = Number(nested.max_tokens_per_session ?? raw.max_tokens_per_session ?? 500_000);
    const turnRaw = Number(nested.max_tokens_per_turn ?? raw.max_tokens_per_turn ?? 100_000);
    return {
      max_tokens_per_session: Number.isFinite(sessionRaw)
        ? Math.max(100_000, Math.min(5_000_000, Math.round(sessionRaw)))
        : 500_000,
      max_tokens_per_turn: Number.isFinite(turnRaw)
        ? Math.max(50_000, Math.min(1_000_000, Math.round(turnRaw)))
        : 100_000,
    };
  };

  ipcMain.handle("load-runtime-config", async () => {
    try {
      const cfg = loadAgxConfig();
      const rt = cfg.runtime;
      const raw = rt && typeof rt === "object" && !Array.isArray(rt)
        ? (rt as Record<string, unknown>)
        : {};
      const val = Number(raw.max_tool_rounds ?? 30);
      const taskspacesVal = Number(raw.max_taskspaces ?? 20);
      const toolSearchRaw =
        raw.tool_search && typeof raw.tool_search === "object" && !Array.isArray(raw.tool_search)
          ? (raw.tool_search as Record<string, unknown>)
          : {};
      let toolSearchMode = String(toolSearchRaw.mode ?? "off").trim().toLowerCase();
      if (toolSearchMode !== "off" && toolSearchMode !== "auto" && toolSearchMode !== "always") {
        toolSearchMode = "off";
      }
      const thresholdRaw = Number(toolSearchRaw.auto_schema_token_threshold ?? 6000);
      const toolSearchThreshold = Number.isFinite(thresholdRaw)
        ? Math.max(1000, Math.min(50000, Math.round(thresholdRaw)))
        : 6000;
      let toolSearchStrategy = String(toolSearchRaw.threshold_strategy ?? "adaptive")
        .trim()
        .toLowerCase();
      if (toolSearchStrategy !== "adaptive" && toolSearchStrategy !== "manual") {
        toolSearchStrategy = "adaptive";
      }
      const ratioRaw = Number(toolSearchRaw.context_budget_ratio ?? 0.05);
      const toolSearchRatio = Number.isFinite(ratioRaw)
        ? Math.max(0.01, Math.min(0.25, ratioRaw))
        : 0.05;
      return {
        ok: true,
        max_tool_rounds: Number.isFinite(val) ? Math.max(10, Math.min(120, val)) : 30,
        max_taskspaces: Number.isFinite(taskspacesVal)
          ? Math.max(5, Math.min(100, Math.round(taskspacesVal)))
          : 20,
        auto_resume_on_exhaustion: Boolean(raw.auto_resume_on_exhaustion ?? false),
        max_auto_resumes: Math.max(0, Math.min(10, Number(raw.max_auto_resumes ?? 3))),
        tool_search_mode: toolSearchMode,
        tool_search_auto_schema_token_threshold: toolSearchThreshold,
        tool_search_threshold_strategy: toolSearchStrategy,
        tool_search_context_budget_ratio: toolSearchRatio,
        ...readStallNudgeRuntime(raw),
        ...readStallPatienceRuntime(raw),
        ...readUnattendedRuntime(raw),
        ...readTokenBudgetRuntime(raw),
        live_reattach_enabled: Boolean(raw.live_reattach_enabled ?? true),
        ops_tools_enabled: readOpsToolsEnabled(cfg),
        async_tools_enabled: readAsyncToolsEnabled(cfg),
        async_patience: readAsyncPatience(cfg),
        async_tool_patience: readAsyncToolPatience(cfg),
      };
    } catch (err) {
      return {
        ok: false,
        error: String(err),
        max_tool_rounds: 30,
        max_taskspaces: 20,
        tool_search_mode: "off",
        tool_search_auto_schema_token_threshold: 6000,
        tool_search_threshold_strategy: "adaptive",
        tool_search_context_budget_ratio: 0.05,
        auto_resume_on_exhaustion: false,
        max_auto_resumes: 3,
        stall_detect_silence_seconds: 90,
        stall_auto_nudge_enabled: false,
        stall_auto_nudge_after_seconds: 120,
        stall_auto_nudge_max_per_session: 2,
        llm_stall_patience_enabled: true,
        llm_stall_patience_max_attempts: 3,
        llm_stall_patience_budget_seconds: 900,
        unattended_enabled: false,
        unattended_max_continuations_per_session: 20,
        unattended_max_wall_clock_hours: 6,
        unattended_stall_continue_after_seconds: 120,
        unattended_auto_resume_exhausted: true,
        unattended_auto_resume_interrupted: true,
        max_tokens_per_session: 500_000,
        max_tokens_per_turn: 100_000,
        live_reattach_enabled: true,
        ops_tools_enabled: true,
        async_tools_enabled: true,
        async_patience: "15s",
        async_tool_patience: {},
      };
    }
  });

  ipcMain.handle("save-runtime-config", async (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") return { ok: false, error: "invalid payload" };
    const p = payload as Record<string, unknown>;
    try {
      const cfg = loadAgxConfig();
      const root = cfg as Record<string, unknown>;
      const prev = root.runtime;
      const merged = prev && typeof prev === "object" && !Array.isArray(prev)
        ? { ...(prev as Record<string, unknown>) }
        : {};
      if (p.max_tool_rounds !== undefined) {
        const v = Number(p.max_tool_rounds);
        if (!Number.isFinite(v)) return { ok: false, error: "max_tool_rounds must be a number" };
        merged.max_tool_rounds = Math.max(10, Math.min(120, Math.round(v)));
      }
      if (p.max_taskspaces !== undefined) {
        const v = Number(p.max_taskspaces);
        if (!Number.isFinite(v)) return { ok: false, error: "max_taskspaces must be a number" };
        merged.max_taskspaces = Math.max(5, Math.min(100, Math.round(v)));
      }
      if (p.auto_resume_on_exhaustion !== undefined) {
        merged.auto_resume_on_exhaustion = Boolean(p.auto_resume_on_exhaustion);
      }
      if (p.max_auto_resumes !== undefined) {
        const v = Number(p.max_auto_resumes);
        if (Number.isFinite(v)) merged.max_auto_resumes = Math.max(0, Math.min(10, Math.round(v)));
      }
      if (p.stall_detect_silence_seconds !== undefined) {
        merged.stall_detect_silence_seconds = clampStallDetectSeconds(
          p.stall_detect_silence_seconds,
        );
      }
      const detectSec = clampStallDetectSeconds(merged.stall_detect_silence_seconds);
      merged.stall_detect_silence_seconds = detectSec;
      if (p.stall_auto_nudge_enabled !== undefined) {
        merged.stall_auto_nudge_enabled = Boolean(p.stall_auto_nudge_enabled);
      }
      if (p.stall_auto_nudge_after_seconds !== undefined) {
        const v = Number(p.stall_auto_nudge_after_seconds);
        if (Number.isFinite(v)) {
          let after = Math.max(60, Math.min(300, Math.round(v)));
          if (after < detectSec) after = detectSec;
          merged.stall_auto_nudge_after_seconds = after;
        }
      } else if (
        Number(merged.stall_auto_nudge_after_seconds) > 0 &&
        Number(merged.stall_auto_nudge_after_seconds) < detectSec
      ) {
        merged.stall_auto_nudge_after_seconds = detectSec;
      }
      if (p.stall_auto_nudge_max_per_session !== undefined) {
        const v = Number(p.stall_auto_nudge_max_per_session);
        if (Number.isFinite(v)) {
          merged.stall_auto_nudge_max_per_session = Math.max(1, Math.min(5, Math.round(v)));
        }
      }
      if (p.llm_stall_patience_enabled !== undefined) {
        merged.llm_stall_patience_enabled = Boolean(p.llm_stall_patience_enabled);
      }
      if (p.llm_stall_patience_max_attempts !== undefined) {
        const v = Number(p.llm_stall_patience_max_attempts);
        if (Number.isFinite(v)) {
          merged.llm_stall_patience_max_attempts = Math.max(1, Math.min(10, Math.round(v)));
        }
      }
      if (p.llm_stall_patience_budget_seconds !== undefined) {
        const v = Number(p.llm_stall_patience_budget_seconds);
        if (Number.isFinite(v)) {
          merged.llm_stall_patience_budget_seconds = Math.max(60, Math.min(3600, Math.round(v)));
        }
      }
      const unattendedPrev =
        merged.unattended && typeof merged.unattended === "object" && !Array.isArray(merged.unattended)
          ? { ...(merged.unattended as Record<string, unknown>) }
          : {};
      const unattendedMerged: Record<string, unknown> = { ...unattendedPrev };
      if (p.unattended_enabled !== undefined) {
        unattendedMerged.enabled = Boolean(p.unattended_enabled);
      }
      if (p.unattended_max_continuations_per_session !== undefined) {
        const v = Number(p.unattended_max_continuations_per_session);
        if (Number.isFinite(v)) {
          unattendedMerged.max_continuations_per_session = Math.max(1, Math.min(100, Math.round(v)));
        }
      }
      if (p.unattended_max_wall_clock_hours !== undefined) {
        const v = Number(p.unattended_max_wall_clock_hours);
        if (Number.isFinite(v)) {
          unattendedMerged.max_wall_clock_hours = Math.max(0.5, Math.min(48, v));
        }
      }
      if (p.unattended_stall_continue_after_seconds !== undefined) {
        const v = Number(p.unattended_stall_continue_after_seconds);
        if (Number.isFinite(v)) {
          unattendedMerged.stall_continue_after_seconds = Math.max(30, Math.min(600, Math.round(v)));
        }
      }
      if (p.unattended_auto_resume_exhausted !== undefined) {
        unattendedMerged.auto_resume_exhausted = Boolean(p.unattended_auto_resume_exhausted);
      }
      if (p.unattended_auto_resume_interrupted !== undefined) {
        unattendedMerged.auto_resume_interrupted = Boolean(p.unattended_auto_resume_interrupted);
      }
      if (Object.keys(unattendedMerged).length > 0) {
        merged.unattended = unattendedMerged;
      }
      const tokenBudgetPrev =
        merged.token_budget && typeof merged.token_budget === "object" && !Array.isArray(merged.token_budget)
          ? { ...(merged.token_budget as Record<string, unknown>) }
          : {};
      const tokenBudgetMerged: Record<string, unknown> = { ...tokenBudgetPrev };
      if (p.max_tokens_per_session !== undefined) {
        const v = Number(p.max_tokens_per_session);
        if (!Number.isFinite(v)) return { ok: false, error: "max_tokens_per_session must be a number" };
        tokenBudgetMerged.max_tokens_per_session = Math.max(100_000, Math.min(5_000_000, Math.round(v)));
      }
      if (p.max_tokens_per_turn !== undefined) {
        const v = Number(p.max_tokens_per_turn);
        if (!Number.isFinite(v)) return { ok: false, error: "max_tokens_per_turn must be a number" };
        tokenBudgetMerged.max_tokens_per_turn = Math.max(50_000, Math.min(1_000_000, Math.round(v)));
      }
      if (Object.keys(tokenBudgetMerged).length > 0) {
        merged.token_budget = tokenBudgetMerged;
      }
      if (
        p.tool_search_mode !== undefined ||
        p.tool_search_auto_schema_token_threshold !== undefined ||
        p.tool_search_threshold_strategy !== undefined ||
        p.tool_search_context_budget_ratio !== undefined
      ) {
        const prevTs =
          merged.tool_search && typeof merged.tool_search === "object" && !Array.isArray(merged.tool_search)
            ? { ...(merged.tool_search as Record<string, unknown>) }
            : {};
        if (p.tool_search_mode !== undefined) {
          const mode = String(p.tool_search_mode).trim().toLowerCase();
          if (mode !== "off" && mode !== "auto" && mode !== "always") {
            return { ok: false, error: "tool_search_mode must be off|auto|always" };
          }
          prevTs.mode = mode;
        }
        if (p.tool_search_auto_schema_token_threshold !== undefined) {
          const v = Number(p.tool_search_auto_schema_token_threshold);
          if (!Number.isFinite(v)) {
            return { ok: false, error: "tool_search_auto_schema_token_threshold must be a number" };
          }
          prevTs.auto_schema_token_threshold = Math.max(1000, Math.min(50000, Math.round(v)));
        }
        if (p.tool_search_threshold_strategy !== undefined) {
          const strategy = String(p.tool_search_threshold_strategy).trim().toLowerCase();
          if (strategy !== "adaptive" && strategy !== "manual") {
            return { ok: false, error: "tool_search_threshold_strategy must be adaptive|manual" };
          }
          prevTs.threshold_strategy = strategy;
        }
        if (p.tool_search_context_budget_ratio !== undefined) {
          const r = Number(p.tool_search_context_budget_ratio);
          if (!Number.isFinite(r)) {
            return { ok: false, error: "tool_search_context_budget_ratio must be a number" };
          }
          prevTs.context_budget_ratio = Math.max(0.01, Math.min(0.25, r));
        }
        if (prevTs.mode === undefined) prevTs.mode = "off";
        if (prevTs.auto_schema_token_threshold === undefined) {
          prevTs.auto_schema_token_threshold = 6000;
        }
        if (prevTs.threshold_strategy === undefined) prevTs.threshold_strategy = "adaptive";
        if (prevTs.context_budget_ratio === undefined) prevTs.context_budget_ratio = 0.05;
        merged.tool_search = prevTs;
      }
      if (p.ops_tools_enabled !== undefined) {
        const prevOps =
          root.ops && typeof root.ops === "object" && !Array.isArray(root.ops)
            ? { ...(root.ops as Record<string, unknown>) }
            : {};
        prevOps.tools_enabled = Boolean(p.ops_tools_enabled);
        root.ops = prevOps;
      }
      if (p.async_tools_enabled !== undefined) {
        const prevAsync =
          root.async_tools && typeof root.async_tools === "object" && !Array.isArray(root.async_tools)
            ? { ...(root.async_tools as Record<string, unknown>) }
            : {};
        prevAsync.enabled = Boolean(p.async_tools_enabled);
        root.async_tools = prevAsync;
      }
      if (p.async_patience !== undefined) {
        const v = String(p.async_patience).trim().toLowerCase();
        if (!ASYNC_PATIENCE_VALUES.has(v)) return { ok: false, error: "async_patience invalid" };
        const prevAsync =
          root.async_tools && typeof root.async_tools === "object" && !Array.isArray(root.async_tools)
            ? { ...(root.async_tools as Record<string, unknown>) }
            : {};
        prevAsync.patience = v;
        root.async_tools = prevAsync;
      }
      if (p.async_tool_patience !== undefined) {
        if (!p.async_tool_patience || typeof p.async_tool_patience !== "object" || Array.isArray(p.async_tool_patience)) {
          return { ok: false, error: "async_tool_patience must be an object" };
        }
        const validated = validateAsyncToolPatience(p.async_tool_patience);
        const prevAsync =
          root.async_tools && typeof root.async_tools === "object" && !Array.isArray(root.async_tools)
            ? { ...(root.async_tools as Record<string, unknown>) }
            : {};
        if (Object.keys(validated).length > 0) {
          prevAsync.tool_patience = validated;
        } else {
          delete prevAsync.tool_patience;
        }
        root.async_tools = prevAsync;
      }
      root.runtime = merged;
      saveAgxConfig(cfg);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("load-code-index-config", async () => {
    try {
      const cfg = loadAgxConfig();
      const raw = cfg.code_index;
      const ci = raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
      const sem =
        ci.semble && typeof ci.semble === "object" && !Array.isArray(ci.semble)
          ? (ci.semble as Record<string, unknown>)
          : {};
      return {
        ok: true,
        config: {
          enabled: Boolean(ci.enabled ?? false),
          backend: String(ci.backend ?? "semble"),
          preload_model: Boolean(ci.preload_model ?? false),
          max_index_memory_mb: Number(ci.max_index_memory_mb ?? 1024) || 1024,
          semble: {
            search_mode: String(sem.search_mode ?? "hybrid"),
            default_top_k: Number(sem.default_top_k ?? 10) || 10,
            include_text_files: Boolean(sem.include_text_files ?? false),
            model: String(sem.model ?? "minishlab/potion-code-16M"),
          },
        },
      };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("save-code-index-config", async (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") return { ok: false, error: "invalid payload" };
    const p = payload as Record<string, unknown>;
    try {
      const cfg = loadAgxConfig();
      const root = cfg as Record<string, unknown>;
      const prev = root.code_index;
      const merged =
        prev && typeof prev === "object" && !Array.isArray(prev)
          ? { ...(prev as Record<string, unknown>) }
          : {};
      if (p.enabled !== undefined) merged.enabled = Boolean(p.enabled);
      if (p.backend !== undefined) merged.backend = String(p.backend);
      if (p.preload_model !== undefined) merged.preload_model = Boolean(p.preload_model);
      if (p.max_index_memory_mb !== undefined) {
        const v = Number(p.max_index_memory_mb);
        if (Number.isFinite(v)) merged.max_index_memory_mb = Math.max(128, Math.min(8192, Math.round(v)));
      }
      if (p.semble && typeof p.semble === "object" && !Array.isArray(p.semble)) {
        const semPrev =
          merged.semble && typeof merged.semble === "object" && !Array.isArray(merged.semble)
            ? { ...(merged.semble as Record<string, unknown>) }
            : {};
        merged.semble = { ...semPrev, ...(p.semble as Record<string, unknown>) };
      }
      root.code_index = merged;
      saveAgxConfig(cfg);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("open-code-index-model-cache", async () => {
    const dir = path.join(os.homedir(), ".cache", "huggingface", "hub");
    try {
      fs.mkdirSync(dir, { recursive: true });
      await shell.openPath(dir);
      return { ok: true, path: dir };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // ── Automation Tasks CRUD ──

  ipcMain.handle("workspace-perf-log", async (_event, payload: unknown) => {
    appendWorkspacePerfLog(payload);
    return { ok: true, path: configPath("logs", "workspace-perf.log") };
  });

  ipcMain.handle("confirm-dialog", async (_event, payload: unknown) => {
    const p = (payload && typeof payload === "object")
      ? (payload as {
          title?: unknown;
          message?: unknown;
          detail?: unknown;
          confirmText?: unknown;
          cancelText?: unknown;
          destructive?: unknown;
        })
      : {};
    const title = String(p.title ?? "").trim() || "确认操作";
    const message = String(p.message ?? "").trim() || "请确认是否继续";
    const detail = String(p.detail ?? "").trim();
    const confirmText = String(p.confirmText ?? "").trim() || "确认";
    const cancelText = String(p.cancelText ?? "").trim() || "取消";
    const destructive = Boolean(p.destructive);
    try {
      const focused = BrowserWindow.getFocusedWindow() ?? mainWindow ?? null;
      const iconPath = app.isPackaged
        ? path.join(process.resourcesPath, "assets", "icon.png")
        : path.resolve(process.cwd(), "assets", "icon.png");
      // Destructive: use OS warning style (yellow triangle + exclamation on Windows/Linux; NSAlert
      // warning on macOS). Do not pass app icon — custom SVG rasterization often fails and falls
      // back to the app logo.
      const options: Electron.MessageBoxOptions = {
        type: destructive ? "warning" : "question",
        title,
        message,
        detail: detail || undefined,
        buttons: [cancelText, confirmText],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      };
      if (!destructive && fs.existsSync(iconPath)) {
        options.icon = nativeImage.createFromPath(iconPath);
      }
      const { response } = focused
        ? await dialog.showMessageBox(focused, options)
        : await dialog.showMessageBox(options);
      return { ok: true, confirmed: response === 1 };
    } catch (err) {
      return { ok: false, confirmed: false, error: String(err) };
    }
  });

  ipcMain.handle("export-messages-pdf", async (_event, payload: unknown) => {
    const p =
      payload && typeof payload === "object"
        ? (payload as { html?: unknown; defaultFileName?: unknown })
        : {};
    const html = typeof p.html === "string" ? p.html : "";
    const defaultFileName = String(p.defaultFileName ?? "Near对话.pdf").trim() || "Near对话.pdf";
    if (!html) return { ok: false, canceled: false, error: "empty html" };

    const focused = BrowserWindow.getFocusedWindow() ?? mainWindow ?? null;
    const defaultPath = path.join(app.getPath("downloads"), defaultFileName);
    const saveRes = focused
      ? await dialog.showSaveDialog(focused, {
          defaultPath,
          filters: [{ name: "PDF", extensions: ["pdf"] }],
        })
      : await dialog.showSaveDialog({
          defaultPath,
          filters: [{ name: "PDF", extensions: ["pdf"] }],
        });
    if (saveRes.canceled || !saveRes.filePath) return { ok: true, canceled: true };

    const targetPath = saveRes.filePath;
    let tmpHtmlPath = "";
    let offscreen: BrowserWindow | null = null;
    try {
      tmpHtmlPath = path.join(
        os.tmpdir(),
        `agx-export-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.html`,
      );
      fs.writeFileSync(tmpHtmlPath, html, "utf-8");
      offscreen = new BrowserWindow({
        show: false,
        webPreferences: { javascript: false, sandbox: true, contextIsolation: true },
      });
      await offscreen.loadFile(tmpHtmlPath);
      // Give Chromium time to lay out tall markdown / inlined SVG before print.
      // 150ms was too short for large show_widget graphics and could drop trailing pages.
      await new Promise((resolve) => setTimeout(resolve, 400));
      const pdfBuffer = await offscreen.webContents.printToPDF({
        pageSize: "A4",
        printBackground: true,
        margins: { top: 0.39, bottom: 0.39, left: 0.39, right: 0.39 },
      });
      fs.writeFileSync(targetPath, pdfBuffer);
      return { ok: true, canceled: false, path: targetPath };
    } catch (err) {
      return { ok: false, canceled: false, error: String(err).slice(0, 200) };
    } finally {
      if (offscreen && !offscreen.isDestroyed()) offscreen.destroy();
      if (tmpHtmlPath) {
        try {
          fs.unlinkSync(tmpHtmlPath);
        } catch {
          // ignore cleanup failures
        }
      }
    }
  });

  ipcMain.handle("load-automation-tasks", async () => {
    try {
      return { ok: true, tasks: loadAutomationTasks() };
    } catch (err) {
      return { ok: false, error: String(err), tasks: [] };
    }
  });

  ipcMain.handle("save-automation-task", async (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") return { ok: false, error: "invalid payload" };
    const task = payload as AutomationTaskData;
    const id = String(task.id ?? "").trim();
    const name = String(task.name ?? "").trim();
    if (!id || !name) return { ok: false, error: "task must have id and name" };
    task.id = id;
    task.name = name;
    const flowAction = readAutomationFlowAction(task.action);
    if (flowAction) task.action = flowAction;
    else delete task.action;
    const wsTrim = String(task.workspace ?? "").trim();
    // 未指定 workspace → 独占目录 crontask/<id>；指定 → 用户目录。执行时 task.workspace 会挂到会话 taskspace。
    if (!wsTrim) {
      const dir = defaultAutomationCrontaskPath(id);
      task.workspace = dir;
      try {
        fs.mkdirSync(configPath("crontask"), { recursive: true });
        fs.mkdirSync(dir, { recursive: true });
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    } else {
      try {
        fs.mkdirSync(wsTrim, { recursive: true });
      } catch {
        /* best-effort */
      }
    }
    try {
      const tasks = loadAutomationTasks();
      const idx = tasks.findIndex((t) => t.id === task.id);
      if (idx >= 0) {
        tasks[idx] = applyUserEnableToggle(tasks[idx], task);
      } else {
        tasks.unshift(task);
      }
      saveAutomationTasks(tasks);
      automationScheduler.reload();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("delete-automation-task", async (_event, payload: unknown) => {
    let taskId = "";
    let removeCrontaskDir = false;
    if (typeof payload === "string") {
      taskId = payload.trim();
    } else if (payload && typeof payload === "object") {
      const p = payload as { taskId?: unknown; removeCrontaskDir?: unknown };
      taskId = String(p.taskId ?? "").trim();
      removeCrontaskDir = Boolean(p.removeCrontaskDir);
    }
    if (!taskId) return { ok: false, error: "taskId required" };
    try {
      if (removeCrontaskDir) {
        const crontaskPath = path.resolve(defaultAutomationCrontaskPath(taskId));
        const root = path.resolve(configPath("crontask"));
        if (fs.existsSync(crontaskPath) && crontaskPath !== root && crontaskPath.startsWith(root + path.sep)) {
          fs.rmSync(crontaskPath, { recursive: true, force: true });
        }
      }
      const tasks = loadAutomationTasks().filter((t) => t.id !== taskId);
      saveAutomationTasks(tasks);
      automationScheduler.reload();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("automation-crontask-dir-info", async (_event, taskId: unknown) => {
    const id = typeof taskId === "string" ? taskId.trim() : "";
    if (!id) return { ok: false, path: "", exists: false };
    const p = defaultAutomationCrontaskPath(id);
    try {
      return { ok: true, path: p, exists: fs.existsSync(p) };
    } catch {
      return { ok: true, path: p, exists: false };
    }
  });

  ipcMain.handle("read-automation-task-log", async (_event, payload: unknown) => {
    let id = "";
    let tail = 200;
    if (typeof payload === "string") {
      id = payload.trim();
    } else if (payload && typeof payload === "object") {
      const p = payload as { taskId?: unknown; tail?: unknown };
      id = String(p.taskId ?? "").trim();
      const t = Number(p.tail ?? 200);
      if (Number.isFinite(t) && t > 0) tail = Math.min(2000, Math.floor(t));
    }
    if (!id) return { ok: false, error: "taskId required", path: "", lines: [] };
    const file = automationLogPath(id);
    try {
      if (!fs.existsSync(file)) {
        return { ok: true, path: file, lines: [], empty: true };
      }
      const raw = fs.readFileSync(file, "utf-8");
      const all = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const slice = all.slice(Math.max(0, all.length - tail));
      return { ok: true, path: file, lines: slice, truncated: all.length > slice.length };
    } catch (err) {
      return { ok: false, error: String(err), path: file, lines: [] };
    }
  });

  ipcMain.handle("cancel-automation-task-run", async (_event, taskId: unknown) => {
    const id = typeof taskId === "string" ? taskId.trim() : "";
    if (!id) return { ok: false, error: "taskId required" };
    automationRunUserCancelled.add(id);
    const c = automationRunControllers.get(id);
    if (c) {
      try {
        c.abort();
      } catch {
        /* ignore */
      }
    }
    return { ok: true };
  });

  ipcMain.handle("run-automation-task-now", async (_event, payload: unknown) => {
    let taskId = "";
    let sessionOverride = "";
    if (typeof payload === "string") {
      taskId = payload.trim();
    } else if (payload && typeof payload === "object") {
      const p = payload as { taskId?: unknown; sessionId?: unknown };
      taskId = String(p.taskId ?? "").trim();
      sessionOverride = String(p.sessionId ?? "").trim();
    }
    if (!taskId) return { ok: false, error: "taskId 无效" };
    try {
      const tasks = loadAutomationTasks();
      const task = tasks.find((t) => t.id === taskId);
      if (!task) return { ok: false, error: "未找到任务" };

      emitAutomationTaskProgress({
        taskId: task.id,
        taskName: task.name,
        trigger: "manual",
        phase: "queued",
        sessionId: undefined,
        ts: Date.now(),
      });
      const result = await runAutomationTaskHttp(task, {
        sessionIdOverride: sessionOverride || undefined,
        reusePersistedSession: Boolean(sessionOverride),
        onSessionReady: (newSid) => {
          emitAutomationTaskProgress({
            taskId: task.id,
            taskName: task.name,
            trigger: "manual",
            phase: "running",
            sessionId: newSid,
            ts: Date.now(),
          });
        },
      });

      const recorded = applyRunOutcome(task, {
        ok: result.ok,
        error: result.ok ? undefined : (sanitizeAutomationRunError(result.error) ?? "执行失败"),
      }, { trigger: "manual", nowIso: new Date().toISOString() });
      Object.assign(task, recorded);
      if (!Object.prototype.hasOwnProperty.call(recorded, "runningSince")) delete task.runningSince;
      if (!Object.prototype.hasOwnProperty.call(recorded, "lastRunError")) delete task.lastRunError;
      saveAutomationTasks(tasks);
      emitAutomationTaskProgress({
        taskId: task.id,
        taskName: task.name,
        trigger: "manual",
        phase: result.ok ? "success" : "error",
        sessionId: result.sessionId || resolveAutomationSessionId(task, sessionOverride) || undefined,
        message: result.error,
        ts: Date.now(),
      });

      return {
        ok: result.ok,
        error: result.ok ? undefined : (result.error ?? "执行失败"),
      };
    } catch (err) {
      const tasks = loadAutomationTasks();
      const task = tasks.find((t) => t.id === taskId);
      if (task) {
        const recorded = applyRunOutcome(task, {
          ok: false,
          error: sanitizeAutomationRunError(err) ?? "执行异常",
        }, { trigger: "manual", nowIso: new Date().toISOString() });
        Object.assign(task, recorded);
        if (!Object.prototype.hasOwnProperty.call(recorded, "runningSince")) delete task.runningSince;
        if (!Object.prototype.hasOwnProperty.call(recorded, "lastRunError")) delete task.lastRunError;
        saveAutomationTasks(tasks);
      }
      const sidFromTask = task ? resolveAutomationSessionId(task, sessionOverride) : "";
      emitAutomationTaskProgress({
        taskId: taskId,
        taskName: task?.name ?? "自动化任务",
        trigger: "manual",
        phase: "error",
        sessionId: sidFromTask || undefined,
        message: String(err),
        ts: Date.now(),
      });
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("load-skill-install-policy", async () => {
    const cfg = loadAgxConfig();
    return { ok: true, config: loadSkillInstallPolicyFromAgx(cfg) };
  });

  ipcMain.handle("save-skill-install-policy", async (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") return { ok: false, error: "invalid payload: object required" };
    const p = payload as { non_high_risk_auto_install?: unknown };
    let flag: boolean;
    try {
      flag = parseBooleanStrict(p.non_high_risk_auto_install, "non_high_risk_auto_install");
    } catch (err) {
      return { ok: false, error: String(err) };
    }
    try {
      const cfg = loadAgxConfig();
      const root = cfg as Record<string, unknown>;
      const prev = root.skills;
      const merged =
        prev && typeof prev === "object" && !Array.isArray(prev)
          ? { ...(prev as Record<string, unknown>) }
          : {};
      merged.non_high_risk_auto_install = flag;
      root.skills = merged;
      saveAgxConfig(cfg);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("save-email-config", async (_event, payload: unknown) => {
    const checked = validateEmailConfigPayload(payload);
    if (!checked.ok) return { ok: false, error: checked.error };
    try {
      const cfg = loadAgxConfig();
      const nextNotifications = { ...(cfg.notifications ?? {}) };
      nextNotifications.email = { ...checked.config };
      cfg.notifications = nextNotifications;
      saveAgxConfig(cfg);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: "config_write_failed" };
    }
  });

  ipcMain.handle("test-email-config", async (_event, payload: { config?: unknown; toEmail?: string }) => {
    const checked = validateEmailConfigPayload(payload?.config ?? {});
    if (!checked.ok) return { ok: false, error: checked.error };
    const toEmail = String(payload?.toEmail ?? checked.config.default_to_email).trim() || checked.config.default_to_email;
    try {
      const resp = await fetch(`${getStudioUrl()}/api/test-email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-agx-desktop-token": getStudioToken(),
        },
        body: JSON.stringify({
          config: checked.config,
          to_email: toEmail,
        }),
      });
      if (!resp.ok) {
        return { ok: false, error: `HTTP ${resp.status}: email_test_failed` };
      }
      return await resp.json();
    } catch {
      return { ok: false, error: "email_test_request_failed" };
    }
  });

  ipcMain.handle("load-mcp-status", async (_event, sessionId: string) => {
    const sid = String(sessionId || "").trim();
    // Empty sid is allowed: backend falls back to process-level configs so the
    // Settings panel can render before any session is bound (FR-2).
    try {
      const resp = await fetch(
        `${getStudioUrl()}/api/mcp/servers?session_id=${encodeURIComponent(sid)}`,
        {
          headers: { "x-agx-desktop-token": getStudioToken() },
        }
      );
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}`, servers: [] };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err), servers: [] };
    }
  });

  ipcMain.handle("import-mcp-config", async (_event, payload: { sessionId: string; sourcePath: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    const sourcePath = String(payload?.sourcePath || "").trim();
    if (!sid || !sourcePath) return { ok: false, error: "sessionId and sourcePath are required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/mcp/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-agx-desktop-token": getStudioToken(),
        },
        body: JSON.stringify({ session_id: sid, source_path: sourcePath }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("connect-mcp", async (_event, payload: { sessionId: string; name: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    const name = String(payload?.name || "").trim();
    if (!sid || !name) return { ok: false, error: "sessionId and name are required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/mcp/connect`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-agx-desktop-token": getStudioToken(),
        },
        body: JSON.stringify({ session_id: sid, name }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // MCP OAuth（官方远程 MCP + DCR）：只回传「是否已授权」布尔值，令牌不出主进程。
  ipcMain.handle("mcp-oauth-state", async (_event, payload: { names?: unknown }) => {
    try {
      const names = Array.isArray(payload?.names)
        ? payload.names.map((n) => String(n ?? "").trim()).filter(Boolean).slice(0, 200)
        : [];
      return { ok: true, authorized: readMcpOauthAuthorized(names) };
    } catch (err) {
      return { ok: false, error: String(err), authorized: {} };
    }
  });

  ipcMain.handle("mcp-oauth-reset", async (_event, payload: { name?: unknown }) => {
    const name = String(payload?.name ?? "").trim();
    if (!name) return { ok: false, error: "name is required" };
    try {
      return { ok: true, reset: resetMcpOauthTokens(name) };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("get-mcp-settings", async () => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/mcp/settings`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "put-mcp-settings",
    async (
      _event,
      payload: {
        extraSearchPaths: string[];
        disabledTools?: Record<string, string[]>;
        skipDefaultNames?: string[];
      },
    ) => {
    const paths = Array.isArray(payload?.extraSearchPaths) ? payload.extraSearchPaths : [];
    const body: Record<string, unknown> = { extra_search_paths: paths };
    if (payload?.disabledTools !== undefined) {
      body.disabled_tools = payload.disabledTools;
    }
    if (payload?.skipDefaultNames !== undefined) {
      body.skip_default_names = payload.skipDefaultNames;
    }
    try {
      const resp = await fetch(`${getStudioUrl()}/api/mcp/settings`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-agx-desktop-token": getStudioToken(),
        },
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  },
  );

  ipcMain.handle("mcp-discover", async () => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/mcp/discover`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("mcp-get-raw", async (_event, payload?: { path?: string }) => {
    const path = String(payload?.path || "").trim();
    const q = path ? `?path=${encodeURIComponent(path)}` : "";
    try {
      const resp = await fetch(`${getStudioUrl()}/api/mcp/raw${q}`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("mcp-put-raw", async (_event, payload: { path: string; text: string }) => {
    try {
      const resp = await fetch(`${getStudioUrl()}/api/mcp/raw`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-agx-desktop-token": getStudioToken(),
        },
        body: JSON.stringify({
          path: String(payload?.path || "").trim(),
          text: String(payload?.text || ""),
        }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "mcp-gateway-registry",
    async (_event, payload: { baseUrl: string; token: string }) => {
      const base = String(payload?.baseUrl || "")
        .trim()
        .replace(/\/+$/, "");
      const token = String(payload?.token || "").trim();
      if (!base) return { ok: false, error: "missing baseUrl" };
      if (!token) return { ok: false, error: "missing token" };
      try {
        const resp = await proxyAwareFetch(`${base}/mcp/registry`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const text = await resp.text();
        if (!resp.ok) {
          return { ok: false, error: `HTTP ${resp.status}: ${text.slice(0, 300)}` };
        }
        let data: unknown;
        try {
          data = JSON.parse(text);
        } catch {
          return { ok: false, error: "registry response is not JSON" };
        }
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "mcp-marketplace-list",
    async (
      _event,
      payload?: {
        category?: string;
        search?: string;
        page?: number;
        pageSize?: number;
        isHosted?: boolean;
        isVerified?: boolean;
      },
    ) => {
      const qs = new URLSearchParams();
      if (payload?.category) qs.set("category", String(payload.category));
      if (payload?.search) qs.set("search", String(payload.search));
      if (payload?.page != null) qs.set("page", String(payload.page));
      if (payload?.pageSize != null) qs.set("page_size", String(payload.pageSize));
      if (payload?.isHosted != null) qs.set("is_hosted", String(payload.isHosted));
      if (payload?.isVerified != null) qs.set("is_verified", String(payload.isVerified));
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      try {
        const resp = await fetch(`${getStudioUrl()}/api/mcp/marketplace${suffix}`, {
          headers: { "x-agx-desktop-token": getStudioToken() },
        });
        if (!resp.ok) {
          const body = await resp.text().catch(() => "");
          return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
        }
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle("mcp-marketplace-detail", async (_event, payload: { serverId: string }) => {
    const sid = String(payload?.serverId || "").trim();
    if (!sid) return { ok: false, error: "serverId is required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/mcp/marketplace/${encodeURIComponent(sid)}`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "mcp-marketplace-install",
    async (_event, payload: { serverId: string; env?: Record<string, string> }) => {
      const sid = String(payload?.serverId || "").trim();
      if (!sid) return { ok: false, error: "serverId is required" };
      try {
        const resp = await fetch(`${getStudioUrl()}/api/mcp/marketplace/install`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-agx-desktop-token": getStudioToken(),
          },
          body: JSON.stringify({
            server_id: sid,
            env: payload?.env ?? {},
          }),
        });
        if (!resp.ok) {
          const body = await resp.text().catch(() => "");
          return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
        }
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle("resolve-local-path", async (_event, inputPath: string) => {
    try {
      const resolvedPath = expandDesktopLocalPath(inputPath);
      if (!resolvedPath) return { ok: false, error: "empty path" };
      if (!fs.existsSync(resolvedPath)) {
        return { ok: false, error: "path not found", resolvedPath };
      }
      const stat = await fs.promises.stat(resolvedPath);
      return {
        ok: true,
        resolvedPath,
        isDirectory: stat.isDirectory(),
        isFile: stat.isFile(),
      };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("shell-open-path", async (_event, pathValue: string) => {
    const target = expandDesktopLocalPath(pathValue);
    if (!target) return { ok: false, error: "path is required" };
    try {
      const err = await shell.openPath(target);
      if (err) return { ok: false, error: err };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  /**
   * Trae-style「打开开发者工具」for local HTML preview (iframe srcDoc cannot host
   * guest DevTools). Loads the file in a dedicated window and opens detached DevTools.
   */
  let htmlPreviewInspectWindow: BrowserWindow | null = null;
  ipcMain.handle("html-preview-open-devtools", async (_event, payload: unknown) => {
    const body =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const rawPath = String(body.path ?? "").trim();
    const rawUrl = String(body.url ?? "").trim();
    let targetUrl = "";
    if (rawPath) {
      const fsPath = expandDesktopLocalPath(rawPath);
      if (!fsPath || !fs.existsSync(fsPath)) {
        return { ok: false, error: "file not found" };
      }
      targetUrl = pathToFileURL(fsPath).href;
    } else if (/^https?:\/\//i.test(rawUrl)) {
      targetUrl = rawUrl;
    } else {
      return { ok: false, error: "path or http(s) url required" };
    }

    try {
      if (htmlPreviewInspectWindow && !htmlPreviewInspectWindow.isDestroyed()) {
        const current = htmlPreviewInspectWindow.webContents.getURL();
        if (current !== targetUrl) {
          await htmlPreviewInspectWindow.loadURL(targetUrl);
        }
        if (!htmlPreviewInspectWindow.webContents.isDevToolsOpened()) {
          htmlPreviewInspectWindow.webContents.openDevTools({ mode: "detach" });
        }
        htmlPreviewInspectWindow.show();
        htmlPreviewInspectWindow.focus();
        return { ok: true };
      }

      htmlPreviewInspectWindow = new BrowserWindow({
        width: 1100,
        height: 800,
        show: true,
        title: "HTML Preview",
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      htmlPreviewInspectWindow.on("closed", () => {
        htmlPreviewInspectWindow = null;
      });
      await htmlPreviewInspectWindow.loadURL(targetUrl);
      htmlPreviewInspectWindow.webContents.openDevTools({ mode: "detach" });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  ipcMain.handle("shell-show-item-in-folder", async (_event, fullPath: string) => {
    const fsPath = expandDesktopLocalPath(fullPath);
    if (!fsPath) return { ok: false, error: "path is required" };
    try {
      shell.showItemInFolder(fsPath);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  ipcMain.handle("copy-local-file-as", async (_event, payload: unknown) => {
    const body =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const source = expandDesktopLocalPath(String(body.sourcePath ?? ""));
    if (!source) return { ok: false, error: "source is required" };
    try {
      if (!fs.existsSync(source)) return { ok: false, error: "source is not a file" };
      const stat = await fs.promises.stat(source);
      if (!stat.isFile()) return { ok: false, error: "source is not a file" };
    } catch (err) {
      return { ok: false, error: String(err) };
    }

    const focused = BrowserWindow.getFocusedWindow() ?? mainWindow ?? null;
    const defaultPath = path.join(app.getPath("downloads"), path.basename(source));
    const saveRes = focused
      ? await dialog.showSaveDialog(focused, { defaultPath })
      : await dialog.showSaveDialog({ defaultPath });
    if (saveRes.canceled || !saveRes.filePath) return { ok: true, canceled: true };
    try {
      await fs.promises.copyFile(source, saveRes.filePath);
      return { ok: true, canceled: false, path: saveRes.filePath };
    } catch (err) {
      return { ok: false, canceled: false, error: String(err) };
    }
  });

  ipcMain.handle("get-skill-settings", async () => {
    try {
      const resp = await fetchStudioBackend("/api/skills/settings");
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("get-guard-settings", async () => {
    try {
      const resp = await fetchStudioBackend("/api/skills/guard-settings");
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "put-guard-settings",
    async (_event, payload: { version?: number; scan_mode?: string; llm_verify?: boolean }) => {
      try {
        const resp = await fetch(`${getStudioUrl()}/api/skills/guard-settings`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "x-agx-desktop-token": getStudioToken(),
          },
          body: JSON.stringify(payload ?? {}),
        });
        if (!resp.ok) {
          const body = await resp.text().catch(() => "");
          return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
        }
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "guard-scan-skill",
    async (
      _event,
      payload: { skill_path?: string; markdown?: string; skill_name?: string; mode?: string },
    ) => {
      try {
        const resp = await fetch(`${getStudioUrl()}/api/skills/guard-scan`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-agx-desktop-token": getStudioToken(),
          },
          body: JSON.stringify({ ...payload, html_report: false }),
        });
        if (!resp.ok) {
          const body = await resp.text().catch(() => "");
          return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
        }
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "guard-scan-all",
    async (_event, payload?: { include_ignored?: boolean }) => {
      try {
        const resp = await fetch(`${getStudioUrl()}/api/skills/guard-scan-all`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-agx-desktop-token": getStudioToken(),
          },
          body: JSON.stringify(payload ?? {}),
        });
        if (!resp.ok) {
          const body = await resp.text().catch(() => "");
          return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
        }
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "skill-snapshot",
    async (
      _event,
      payload: { base_dir?: string; trigger?: string; skill_name?: string },
    ) => {
      try {
        const resp = await fetch(`${getStudioUrl()}/api/skills/snapshot`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-agx-desktop-token": getStudioToken(),
          },
          body: JSON.stringify(payload ?? {}),
        });
        if (!resp.ok) {
          const body = await resp.text().catch(() => "");
          return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
        }
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "skill-snapshots-list",
    async (_event, payload: { base_dir?: string }) => {
      try {
        const base = encodeURIComponent(String(payload?.base_dir ?? ""));
        const resp = await fetch(
          `${getStudioUrl()}/api/skills/snapshots?base_dir=${base}`,
          {
            headers: { "x-agx-desktop-token": getStudioToken() },
          },
        );
        if (!resp.ok) {
          const body = await resp.text().catch(() => "");
          return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
        }
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "skill-snapshot-restore",
    async (_event, payload: { base_dir?: string; snapshot_id?: string }) => {
      try {
        const resp = await fetch(`${getStudioUrl()}/api/skills/snapshot/restore`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-agx-desktop-token": getStudioToken(),
          },
          body: JSON.stringify(payload ?? {}),
        });
        if (!resp.ok) {
          const body = await resp.text().catch(() => "");
          return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
        }
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "put-skill-settings",
    async (
      _event,
      payload: {
        presetPaths: Array<{ id: string; enabled: boolean }>;
        customPaths: Array<{ path: string; enabled: boolean } | string>;
        preferredSources?: Record<string, string>;
        disabledSkills?: string[];
        residentSkills?: string[];
      },
    ) => {
      const preset_paths = Array.isArray(payload?.presetPaths) ? payload.presetPaths : [];
      const custom_paths = Array.isArray(payload?.customPaths) ? payload.customPaths : [];
      const preferred_sources =
        payload?.preferredSources && typeof payload.preferredSources === "object"
          ? payload.preferredSources
          : {};
      const body: Record<string, unknown> = { preset_paths, custom_paths, preferred_sources };
      if (Array.isArray(payload?.disabledSkills)) {
        body.disabled_skills = payload.disabledSkills;
      }
      if (Array.isArray(payload?.residentSkills)) {
        body.resident_skills = payload.residentSkills;
      }
      try {
        const resp = await fetch(`${getStudioUrl()}/api/skills/settings`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "x-agx-desktop-token": getStudioToken(),
          },
          body: JSON.stringify(body),
        });
        if (!resp.ok) {
          const body = await resp.text().catch(() => "");
          return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
        }
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle("disconnect-mcp", async (_event, payload: { sessionId: string; name: string }) => {
    const sid = String(payload?.sessionId || "").trim();
    const name = String(payload?.name || "").trim();
    if (!sid || !name) return { ok: false, error: "sessionId and name are required" };
    try {
      const resp = await fetch(`${getStudioUrl()}/api/mcp/disconnect`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-agx-desktop-token": getStudioToken(),
        },
        body: JSON.stringify({ session_id: sid, name }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 300)}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("save-user-mode", async (_event, mode: "pro" | "lite") => {
    const cfg = loadAgxConfig();
    cfg.user_mode = mode;
    saveAgxConfig(cfg);
    return { ok: true };
  });

  ipcMain.handle("save-onboarding-completed", async (_event, completed: boolean) => {
    const cfg = loadAgxConfig();
    cfg.onboarding_completed = completed;
    saveAgxConfig(cfg);
    return { ok: true };
  });

  ipcMain.handle("save-run-mode", async (_event, mode: "ask" | "allowlist" | "auto") => {
    const cfg = loadAgxConfig();
    const next = normalizeDesktopRunMode(mode);
    cfg.run_mode = next;
    delete cfg.confirm_strategy;
    saveAgxConfig(cfg);
    return { ok: true };
  });

  ipcMain.handle("save-provider", async (_event, payload: {
    name: string;
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    models?: string[];
    enabled?: boolean;
    dropParams?: boolean;
    displayName?: string;
    interface?: "openai" | "ollama";
  }) => {
    if (isRemoteMode()) {
      const r = await studioFetchJson(
        `/api/config/providers/${encodeURIComponent(payload.name)}`,
        { method: "PUT", body: payload },
      );
      return r.ok ? { ok: true } : { ok: false, error: r.error || "remote save-provider failed" };
    }
    const cfg = loadAgxConfig();
    if (!cfg.providers) cfg.providers = {};
    const prev = cfg.providers[payload.name] ?? {};
    const next: ProviderConfig = {
      ...prev,
      api_key: payload.apiKey ?? prev.api_key,
      base_url: payload.baseUrl ?? prev.base_url,
      model: payload.model ?? prev.model,
      models: payload.models ?? prev.models,
    };
    if (payload.enabled === true || payload.enabled === false) {
      next.enabled = payload.enabled;
    } else if (typeof next.enabled !== "boolean") {
      next.enabled = true;
    }
    if (payload.dropParams === true) {
      next.drop_params = true;
    } else if (payload.dropParams === false) {
      delete next.drop_params;
    }
    if (payload.displayName !== undefined) {
      if (payload.displayName) next.display_name = payload.displayName;
      else delete next.display_name;
    }
    if (payload.interface !== undefined) {
      if (payload.interface === "openai" || payload.interface === "ollama") {
        next.interface = payload.interface;
      } else {
        delete next.interface;
      }
    }
    cfg.providers[payload.name] = next;
    saveAgxConfig(cfg);
    return { ok: true };
  });

  ipcMain.handle("set-default-provider", async (_event, name: string) => {
    if (isRemoteMode()) {
      const r = await studioFetchJson("/api/config/default-provider", {
        method: "PUT",
        body: { name },
      });
      return r.ok ? { ok: true } : { ok: false, error: r.error || "remote set-default failed" };
    }
    const cfg = loadAgxConfig();
    cfg.default_provider = name;
    saveAgxConfig(cfg);
    return { ok: true };
  });

  ipcMain.handle("delete-provider", async (_event, name: string) => {
    if (isRemoteMode()) {
      const r = await studioFetchJson(
        `/api/config/providers/${encodeURIComponent(name)}`,
        { method: "DELETE" },
      );
      return r.ok ? { ok: true } : { ok: false, error: r.error || "remote delete-provider failed" };
    }
    const cfg = loadAgxConfig();
    if (cfg.providers) delete cfg.providers[name];
    if (cfg.default_provider === name) cfg.default_provider = Object.keys(cfg.providers ?? {})[0] ?? "";
    saveAgxConfig(cfg);
    return { ok: true };
  });

  ipcMain.handle("validate-key", async (_event, payload: {
    provider: string;
    apiKey: string;
    baseUrl?: string;
  }) => {
    if (isOllamaLikeProvider(payload.provider)) {
      const rawBase = payload.baseUrl || "http://localhost:11434";
      const tags = await fetchOllamaModelNames(rawBase);
      return tags.ok ? { ok: true } : { ok: false, error: tags.error ?? "Ollama 连通性检测失败" };
    }
    const apiKey = normalizeProviderApiKey(payload.apiKey);
    const base = resolveOpenAiCompatApiBase(payload.provider, payload.baseUrl);
    if (!base) return { ok: false, error: "未知 provider，请填写 API 地址" };
    const isMinimax = payload.provider === "minimax";
    const customBase = usesCustomBaseUrl(payload.provider, payload.baseUrl);
    if (isMinimax) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        const resp = await proxyAwareFetch(`${base}/chat/completions`, {
          method: "POST",
          headers: {
            ...openAiCompatAuthHeaders(apiKey),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "MiniMax-M2.5",
            messages: [{ role: "user", content: "hi" }],
            max_tokens: 1,
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (resp.ok) return { ok: true, status: resp.status };
        const body = await resp.text().catch(() => "");
        return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 200)}` };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      const resp = await proxyAwareFetch(`${base}/models`, {
        headers: openAiCompatAuthHeaders(apiKey),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (resp.ok) return { ok: true, status: resp.status };
      const body = await resp.text().catch(() => "");
      if (isModelsCatalogMissing(resp.status, body) || (customBase && !apiKey)) {
        const probe = await probeOpenAiCompatChatReachable(base, apiKey);
        if (probe.ok) {
          return {
            ok: true,
            status: resp.status,
            warning: "网关未提供 /models 列表，连通性正常；请用 + 手动添加模型 ID",
          };
        }
        return { ok: false, error: probe.error ?? `HTTP ${resp.status}: ${body.slice(0, 200)}` };
      }
      return { ok: false, error: `HTTP ${resp.status}: ${body.slice(0, 200)}` };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "fetch-favicon",
    async (
      _event,
      payload: { url?: string; domain?: string; size?: number },
    ) => fetchFaviconDataUrl(payload ?? {}),
  );

  ipcMain.handle("fetch-models", async (_event, payload: {
    provider: string;
    apiKey: string;
    baseUrl?: string;
  }) => {
    if (isOllamaLikeProvider(payload.provider)) {
      const rawBase = payload.baseUrl || "http://localhost:11434";
      const tags = await fetchOllamaModelNames(rawBase);
      if (!tags.ok) {
        return { ok: false, models: [], error: tags.error ?? "拉取 Ollama 模型失败" };
      }
      return { ok: true, models: (tags.models ?? []).sort() };
    }
    const apiKey = normalizeProviderApiKey(payload.apiKey);
    const base = resolveOpenAiCompatApiBase(payload.provider, payload.baseUrl);
    if (!base) return { ok: false, models: [], error: "未知 API 地址" };
    const url = `${base}/models`;
    // DashScope/Bailian compatible-mode `/models` omits embedding SKUs; merge
    // the documented vector models so they show up (and get an "嵌入" badge).
    const embeddingExtras = isBailianLikeRequest(payload.provider, base)
      ? BAILIAN_EMBEDDING_MODELS
      : [];
    const vlmExtras = isZhipuLikeRequest(payload.provider, base) ? ZHIPU_DOCUMENTED_VLM_MODELS : [];
    const catalogExtras = [...embeddingExtras, ...vlmExtras];
    const mergeCatalogExtras = (models: string[]): string[] =>
      Array.from(new Set([...models, ...catalogExtras]));
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const resp = await proxyAwareFetch(url, {
        headers: openAiCompatAuthHeaders(apiKey),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        const fallback = PROVIDER_FALLBACK_MODELS[payload.provider];
        if (resp.status === 404 && Array.isArray(fallback) && fallback.length > 0) {
          return { ok: true, models: dropMimoNonChatModels(payload.provider, mergeCatalogExtras(fallback)) };
        }
        if (catalogExtras.length > 0) {
          // Even if the catalog endpoint fails, expose known extras so users can configure them.
          return { ok: true, models: mergeCatalogExtras([]) };
        }
        if (isModelsCatalogMissing(resp.status, body)) {
          return {
            ok: true,
            models: [],
            warning: "该网关未提供 /models 接口，请使用 + 手动添加模型 ID",
          };
        }
        return { ok: false, models: [], error: `HTTP ${resp.status}` };
      }
      const bodyText = await resp.text().catch(() => "");
      let data: { data?: Array<{ id?: string; model?: string; name?: string }>; has_more?: boolean; last_id?: string };
      try {
        data = JSON.parse(bodyText) as typeof data;
      } catch {
        const hint = bodyText.trimStart().startsWith("<")
          ? "API 返回了 HTML 而非 JSON，请确认 API 地址（多数 OpenAI 兼容网关需以 /v1 结尾）"
          : `响应解析失败: ${bodyText.slice(0, 120)}`;
        return { ok: false, models: [], error: hint };
      }
      const models = (data.data ?? [])
        .map((m) => String(m.id ?? m.model ?? m.name ?? "").trim())
        .filter(Boolean);
      return {
        ok: true,
        models: dropMimoNonChatModels(payload.provider, mergeCatalogExtras(models)).sort(),
      };
    } catch (err) {
      return { ok: false, models: [], error: String(err) };
    }
  });

  ipcMain.handle("health-check-model", async (_event, payload: {
    provider: string;
    apiKey: string;
    baseUrl?: string;
    model: string;
  }) => {
    const apiKey = normalizeProviderApiKey(payload.apiKey);
    const base = resolveOpenAiCompatApiBase(payload.provider, payload.baseUrl);
    if (!base) return { ok: false, error: "未知 API 地址" };
    // Embedding models reject /chat/completions; probe them via /embeddings so
    // health check does not falsely report failure for vector models.
    const isEmbedding = isEmbeddingModelId(payload.model);
    const url = isEmbedding ? `${base}/embeddings` : `${base}/chat/completions`;
    const body = isEmbedding
      ? JSON.stringify({ model: payload.model, input: "hi" })
      : JSON.stringify({
          model: payload.model,
          messages: [{ role: "user", content: "hi" }],
          // `max_tokens: 1` triggers false negatives on some OpenAI-compatible
          // GPT-5 gateways; use a small but safe floor for probe requests.
          max_tokens: 16,
        });
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const t0 = performance.now();
      const resp = await proxyAwareFetch(url, {
        method: "POST",
        headers: {
          ...openAiCompatAuthHeaders(apiKey),
          "Content-Type": "application/json",
        },
        body,
        signal: controller.signal,
      });
      clearTimeout(timer);
      const latencyMs = Math.round(performance.now() - t0);
      if (resp.ok) return { ok: true, latencyMs };
      const errBody = await resp.text().catch(() => "");
      if (!isEmbedding && isChatProbeTokenLimitFalseNegative(resp.status, errBody)) {
        return { ok: true, latencyMs };
      }
      const reason = classifyModelHealthFailure(resp.status, errBody);
      return {
        ok: false,
        error: `HTTP ${resp.status}: ${errBody.slice(0, 200)}`,
        reason,
      };
    } catch (err) {
      return { ok: false, error: String(err), reason: "error" as const };
    }
  });

  // Legacy compatibility
  ipcMain.handle("save-config", async (_event, payload: { provider?: string; model?: string; apiKey?: string; activeProvider?: string; activeModel?: string }) => {
    if (isRemoteMode()) {
      const name = (payload.provider || "").trim();
      if (name && (payload.apiKey || payload.model)) {
        await studioFetchJson(`/api/config/providers/${encodeURIComponent(name)}`, {
          method: "PUT",
          body: {
            apiKey: payload.apiKey,
            model: payload.model,
          },
        });
        await studioFetchJson("/api/config/default-provider", {
          method: "PUT",
          body: { name },
        });
      }
      if (payload.activeProvider || payload.activeModel) {
        await studioFetchJson("/api/config/active-model", {
          method: "PUT",
          body: { provider: payload.activeProvider, model: payload.activeModel },
        });
      }
      return { ok: true, path: "remote" };
    }
    const cfg = loadAgxConfig();
    const name = payload.provider || cfg.default_provider || "openai";
    if (!cfg.providers) cfg.providers = {};
    const prev = cfg.providers[name] ?? {};
    cfg.providers[name] = { ...prev };
    if (payload.apiKey) cfg.providers[name].api_key = payload.apiKey;
    if (payload.model) cfg.providers[name].model = payload.model;
    cfg.default_provider = name;
    if (payload.activeProvider) cfg.active_provider = payload.activeProvider;
    if (payload.activeModel) cfg.active_model = payload.activeModel;
    saveAgxConfig(cfg);
    return { ok: true, path: configPath("config.yaml") };
  });

  ipcMain.handle("native-say", async (_event, text: string) => {
    if (process.platform !== "darwin") {
      return { ok: false, reason: "not-macos" };
    }
    await new Promise<void>((resolve) => {
      execFile("say", ["-v", "Ting-Ting", text], () => resolve());
    });
    return { ok: true };
  });

  ipcMain.handle("load-workspace-config", async () => {
    try {
      const cfg = loadAgxConfig();
      return {
        ok: true,
        workspaceDir: resolveConfigWorkspaceDirRaw(cfg),
        resolvedPath: resolveMetaWorkspaceDir(cfg),
      };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("save-workspace-config", async (_event, payload: { workspaceDir?: string }) => {
    try {
      const trimmed = String(payload?.workspaceDir ?? "").trim();
      if (!trimmed) return { ok: false, error: "工作区路径不能为空" };
      const resolved = path.resolve(expandDesktopLocalPath(trimmed));
      if (!resolved) return { ok: false, error: "无效路径" };
      await fs.promises.mkdir(resolved, { recursive: true });
      const cfg = loadAgxConfig();
      const previous = resolveConfigWorkspaceDirRaw(cfg);
      cfg.workspace_dir = trimmed;
      saveAgxConfig(cfg);
      return {
        ok: true,
        workspaceDir: trimmed,
        resolvedPath: resolved,
        changed: previous !== trimmed,
      };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("load-meta-soul", async () => {
    try {
      return { ok: true, content: loadSoulFile(metaWorkspaceMarkdownPath("SOUL.md")) };
    } catch (err) {
      return { ok: false, content: "", error: String(err) };
    }
  });

  ipcMain.handle("save-meta-soul", async (_event, payload: { content?: string }) => {
    try {
      saveMetaWorkspaceMarkdown("soul", String(payload?.content ?? ""));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("load-meta-identity", async () => {
    try {
      return { ok: true, content: loadSoulFile(metaWorkspaceMarkdownPath("IDENTITY.md")) };
    } catch (err) {
      return { ok: false, content: "", error: String(err) };
    }
  });

  ipcMain.handle("save-meta-identity", async (_event, payload: { content?: string }) => {
    try {
      saveMetaWorkspaceMarkdown("identity", String(payload?.content ?? ""));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "ai-assist-complete",
    async (
      _event,
      payload: {
        systemPrompt: string;
        userPrompt: string;
        provider?: string;
        apiKey?: string;
        baseUrl?: string;
        model?: string;
      },
    ) => {
      const provider = String(payload?.provider ?? "").trim();
      const apiKey = normalizeProviderApiKey(payload?.apiKey);
      const baseUrl = (payload?.baseUrl ?? "").trim().replace(/\/+$/, "");
      const model = String(payload?.model ?? "").trim();
      const base =
        baseUrl || (provider ? (KNOWN_BASE_URLS[provider] ?? "") : "") || "";
      if (!base) return { ok: false, error: "未配置 API 地址，请先在设置中完成模型提供商配置。" };
      const url = `${base}/chat/completions`;
      const body = JSON.stringify({
        model: model || "gpt-4o-mini",
        messages: [
          { role: "system", content: String(payload?.systemPrompt ?? "") },
          { role: "user", content: String(payload?.userPrompt ?? "") },
        ],
        max_tokens: 1024,
        stream: false,
      });
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 60000);
        const resp = await proxyAwareFetch(url, {
          method: "POST",
          headers: {
            ...openAiCompatAuthHeaders(apiKey),
            "Content-Type": "application/json",
          },
          body,
          signal: controller.signal,
        });
        clearTimeout(timer);
        const text = await resp.text();
        if (!resp.ok) {
          return { ok: false, error: `HTTP ${resp.status}: ${text.slice(0, 200)}` };
        }
        let data: { choices?: Array<{ message?: { content?: string } }>; content?: string; response?: string };
        try {
          data = JSON.parse(text) as typeof data;
        } catch {
          return { ok: false, error: "响应格式错误" };
        }
        const content =
          data.choices?.[0]?.message?.content ??
          (data as { content?: string }).content ??
          (data as { response?: string }).response ??
          "";
        if (!content.trim()) return { ok: false, error: "模型未返回有效内容" };
        return { ok: true, content: content.trim() };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle("list-meta-workspace-history", async (_event, payload: { kind?: string }) => {
    const kind = parseMetaWorkspaceHistoryKind(payload?.kind);
    if (!kind) return { ok: false, items: [], error: "invalid kind" };
    try {
      return { ok: true, items: listMetaWorkspaceHistory(resolveMetaWorkspaceDir(), kind) };
    } catch (err) {
      return { ok: false, items: [], error: String(err) };
    }
  });

  ipcMain.handle(
    "restore-meta-workspace-history",
    async (_event, payload: { kind?: string; id?: string }) => {
      const kind = parseMetaWorkspaceHistoryKind(payload?.kind);
      const id = String(payload?.id ?? "").trim();
      if (!kind) return { ok: false, error: "invalid kind" };
      if (!id) return { ok: false, error: "id is required" };
      try {
        const result = restoreMetaWorkspaceHistory(resolveMetaWorkspaceDir(), kind, id);
        if (!result.ok) return { ok: false, error: result.error };
        return { ok: true, content: result.content };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle("open-meta-workspace-file", async (_event, payload: { kind?: string }) => {
    const kind = parseMetaWorkspaceHistoryKind(payload?.kind);
    if (!kind) return { ok: false, error: "invalid kind" };
    const target = resolveMetaWorkspaceMainPath(resolveMetaWorkspaceDir(), kind);
    try {
      if (!fs.existsSync(target)) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, "", "utf-8");
      }
      const err = await shell.openPath(target);
      if (err) return { ok: false, error: err };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  ipcMain.handle("load-user-md", async () => {
    try {
      return { ok: true, content: loadSoulFile(metaWorkspaceMarkdownPath("USER.md")) };
    } catch (err) {
      return { ok: false, content: "", error: String(err) };
    }
  });

  ipcMain.handle("save-user-md", async (_event, payload: { content?: string }) => {
    try {
      saveSoulFile(metaWorkspaceMarkdownPath("USER.md"), String(payload?.content ?? ""));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("load-avatar-soul", async (_event, payload: { avatarId?: string }) => {
    try {
      const soulPath = resolveAvatarSoulPath(String(payload?.avatarId ?? ""));
      return { ok: true, content: loadSoulFile(soulPath) };
    } catch (err) {
      return { ok: false, content: "", error: String(err) };
    }
  });

  ipcMain.handle("save-avatar-soul", async (_event, payload: { avatarId?: string; content?: string }) => {
    try {
      const soulPath = resolveAvatarSoulPath(String(payload?.avatarId ?? ""));
      saveSoulFile(soulPath, String(payload?.content ?? ""));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("load-skills", async () => {
    try {
      const resp = await fetchStudioBackend("/api/skills");
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err), items: [], count: 0 };
    }
  });

  ipcMain.handle("load-skill-detail", async (_event, args: { name: string }) => {
    try {
      const resp = await fetchStudioBackend(`/api/skills/${encodeURIComponent(args.name)}`);
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("refresh-skills", async () => {
    try {
      const resp = await fetchStudioBackend("/api/skills/refresh", { method: "POST" });
      const data = await resp.json();
      if (data?.ok) emitSkillsChanged();
      return data;
    } catch (err) {
      return { ok: false, error: String(err), count: 0 };
    }
  });

  ipcMain.handle("load-bundles", async () => {
    const studioUrl = getStudioUrl();
    try {
      const resp = await fetch(`${studioUrl}/api/bundles`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err), items: [], count: 0 };
    }
  });

  ipcMain.handle(
    "install-bundle",
    async (
      _event,
      args: {
        sourcePath: string;
        acknowledgeHighRisk?: boolean;
        confirmNonHighRisk?: boolean;
      }
    ) => {
      const studioUrl = getStudioUrl();
      try {
        const resp = await fetch(`${studioUrl}/api/bundles/install`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
          body: JSON.stringify({
            source_path: args.sourcePath,
            acknowledge_high_risk: Boolean(args.acknowledgeHighRisk),
            confirm_non_high_risk: Boolean(args.confirmNonHighRisk),
          }),
        });
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    }
  );

  ipcMain.handle("install-bundle-preview", async (_event, args: { sourcePath: string }) => {
    const studioUrl = getStudioUrl();
    try {
      const resp = await fetch(`${studioUrl}/api/bundles/install-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ source_path: args.sourcePath }),
      });
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("uninstall-bundle", async (_event, args: { name: string }) => {
    const studioUrl = getStudioUrl();
    try {
      const resp = await fetch(`${studioUrl}/api/bundles/${encodeURIComponent(args.name)}`, {
        method: "DELETE",
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "install-repo-skill",
    async (
      _event,
      args: { repo: string; skill: string; branch?: string; overwrite?: boolean; acknowledgeHighRisk?: boolean },
    ) => {
      const studioUrl = getStudioUrl();
      try {
        const resp = await fetch(`${studioUrl}/api/registry/install-repo-skill`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-agx-desktop-token": getStudioToken(),
          },
          body: JSON.stringify({
            repo: args.repo,
            skill: args.skill,
            branch: args.branch,
            overwrite: args.overwrite,
            acknowledge_high_risk: args.acknowledgeHighRisk,
          }),
        });
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle("uninstall-skill", async (_event, args: { name: string; source?: string }) => {
    const studioUrl = getStudioUrl();
    try {
      const resp = await fetch(`${studioUrl}/api/skills/uninstall`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-agx-desktop-token": getStudioToken(),
        },
        body: JSON.stringify({ name: args.name, source: args.source }),
      });
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("search-registry", async (_event, args: { q: string }) => {
    const studioUrl = getStudioUrl();
    try {
      const params = new URLSearchParams({ q: args.q || "" });
      const resp = await fetch(`${studioUrl}/api/registry/search?${params.toString()}`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err), items: [], count: 0 };
    }
  });

  ipcMain.handle("search-skillhub", async (_event, args: { q: string }) => {
    const studioUrl = getStudioUrl();
    try {
      const params = new URLSearchParams({ q: args.q || "" });
      const resp = await fetch(`${studioUrl}/api/registry/skillhub/search?${params.toString()}`, {
        headers: { "x-agx-desktop-token": getStudioToken() },
      });
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err), items: [], count: 0 };
    }
  });

  ipcMain.handle("load-local-image-data-url", async (_event, inputPath: string) => {
    const LOCAL_IMAGE_MAX_BYTES = 100 * 1024 * 1024;
    try {
      const normalized = normalizeLocalFsPath(inputPath);
      if (!normalized) return { ok: false, error: "empty path" };
      if (!fs.existsSync(normalized)) {
        return { ok: false, error: `file not found: ${normalized}` };
      }
      const stat = await fs.promises.stat(normalized);
      if (stat.size > LOCAL_IMAGE_MAX_BYTES) {
        return {
          ok: false,
          error: `图片超过 ${Math.round(LOCAL_IMAGE_MAX_BYTES / 1024 / 1024)}MB，无法预览`,
        };
      }
      const buf = await fs.promises.readFile(normalized);
      const ext = path.extname(normalized).toLowerCase();
      if (ext === ".svg") {
        return { ok: true, dataUrl: buildSvgCharsetDataUrlFromBuffer(buf) };
      }
      const mime =
        ext === ".png"
          ? "image/png"
          : ext === ".jpg" || ext === ".jpeg"
            ? "image/jpeg"
            : ext === ".gif"
              ? "image/gif"
              : ext === ".webp"
                ? "image/webp"
                : "application/octet-stream";
      return { ok: true, dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  /** Strip characters that are unsafe in a save-dialog default file name. */
  const sanitizeExportBaseName = (value: unknown): string => {
    const raw = typeof value === "string" ? value.trim() : "";
    return raw.replace(/[\\/:*?"<>|]+/g, "-").replace(/^\.+/, "").slice(0, 80);
  };

  /**
   * `dialog.showSaveDialog` never settles on macOS when the target window
   * already has a stuck native modal session (e.g. a leftover NSOpenPanel),
   * which permanently wedges the canvas export UI ("导出中…" forever).
   * Race the dialog with a timeout; a dialog that resolves after the timeout
   * is treated as abandoned and its picked path is dropped.
   */
  const SAVE_DIALOG_TIMEOUT_MS = 120_000;
  const showSaveDialogGuarded = async (
    options: Electron.SaveDialogOptions,
  ): Promise<Electron.SaveDialogReturnValue | { canceled: true; timedOut: true }> => {
    const focused = BrowserWindow.getFocusedWindow() ?? mainWindow ?? null;
    let abandoned = false;
    const dialogPromise = (
      focused ? dialog.showSaveDialog(focused, options) : dialog.showSaveDialog(options)
    ).then((picked) => {
      // Abandoned (timed out) late picks are neutralized into a cancel.
      if (abandoned && picked.filePath) return { ...picked, canceled: true, filePath: "" };
      return picked;
    });
    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<{ canceled: true; timedOut: true }>((resolve) => {
      timer = setTimeout(() => {
        abandoned = true;
        resolve({ canceled: true, timedOut: true });
      }, SAVE_DIALOG_TIMEOUT_MS);
    });
    try {
      return await Promise.race([dialogPromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  /**
   * Design-canvas frame export: rasterize the frame's prepared HTML in a hidden
   * off-screen window at 1X/2X/3X and write a PNG/JPEG. `savePath` skips the
   * native save dialog (used by automation; the dialog path is the UX default).
   */
  ipcMain.handle("export-canvas-frame-image", async (_event, payload: {
    html?: unknown;
    width?: unknown;
    height?: unknown;
    format?: unknown;
    scale?: unknown;
    baseName?: unknown;
    savePath?: unknown;
  }) => {
    let exportWin: BrowserWindow | null = null;
    let tempFile = "";
    try {
      const html = typeof payload?.html === "string" ? payload.html : "";
      if (!html) return { ok: false, error: "empty html" };
      const width = Math.min(8192, Math.max(16, Math.round(Number(payload?.width) || 0)));
      const height = Math.min(8192, Math.max(16, Math.round(Number(payload?.height) || 0)));
      const scale = Math.min(4, Math.max(0.5, Number(payload?.scale) || 1));
      const format = payload?.format === "jpeg" ? "jpeg" : "png";
      const baseName = sanitizeExportBaseName(payload?.baseName) || "canvas-frame";

      let target = typeof payload?.savePath === "string" ? String(payload.savePath).trim() : "";
      if (!target) {
        const ext = format === "jpeg" ? "jpg" : "png";
        const scaleTag = scale === 1 ? "" : `@${scale}x`;
        const dialogOptions: Electron.SaveDialogOptions = {
          defaultPath: path.join(app.getPath("downloads"), `${baseName}${scaleTag}.${ext}`),
          filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
        };
        const picked = await showSaveDialogGuarded(dialogOptions);
        if ("timedOut" in picked && picked.timedOut) return { ok: false, error: "save-dialog-timeout" };
        if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
        target = picked.filePath;
      }

      const pixelWidth = Math.round(width * scale);
      const pixelHeight = Math.round(height * scale);
      exportWin = new BrowserWindow({
        show: false,
        frame: false,
        transparent: format === "png",
        backgroundColor: format === "jpeg" ? "#ffffff" : "#00000000",
        width: pixelWidth,
        height: pixelHeight,
        enableLargerThanScreen: true,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      });
      tempFile = path.join(os.tmpdir(), `agx-canvas-export-${process.pid}-${Date.now()}.html`);
      await fs.promises.writeFile(tempFile, html, "utf8");
      await exportWin.loadFile(tempFile);
      // Wait for fonts + images so the raster matches the on-canvas preview.
      await exportWin.webContents.executeJavaScript(
        `(async () => {
          try { await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 4000))]); } catch (e) {}
          var imgs = Array.prototype.slice.call(document.images || []);
          await Promise.race([
            Promise.all(imgs.map(function (img) {
              if (img.complete) return Promise.resolve();
              return new Promise(function (resolve) {
                img.addEventListener("load", resolve, { once: true });
                img.addEventListener("error", resolve, { once: true });
              });
            })),
            new Promise(function (r) { setTimeout(r, 6000); }),
          ]);
          return true;
        })()`,
      );
      await new Promise((resolve) => setTimeout(resolve, 120));
      exportWin.webContents.setZoomFactor(scale);
      const image = await exportWin.webContents.capturePage();
      let normalized = image;
      const captured = image.getSize();
      if (captured.width !== pixelWidth || captured.height !== pixelHeight) {
        normalized = image.resize({ width: pixelWidth, height: pixelHeight, quality: "good" });
      }
      const buf = format === "jpeg" ? normalized.toJPEG(92) : normalized.toPNG();
      await fs.promises.writeFile(target, buf);
      return { ok: true, path: target };
    } catch (err) {
      return { ok: false, error: String(err) };
    } finally {
      if (exportWin && !exportWin.isDestroyed()) exportWin.destroy();
      if (tempFile) void fs.promises.unlink(tempFile).catch(() => undefined);
    }
  });

  /** Design-canvas「Design ZIP」export: bundle all frame source files into one flat zip. */
  ipcMain.handle("export-canvas-zip", async (_event, payload: {
    files?: unknown;
    baseName?: unknown;
    savePath?: unknown;
  }) => {
    try {
      const rawFiles = Array.isArray(payload?.files) ? payload.files : [];
      const filePaths = rawFiles
        .map((item) => {
          const record = item as { path?: unknown; zipName?: unknown };
          return {
            path: String(record?.path ?? "").trim(),
            zipName: String(record?.zipName ?? "").trim(),
          };
        })
        .filter((item) => item.path);
      const extraText = Array.isArray((payload as { extraText?: unknown })?.extraText)
        ? ((payload as { extraText?: { name?: unknown; content?: unknown }[] }).extraText ?? [])
        : [];
      if (filePaths.length === 0 && extraText.length === 0) return { ok: false, error: "empty file list" };
      const baseName = sanitizeExportBaseName(payload?.baseName) || "design";

      let target = typeof payload?.savePath === "string" ? String(payload.savePath).trim() : "";
      if (!target) {
        const dialogOptions: Electron.SaveDialogOptions = {
          defaultPath: path.join(app.getPath("downloads"), `${baseName}.zip`),
          filters: [{ name: "ZIP", extensions: ["zip"] }],
        };
        const picked = await showSaveDialogGuarded(dialogOptions);
        if ("timedOut" in picked && picked.timedOut) return { ok: false, error: "save-dialog-timeout" };
        if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
        target = picked.filePath;
      }

      const usedNames = new Map<string, number>();
      const entries: { name: string; data: Buffer; mtime: Date }[] = [];
      for (const file of filePaths) {
        const normalized = normalizeLocalFsPath(file.path);
        if (!normalized || !fs.existsSync(normalized)) continue;
        const stat = await fs.promises.stat(normalized);
        if (!stat.isFile()) continue;
        const data = await fs.promises.readFile(normalized);
        let name = file.zipName || path.basename(normalized);
        name = name.replace(/\\/g, "/").replace(/^\/+/, "");
        if (!name || name.split("/").includes("..")) continue;
        const seen = usedNames.get(name.toLowerCase()) ?? 0;
        usedNames.set(name.toLowerCase(), seen + 1);
        if (seen > 0) {
          const slash = name.lastIndexOf("/");
          const dir = slash >= 0 ? name.slice(0, slash + 1) : "";
          const base = slash >= 0 ? name.slice(slash + 1) : name;
          const ext = path.posix.extname(base);
          name = `${dir}${base.slice(0, base.length - ext.length)}-${seen + 1}${ext}`;
        }
        entries.push({ name, data, mtime: stat.mtime });
      }
      for (const text of extraText) {
        const name = String(text?.name ?? "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
        if (!name || name.split("/").includes("..")) continue;
        entries.push({
          name,
          data: Buffer.from(String(text?.content ?? ""), "utf8"),
          mtime: new Date(),
        });
      }
      if (entries.length === 0) return { ok: false, error: "no readable files" };
      await writeStoreZip(target, entries);
      return { ok: true, path: target };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  /**
   * ED-023 project source export: traverse the user-chosen (folder dialog) or
   * workspace-confirmed root in the main process, apply the exclusion policy,
   * and write a STORE zip via `writeSourceExportPackage`. The renderer passes
   * only the root + policy options (released paths), never file bytes.
   * `action:"plan"` returns the summary for the confirm UI without writing;
   * `action:"export"` re-plans from disk and writes through the save dialog.
   */
  ipcMain.handle("export-source-zip", async (_event, payload: {
    action?: unknown;
    source?: unknown;
    rootPath?: unknown;
    workspaceRoot?: unknown;
    releasedPaths?: unknown;
    savePath?: unknown;
  }) => {
    try {
      if (remoteConfig) return { ok: false, error: "远程模式不支持本地源码导出" };
      const action = payload?.action === "export" ? "export" : "plan";
      const source = payload?.source === "workspace" ? "workspace" : "dialog";
      const releasedPaths = Array.isArray(payload?.releasedPaths)
        ? payload.releasedPaths.map((p) => String(p ?? ""))
        : undefined;
      let rootPath = typeof payload?.rootPath === "string" ? payload.rootPath.trim() : "";
      const workspaceRoot = typeof payload?.workspaceRoot === "string" ? payload.workspaceRoot.trim() : "";
      if (source === "workspace" && !workspaceRoot) return { ok: false, error: "missing workspace root" };
      if (!rootPath) {
        if (source !== "dialog") return { ok: false, error: "missing export root" };
        const focused = BrowserWindow.getFocusedWindow() ?? mainWindow ?? null;
        const picked = focused
          ? await dialog.showOpenDialog(focused, { properties: ["openDirectory"] })
          : await dialog.showOpenDialog({ properties: ["openDirectory"] });
        if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, canceled: true };
        rootPath = picked.filePaths[0];
      }
      const rootAbs = normalizeLocalFsPath(rootPath) || rootPath;
      const workspaceAbs = workspaceRoot ? normalizeLocalFsPath(workspaceRoot) || workspaceRoot : undefined;
      if (action === "plan") {
        const planned = await planSourceExportFromDisk({
          rootPath: rootAbs,
          workspaceRoot: workspaceAbs,
          releasedPaths,
        });
        return { ok: true, rootPath: rootAbs, rootLabel: planned.rootLabel, plan: planned.plan };
      }
      let target = typeof payload?.savePath === "string" ? payload.savePath.trim() : "";
      if (!target) {
        const baseName = sanitizeExportBaseName(path.basename(rootAbs)) || "source";
        const picked = await showSaveDialogGuarded({
          defaultPath: path.join(app.getPath("downloads"), `${baseName}.zip`),
          filters: [{ name: "ZIP", extensions: ["zip"] }],
        });
        if ("timedOut" in picked && picked.timedOut) return { ok: false, error: "save-dialog-timeout" };
        if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
        target = picked.filePath;
      }
      const result = await writeSourceExportPackage({
        rootPath: rootAbs,
        workspaceRoot: workspaceAbs,
        targetPath: target,
        releasedPaths,
      });
      return {
        ok: true,
        path: result.targetPath,
        packageSha256: result.packageSha256,
        entryCount: result.plan.included.length,
        totalBytes: result.plan.totalBytes,
        releasedPaths: result.plan.releasedPaths,
        skipped: result.plan.skipped,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("import-canvas-package", async () => {
    if (remoteConfig) return { ok: false, error: "远程模式不支持导入本地资产包" };
    const focused = BrowserWindow.getFocusedWindow() ?? mainWindow ?? null;
    const dialogOptions: Electron.OpenDialogOptions = {
      properties: ["openFile", "openDirectory"],
      filters: [{ name: "View package", extensions: ["zip", "json"] }],
    };
    try {
      const picked = focused
        ? await dialog.showOpenDialog(focused, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true };
      const selected = picked.filePaths[0];
      const stat = await fs.promises.stat(selected);
      let rootDir = selected;
      if (stat.isFile()) {
        const zip = await fs.promises.readFile(selected);
        rootDir = configPath("canvas-imports", String(Date.now()));
        extractStoreZip(zip, rootDir);
      }
      const manifestPath = path.join(rootDir, "manifest.json");
      if (!fs.existsSync(manifestPath)) return { ok: false, error: "manifest.json missing" };
      const manifest = JSON.parse(await fs.promises.readFile(manifestPath, "utf8")) as unknown;
      return { ok: true, rootDir, manifest };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("list-enterprise-cases", async () => {
    const cfg = loadAgxConfig();
    const token = String(cfg.enterprise?.token ?? "").trim();
    const portalUrl = String(cfg.enterprise?.base_url ?? "").trim().replace(/\/+$/, "");
    if (!token || !portalUrl) return { ok: false, error: "enterprise-login-required" };
    try {
      return await listPublishedEnterpriseCases({ portalUrl, token });
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("fetch-enterprise-case", async (_event, caseId: unknown) => {
    const id = String(caseId ?? "").trim();
    if (!id) return { ok: false, error: "missing case id" };
    const cfg = loadAgxConfig();
    const token = String(cfg.enterprise?.token ?? "").trim();
    const portalUrl = String(cfg.enterprise?.base_url ?? "").trim().replace(/\/+$/, "");
    if (!token || !portalUrl) return { ok: false, error: "enterprise-login-required" };
    const rootDir = configPath("canvas-imports", id);
    try {
      const downloaded = await downloadEnterpriseCase({ portalUrl, token, id, destDir: rootDir });
      if (!downloaded.ok) return downloaded;
      const manifest = JSON.parse(await fs.promises.readFile(path.join(rootDir, "manifest.json"), "utf8")) as unknown;
      return { ok: true, rootDir, manifest };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("submit-enterprise-case", async (_event, payload: {
    title?: unknown;
    summary?: unknown;
    sourceRepo?: unknown;
    manifest?: unknown;
    files?: { path?: unknown; zipName?: unknown }[];
  }) => {
    const cfg = loadAgxConfig();
    const token = String(cfg.enterprise?.token ?? "").trim();
    const portalUrl = String(cfg.enterprise?.base_url ?? "").trim().replace(/\/+$/, "");
    if (!token || !portalUrl) return { ok: false, error: "enterprise-login-required" };
    try {
      const entries: { name: string; data: Buffer }[] = [];
      for (const file of Array.isArray(payload?.files) ? payload.files : []) {
        const filePath = String(file?.path ?? "").trim();
        const zipName = String(file?.zipName ?? "").trim().replace(/\\/g, "/");
        if (!filePath || !zipName || zipName.split("/").includes("..")) continue;
        const normalized = normalizeLocalFsPath(filePath);
        if (!normalized || !fs.existsSync(normalized)) continue;
        entries.push({ name: zipName, data: await fs.promises.readFile(normalized) });
      }
      entries.push({
        name: "manifest.json",
        data: Buffer.from(JSON.stringify(payload?.manifest ?? {}, null, 2), "utf8"),
      });
      const tmp = path.join(os.tmpdir(), `agx-case-${Date.now()}.zip`);
      await writeStoreZip(tmp, entries);
      const zip = await fs.promises.readFile(tmp);
      await fs.promises.unlink(tmp).catch(() => undefined);
      return await submitEnterpriseCase({
        portalUrl,
        token,
        title: String(payload?.title ?? "").trim(),
        summary: String(payload?.summary ?? ""),
        sourceRepo: String(payload?.sourceRepo ?? ""),
        manifest: payload?.manifest,
        zip,
      });
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  const READ_LOCAL_TEXT_MAX_BYTES = 512 * 1024;

  ipcMain.handle("read-local-text-file", async (_event, inputPath: string) => {
    try {
      const normalized = normalizeLocalFsPath(inputPath);
      if (!normalized) return { ok: false, error: "empty path" };
      if (!fs.existsSync(normalized)) {
        return { ok: false, error: `file not found: ${normalized}` };
      }
      const stat = await fs.promises.stat(normalized);
      if (stat.isDirectory()) {
        return { ok: false, error: "path is a directory" };
      }
      if (stat.size > READ_LOCAL_TEXT_MAX_BYTES) {
        return { ok: false, error: `file too large to read (${stat.size} bytes)` };
      }
      const buf = await fs.promises.readFile(normalized);
      const decoded = decodeLocalTextBuffer(buf);
      if (decoded.encodingError) {
        return { ok: false, error: decoded.encodingError };
      }
      return { ok: true, content: decoded.content, size: stat.size };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  /** Lightweight path metadata (size only) — for artifact list UI, not file contents. */
  ipcMain.handle("stat-local-path", async (_event, inputPath: string) => {
    try {
      const normalized = normalizeLocalFsPath(inputPath);
      if (!normalized) return { ok: false, error: "empty path" };
      const stat = await fs.promises.stat(normalized);
      return {
        ok: true,
        size: stat.size,
        isDirectory: stat.isDirectory(),
        mtimeMs: stat.mtimeMs,
      };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "write-local-text-file",
    async (
      _event,
      payload: {
        path?: string;
        content?: string;
        expectedMtimeMs?: number;
        eol?: "lf" | "crlf";
      },
    ) => {
      try {
        return await writeLocalTextFileAtomic(payload ?? {}, normalizeLocalFsPath);
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  /** Default Meta session workspace: ~/.agenticx/taskspaces/<sid>/default */
  const resolveSessionDefaultWorkspaceDir = async (sid: string): Promise<string> => {
    const fallback = configPath("taskspaces", sid, "default");
    try {
      const resp = await fetch(
        `${getStudioUrl()}/api/taskspace/workspaces?session_id=${encodeURIComponent(sid)}`,
        { headers: { "x-agx-desktop-token": getStudioToken() } },
      );
      if (resp.ok) {
        const data = (await resp.json()) as {
          ok?: boolean;
          workspaces?: Array<{ id?: string; path?: string }>;
        };
        const row = (data.workspaces || []).find((w) => String(w.id || "") === "default");
        const p = String(row?.path || "").trim();
        if (p) return normalizeLocalFsPath(p) || fallback;
      }
    } catch {
      // fall through
    }
    return fallback;
  };

  const uniqueLinkName = (destDir: string, sourcePath: string, used: Set<string>): string => {
    const base = path.basename(sourcePath) || "item";
    if (!used.has(base) && !fs.existsSync(path.join(destDir, base))) {
      used.add(base);
      return base;
    }
    const parent = path.basename(path.dirname(sourcePath)) || "dir";
    const alt = `${parent}_${base}`;
    if (!used.has(alt) && !fs.existsSync(path.join(destDir, alt))) {
      used.add(alt);
      return alt;
    }
    let i = 2;
    while (used.has(`${i}_${base}`) || fs.existsSync(path.join(destDir, `${i}_${base}`))) {
      i += 1;
    }
    const finalName = `${i}_${base}`;
    used.add(finalName);
    return finalName;
  };

  /**
   * Mount external files/folders into the session default workspace.
   * mode=link (default): symlink/junction; mode=reference: metadata only;
   * mode=copy: sandboxed copy. Paths already under default are skipped.
   */
  ipcMain.handle(
    "link-into-session-workspace",
    async (
      _event,
      payload: {
        sessionId?: string;
        sources?: string[];
        mode?: MountMode;
        /** User-initiated: skip covering-reference guard for mode=link. */
        explicit?: boolean;
      },
    ) => {
      try {
        const sid = String(payload?.sessionId || "").trim();
        if (!sid || !/^[A-Za-z0-9._-]+$/.test(sid)) {
          return { ok: false, error: "invalid sessionId" };
        }
        const modeRaw = String(payload?.mode || "link").trim().toLowerCase();
        const mode: MountMode =
          modeRaw === "reference" || modeRaw === "copy" || modeRaw === "link"
            ? modeRaw
            : "link";
        const explicit = Boolean(payload?.explicit);
        const rawSources = Array.isArray(payload?.sources) ? payload.sources : [];
        const defaultDir = await resolveSessionDefaultWorkspaceDir(sid);
        await fs.promises.mkdir(defaultDir, { recursive: true });
        const usedNames = new Set<string>();
        try {
          for (const name of await fs.promises.readdir(defaultDir)) {
            usedNames.add(name);
          }
        } catch {
          // ignore
        }
        const seen = new Set<string>();
        let linked = 0;
        const created: string[] = [];
        const failed: string[] = [];

        for (const raw of rawSources) {
          const source = normalizeLocalFsPath(String(raw || ""));
          if (!source || !fs.existsSync(source)) {
            if (source) failed.push(source);
            continue;
          }
          let st: fs.Stats;
          try {
            st = await fs.promises.lstat(source);
          } catch {
            failed.push(source);
            continue;
          }
          const sourceReal = await safeRealpath(source);
          if (seen.has(sourceReal)) continue;
          seen.add(sourceReal);
          if (await isRealpathUnder(source, defaultDir)) {
            continue;
          }
          // Never silently upgrade an existing reference/copy mount to link
          // (artifact auto-linker calls this IPC with default mode=link).
          const existing = await findMountForSource(defaultDir, sourceReal);
          if (existing) {
            if (mode === "link" && existing.mode !== "link") {
              continue;
            }
            if (existing.mode === mode) {
              linked += 1;
              created.push(path.join(defaultDir, existing.name));
              continue;
            }
          }
          // Block auto-link of a file already covered by a parent reference/copy mount.
          // User-initiated mounts pass explicit:true to opt out.
          if (mode === "link" && !explicit) {
            const covering = await findCoveringNonLinkMount(defaultDir, sourceReal);
            if (covering) {
              continue;
            }
          }
          const name = existing?.name || uniqueMountName(defaultDir, source, usedNames);
          const dest = path.join(defaultDir, name);
          const linkedAt = Date.now() / 1000;

          if (mode === "reference") {
            await upsertMount(defaultDir, {
              name,
              mode: "reference",
              source_path: sourceReal,
              linked_at: linkedAt,
            });
            linked += 1;
            created.push(dest);
            continue;
          }

          if (mode === "copy") {
            if (fs.existsSync(dest)) {
              // Keep existing copy; refresh metadata only.
              await upsertMount(defaultDir, {
                name,
                mode: "copy",
                source_path: sourceReal,
                linked_at: linkedAt,
                copy_rel: name,
              });
              linked += 1;
              created.push(dest);
              continue;
            }
            const copied = await copySourceIntoWorkspace({
              defaultDir,
              source: sourceReal,
              destName: name,
            });
            if (!copied.ok) {
              failed.push(source);
              console.warn("[link-into-session-workspace] copy failed:", source, copied.error);
              continue;
            }
            await upsertMount(defaultDir, {
              name,
              mode: "copy",
              source_path: sourceReal,
              linked_at: linkedAt,
              copy_rel: name,
            });
            linked += 1;
            created.push(copied.dest || dest);
            continue;
          }

          // mode === "link"
          if (!fs.existsSync(dest)) {
            const linkResult = await createWorkspaceLink({
              source: sourceReal,
              dest,
              isDirectory: st.isDirectory(),
            });
            if (!linkResult.ok) {
              failed.push(source);
              console.warn("[link-into-session-workspace] symlink failed:", dest, linkResult.error);
              continue;
            }
          }
          await upsertMount(defaultDir, {
            name,
            mode: "link",
            source_path: sourceReal,
            linked_at: linkedAt,
          });
          linked += 1;
          created.push(dest);
        }

        return {
          ok: true,
          defaultDir,
          homeDir: os.homedir(),
          linked,
          created,
          failed,
          mode,
        };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "unlink-from-session-workspace",
    async (
      _event,
      payload: { sessionId?: string; sources?: string[] },
    ) => {
      try {
        const sid = String(payload?.sessionId || "").trim();
        if (!sid || !/^[A-Za-z0-9._-]+$/.test(sid)) {
          return { ok: false, error: "invalid sessionId" };
        }
        const rawSources = Array.isArray(payload?.sources) ? payload.sources : [];
        const defaultDir = await resolveSessionDefaultWorkspaceDir(sid);
        let unlinked = 0;
        const failed: string[] = [];
        for (const raw of rawSources) {
          const source = normalizeLocalFsPath(String(raw || ""));
          if (!source) continue;
          try {
            const result = await removeMountForSource(defaultDir, source);
            if (result.removed) unlinked += 1;
          } catch (err) {
            failed.push(source);
            console.warn("[unlink-from-session-workspace] failed:", source, err);
          }
        }
        return { ok: failed.length === 0, defaultDir, unlinked, failed };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "copy-into-session-workspace",
    async (
      _event,
      payload: { sessionId?: string; sources?: string[] },
    ) => {
      try {
        const sid = String(payload?.sessionId || "").trim();
        if (!sid || !/^[A-Za-z0-9._-]+$/.test(sid)) {
          return { ok: false, error: "invalid sessionId" };
        }
        const rawSources = Array.isArray(payload?.sources) ? payload.sources : [];
        const defaultDir = await resolveSessionDefaultWorkspaceDir(sid);
        await fs.promises.mkdir(defaultDir, { recursive: true });
        const usedNames = new Set<string>();
        try {
          for (const name of await fs.promises.readdir(defaultDir)) usedNames.add(name);
        } catch {
          // ignore
        }
        let linked = 0;
        const created: string[] = [];
        const failed: string[] = [];
        for (const raw of rawSources) {
          const source = normalizeLocalFsPath(String(raw || ""));
          if (!source || !fs.existsSync(source)) {
            if (source) failed.push(source);
            continue;
          }
          if (await isRealpathUnder(source, defaultDir)) continue;
          const sourceReal = await safeRealpath(source);
          const name = uniqueMountName(defaultDir, source, usedNames);
          const copied = await copySourceIntoWorkspace({
            defaultDir,
            source: sourceReal,
            destName: name,
          });
          if (!copied.ok) {
            failed.push(source);
            continue;
          }
          await upsertMount(defaultDir, {
            name,
            mode: "copy",
            source_path: sourceReal,
            linked_at: Date.now() / 1000,
            copy_rel: name,
          });
          linked += 1;
          created.push(copied.dest || path.join(defaultDir, name));
        }
        return { ok: true, defaultDir, linked, created, failed };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "diff-session-workspace-copy",
    async (
      _event,
      payload: { sessionId?: string; name?: string },
    ) => {
      try {
        const sid = String(payload?.sessionId || "").trim();
        const name = String(payload?.name || "").trim();
        if (!sid || !/^[A-Za-z0-9._-]+$/.test(sid) || !name) {
          return { ok: false, error: "invalid sessionId or name" };
        }
        const defaultDir = await resolveSessionDefaultWorkspaceDir(sid);
        return await diffSessionWorkspaceCopy({ defaultDir, name });
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  ipcMain.handle(
    "apply-session-workspace-copy",
    async (
      _event,
      payload: { sessionId?: string; name?: string; force?: boolean },
    ) => {
      try {
        const sid = String(payload?.sessionId || "").trim();
        const name = String(payload?.name || "").trim();
        if (!sid || !/^[A-Za-z0-9._-]+$/.test(sid) || !name) {
          return { ok: false, error: "invalid sessionId or name", applied: [] };
        }
        const defaultDir = await resolveSessionDefaultWorkspaceDir(sid);
        return await applySessionWorkspaceCopy({
          defaultDir,
          name,
          force: !!payload?.force,
        });
      } catch (err) {
        return { ok: false, error: String(err), applied: [] };
      }
    },
  );

  /**
   * Materialize chat attachments as real files under <default>/attachments/.
   */
  ipcMain.handle(
    "materialize-session-attachments",
    async (
      _event,
      payload: {
        sessionId?: string;
        files?: Array<{
          name?: string;
          path?: string;
          dataBase64?: string;
          dataUrl?: string;
        }>;
      },
    ) => {
      try {
        const sid = String(payload?.sessionId || "").trim();
        if (!sid || !/^[A-Za-z0-9._-]+$/.test(sid)) {
          return { ok: false, error: "invalid sessionId", files: [] };
        }
        const files = Array.isArray(payload?.files) ? payload.files : [];
        const defaultDir = await resolveSessionDefaultWorkspaceDir(sid);
        const attachDir = path.join(defaultDir, "attachments");
        await fs.promises.mkdir(attachDir, { recursive: true });
        const used = new Set<string>();
        try {
          for (const name of await fs.promises.readdir(attachDir)) used.add(name);
        } catch {
          // ignore
        }
        const written: Array<{ name: string; path: string }> = [];

        for (const file of files) {
          const rawName = String(file?.name || path.basename(String(file?.path || "")) || "file").trim();
          const safeBase = rawName.replace(/[\\/:\0]/g, "_") || "file";
          let destName = safeBase;
          if (used.has(destName) || fs.existsSync(path.join(attachDir, destName))) {
            const ext = path.extname(safeBase);
            const stem = ext ? safeBase.slice(0, -ext.length) : safeBase;
            let i = 2;
            while (
              used.has(`${stem}_${i}${ext}`) ||
              fs.existsSync(path.join(attachDir, `${stem}_${i}${ext}`))
            ) {
              i += 1;
            }
            destName = `${stem}_${i}${ext}`;
          }
          used.add(destName);
          const dest = path.join(attachDir, destName);

          const srcPath = normalizeLocalFsPath(String(file?.path || ""));
          if (srcPath && fs.existsSync(srcPath)) {
            await fs.promises.copyFile(srcPath, dest);
            written.push({ name: destName, path: dest });
            continue;
          }

          let b64 = String(file?.dataBase64 || "").trim();
          const dataUrl = String(file?.dataUrl || "").trim();
          if (!b64 && dataUrl.startsWith("data:") && dataUrl.includes(",")) {
            b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
          }
          if (!b64) continue;
          const buf = Buffer.from(b64, "base64");
          await fs.promises.writeFile(dest, buf);
          written.push({ name: destName, path: dest });
        }

        return { ok: true, defaultDir, attachDir, files: written };
      } catch (err) {
        return { ok: false, error: String(err), files: [] };
      }
    },
  );

  /**
   * Legacy alias: symlink artifact paths into the session default workspace
   * (no longer copies into sessions/<sid>/task_artifacts).
   */
  ipcMain.handle(
    "stage-session-artifacts",
    async (
      _event,
      payload: { sessionId?: string; paths?: string[] },
    ) => {
      try {
        const sid = String(payload?.sessionId || "").trim();
        if (!sid || !/^[A-Za-z0-9._-]+$/.test(sid)) {
          return { ok: false, error: "invalid sessionId" };
        }
        const rawPaths = Array.isArray(payload?.paths) ? payload.paths : [];
        const result = (await (async () => {
          // Reuse the same handler body via direct invoke pattern:
          const defaultDir = await resolveSessionDefaultWorkspaceDir(sid);
          await fs.promises.mkdir(defaultDir, { recursive: true });
          const defaultResolved = path.resolve(defaultDir);
          const usedNames = new Set<string>();
          try {
            for (const name of await fs.promises.readdir(defaultDir)) usedNames.add(name);
          } catch {
            // ignore
          }
          const seen = new Set<string>();
          let linked = 0;
          for (const raw of rawPaths) {
            const source = normalizeLocalFsPath(String(raw || ""));
            if (!source || !fs.existsSync(source)) continue;
            let st: fs.Stats;
            try {
              st = await fs.promises.lstat(source);
            } catch {
              continue;
            }
            const resolvedSource = path.resolve(source);
            if (seen.has(resolvedSource)) continue;
            seen.add(resolvedSource);
            if (
              resolvedSource === defaultResolved ||
              resolvedSource.startsWith(defaultResolved + path.sep)
            ) {
              continue;
            }
            const name = uniqueLinkName(defaultDir, source, usedNames);
            const dest = path.join(defaultDir, name);
            try {
              await fs.promises.symlink(
                resolvedSource,
                dest,
                st.isDirectory() ? "dir" : "file",
              );
              linked += 1;
            } catch {
              try {
                await fs.promises.symlink(resolvedSource, dest);
                linked += 1;
              } catch {
                // skip failed link
              }
            }
          }
          return { ok: true as const, stagingDir: defaultDir, homeDir: os.homedir(), linked };
        })());
        return result;
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
  );

  const PREVIEW_FILE_MIME_BY_EXT: Record<string, string> = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".xls": "application/vnd.ms-excel",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };

  ipcMain.handle("load-local-file-data-url", async (_event, inputPath: string) => {
    try {
      const normalized = normalizeLocalFsPath(inputPath);
      if (!normalized) return { ok: false, error: "empty path" };
      if (!fs.existsSync(normalized)) {
        return { ok: false, error: "file not found" };
      }
      const stat = await fs.promises.stat(normalized);
      if (stat.isDirectory()) {
        return { ok: false, error: "path is a directory" };
      }
      const previewMaxBytes = previewMaxBytesForHost();
      if (stat.size > previewMaxBytes) {
        return { ok: false, error: previewLimitExceededMessage(previewMaxBytes) };
      }
      const ext = path.extname(normalized).toLowerCase();
      const mime = PREVIEW_FILE_MIME_BY_EXT[ext];
      if (!mime) {
        return { ok: false, error: `preview not allowed for extension: ${ext || "(none)"}` };
      }
      const buf = await fs.promises.readFile(normalized);
      return {
        ok: true,
        dataUrl: `data:${mime};base64,${buf.toString("base64")}`,
        mime,
        size: stat.size,
      };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("resolve-local-media-url", async (_event, inputPath: string) => {
    try {
      const resolved = resolveAllowedLocalVideoFile(String(inputPath || ""), {
        normalizePath: normalizeLocalFsPath,
        isFile: (absolutePath) => {
          try {
            return fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile();
          } catch {
            return false;
          }
        },
      });
      if (!resolved) {
        return { ok: false, error: "video preview not allowed" };
      }
      return {
        ok: true,
        url: buildLocalMediaUrl(resolved),
        mime: localVideoMime(resolved),
      };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "install-from-skillhub",
    async (
      _event,
      args: {
        slug: string;
      }
    ) => {
      const studioUrl = getStudioUrl();
      try {
        const resp = await fetch(`${studioUrl}/api/registry/skillhub/install`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
          body: JSON.stringify({ slug: args.slug }),
        });
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err), fallback_to_agent: true };
      }
    }
  );

  ipcMain.handle(
    "install-from-registry",
    async (
      _event,
      args: {
        source: string;
        name: string;
        owner?: string;
        acknowledgeHighRisk?: boolean;
        confirmNonHighRisk?: boolean;
      }
    ) => {
      const studioUrl = getStudioUrl();
      try {
        const resp = await fetch(`${studioUrl}/api/registry/install`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
          body: JSON.stringify({
            source: args.source,
            name: args.name,
            owner: args.owner ?? "",
            acknowledge_high_risk: Boolean(args.acknowledgeHighRisk),
            confirm_non_high_risk: Boolean(args.confirmNonHighRisk),
          }),
        });
        return await resp.json();
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    }
  );

  ipcMain.handle("install-from-registry-preview", async (_event, args: { source: string; name: string; owner?: string }) => {
    const studioUrl = getStudioUrl();
    try {
      const resp = await fetch(`${studioUrl}/api/registry/install-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-agx-desktop-token": getStudioToken() },
        body: JSON.stringify({ source: args.source, name: args.name, owner: args.owner ?? "" }),
      });
      return await resp.json();
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle(
    "terminal-spawn",
    async (
      event,
      payload: {
        id: string;
        cwd: string;
        cols?: number;
        rows?: number;
        tabId?: string;
        shellOnly?: boolean;
      },
    ) => {
      const ptyMod = requireNodePty();
      if (!ptyMod) return { ok: false as const, error: "node-pty unavailable" };
      // Fall back to home dir if the requested cwd no longer exists
      const rawCwd = (payload.cwd || "").trim();
      const cwd = (rawCwd && fs.existsSync(rawCwd)) ? rawCwd : os.homedir();
      const id = (payload.id || "").trim();
      if (!id) return { ok: false as const, error: "missing id" };
      if (terminalSessions.has(id)) {
        killTerminalSession(id);
      }
      const cols = Math.max(40, Math.min(300, Number(payload.cols) || 80));
      const rows = Math.max(10, Math.min(200, Number(payload.rows) || 24));
      const wc = event.sender;

      let shellPath: string;
      let shellArgs: string[];
      if (process.platform === "win32") {
        shellPath = "powershell.exe";
        shellArgs = ["-NoLogo"];
      } else {
        // Prefer the user's login shell; fall back to zsh then bash.
        // Use -i (interactive) so PS1 / rcfiles load, but avoid -l (login)
        // which re-runs /etc/zprofile and can clobber PATH or call `exit`.
        const candidate = process.env.SHELL || "";
        shellPath = (candidate && fs.existsSync(candidate)) ? candidate
          : (fs.existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash");
        shellArgs = ["-i"];
      }

      try {
        const ptyProcess = ptyMod.spawn(shellPath, shellArgs, {
          name: "xterm-256color",
          cols,
          rows,
          cwd,
          env: (() => {
            // Prevent any rc-file from reading a stale PS1/ENV that calls exit
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { BASH_ENV: _ignored, ...rest } = process.env;
            return { ...rest, TERM: "xterm-256color" } as Record<string, string>;
          })(),
        });
        terminalSessions.set(id, { kind: "pty", pty: ptyProcess, wc });
        const bindTabId = String(payload.tabId ?? "").trim();
        if (bindTabId && payload.shellOnly) {
          registerShellTabPty(bindTabId, id);
        }
        ptyProcess.onData((data) => {
          if (!wc.isDestroyed()) {
            wc.send("terminal-data", { id, data });
          }
        });
        ptyProcess.onExit(() => {
          terminalSessions.delete(id);
          if (!wc.isDestroyed()) {
            wc.send("terminal-exit", { id });
          }
        });
        return { ok: true as const, id };
      } catch (err) {
        return { ok: false as const, error: String(err) };
      }
    }
  );

  ipcMain.handle("terminal-write", async (_event, payload: { id: string; data: string }) => {
    const sess = terminalSessions.get(payload.id);
    if (!sess) return { ok: false };
    if (sess.kind === "bridge") {
      const url = `${sess.baseUrl}/v1/sessions/${encodeURIComponent(sess.sessionId)}/write`;
      const ok = await ccBridgeHttpPostJson(url, sess.token, { data: payload.data });
      return { ok };
    }
    try {
      sess.pty.write(payload.data);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle("terminal-write-by-tab", async (_event, payload: { tabId: string; data: string }) => {
    const tabId = (payload.tabId || "").trim();
    if (!tabId) return { ok: false };
    const sessionKinds = new Map<string, "pty" | "bridge">();
    for (const [id, sess] of terminalSessions.entries()) {
      sessionKinds.set(id, sess.kind);
    }
    const id = resolveTabWriteSessionId(tabId, sessionKinds, false);
    if (!id) return { ok: false };
    const sess = terminalSessions.get(id);
    if (!sess) return { ok: false };
    if (sess.kind === "bridge") {
      if (isLikelyCodebuddyLoginPayload(payload.data) || isBareCodebuddyReplLoginPayload(payload.data)) {
        return { ok: false, id, error: "codebuddy_login_requires_native_shell" };
      }
      const url = `${sess.baseUrl}/v1/sessions/${encodeURIComponent(sess.sessionId)}/write`;
      const ok = await ccBridgeHttpPostJson(url, sess.token, { data: payload.data });
      return { ok, id };
    }
    try {
      sess.pty.write(payload.data);
      return { ok: true, id };
    } catch {
      return { ok: false };
    }
  });

  /** Write only to a native shell PTY for this tab — never CodeBuddy/cc-bridge REPL. */
  ipcMain.handle(
    "terminal-write-pty-by-tab",
    async (
      _event,
      payload: { tabId: string; data: string; requireRegistered?: boolean },
    ) => {
      const tabId = (payload.tabId || "").trim();
      if (!tabId) return { ok: false, error: "missing_tab" };
      if (isBareCodebuddyReplLoginPayload(payload.data)) {
        return { ok: false, error: "bare_login_refused" };
      }
      const sessionKinds = new Map<string, "pty" | "bridge">();
      for (const [id, sess] of terminalSessions.entries()) {
        sessionKinds.set(id, sess.kind);
      }
      const requireRegistered = payload.requireRegistered === true;
      const id = requireRegistered
        ? resolveRegisteredShellPtySessionId(tabId, sessionKinds)
        : resolveNativeShellPtySessionId(tabId, sessionKinds);
      if (!id || isBridgeTerminalSessionId(id)) {
        return { ok: false, error: "native_shell_pty_missing" };
      }
      const sess = terminalSessions.get(id);
      if (!sess || sess.kind !== "pty") {
        return { ok: false, error: "native_shell_pty_missing" };
      }
      try {
        sess.pty.write(payload.data);
        return { ok: true, id };
      } catch {
        return { ok: false, error: "pty_write_failed" };
      }
    },
  );

  ipcMain.handle(
    "terminal-has-pty-for-tab",
    async (_event, payload: { tabId: string; requireRegistered?: boolean }) => {
      const tabId = (payload.tabId || "").trim();
      if (!tabId) return { ok: false };
      const sessionKinds = new Map<string, "pty" | "bridge">();
      for (const [id, sess] of terminalSessions.entries()) {
        sessionKinds.set(id, sess.kind);
      }
      const id =
        payload.requireRegistered === true
          ? resolveRegisteredShellPtySessionId(tabId, sessionKinds)
          : resolveNativeShellPtySessionId(tabId, sessionKinds);
      if (!id || isBridgeTerminalSessionId(id)) return { ok: false };
      return { ok: true, id };
    },
  );

  ipcMain.handle("terminal-resize", async (_event, payload: { id: string; cols: number; rows: number }) => {
    const sess = terminalSessions.get(payload.id);
    if (!sess) return { ok: false };
    const cols = Math.max(2, Math.min(300, Math.floor(payload.cols)));
    const rows = Math.max(2, Math.min(200, Math.floor(payload.rows)));
    if (sess.kind === "bridge") {
      const url = `${sess.baseUrl}/v1/sessions/${encodeURIComponent(sess.sessionId)}/resize`;
      const ok = await ccBridgeHttpPostJson(url, sess.token, { cols, rows });
      return { ok };
    }
    try {
      sess.pty.resize(cols, rows);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle(
    "terminal-bridge-attach",
    async (
      event,
      payload: {
        id: string;
        sessionId: string;
        baseUrl: string;
        token: string;
        cols?: number;
        rows?: number;
      }
    ) => {
      const id = (payload.id || "").trim();
      const sessionId = (payload.sessionId || "").trim();
      const baseUrl = (payload.baseUrl || "").trim().replace(/\/$/, "");
      const token = (payload.token || "").trim();
      if (!id || !sessionId || !baseUrl || !token) {
        return { ok: false as const, error: "missing id, sessionId, baseUrl, or token" };
      }
      const wc = event.sender;
      killTerminalSession(id);
      const cols = Math.max(40, Math.min(300, Number(payload.cols) || 80));
      const rows = Math.max(10, Math.min(200, Number(payload.rows) || 24));
      const abort = new AbortController();
      const streamUrl = `${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/stream`;
      const resizeUrl = `${baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/resize`;

      terminalSessions.set(id, { kind: "bridge", wc, baseUrl, token, sessionId, abort });

      void (async () => {
        try {
          await ccBridgeHttpPostJson(resizeUrl, token, { cols, rows }, abort.signal).catch(() => {
            /* best-effort */
          });
          const utf8Decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
          if (ccBridgeUrlIsLoopback(streamUrl)) {
            const streamOk = await ccBridgeHttpGetStreamLoopback(streamUrl, token, abort.signal, (chunk) => {
              if (wc.isDestroyed()) return;
              const s = utf8Decoder.decode(chunk, { stream: true });
              if (s) {
                wc.send("terminal-data", { id, data: s });
              }
            });
            if (!streamOk) {
              return;
            }
            const tail = utf8Decoder.decode();
            if (tail && !wc.isDestroyed()) {
              wc.send("terminal-data", { id, data: tail });
            }
          } else {
            const resp = await fetch(streamUrl, {
              headers: { Authorization: `Bearer ${token}` },
              signal: abort.signal,
            });
            if (!resp.ok || !resp.body) {
              return;
            }
            const reader = resp.body.getReader();
            while (true) {
              const { done, value } = await reader.read();
              if (done) {
                const tailRemote = utf8Decoder.decode();
                if (tailRemote && !wc.isDestroyed()) {
                  wc.send("terminal-data", { id, data: tailRemote });
                }
                break;
              }
              if (value && value.length > 0 && !wc.isDestroyed()) {
                const s = utf8Decoder.decode(value, { stream: true });
                if (s) {
                  wc.send("terminal-data", { id, data: s });
                }
              }
            }
          }
        } catch (err) {
          const name = err && typeof err === "object" && "name" in err ? String((err as { name?: string }).name) : "";
          if (name !== "AbortError") {
            console.error("[terminal-bridge-attach] stream error:", err);
          }
        } finally {
          terminalSessions.delete(id);
          if (!wc.isDestroyed()) {
            wc.send("terminal-exit", { id });
          }
        }
      })();

      return { ok: true as const, id };
    }
  );

  ipcMain.handle("terminal-kill", (_event, id: string) => {
    killTerminalSession((id || "").trim());
    return { ok: true };
  });
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (focusSplashIfOpen()) return;
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.setName(DESKTOP_DISPLAY_NAME);

  app.whenReady().then(async () => {
    try {
      protocol.handle(LOCAL_MEDIA_SCHEME, (request) => {
        const resolved = resolveAllowedLocalVideoFile(parseLocalMediaPath(request.url), {
          normalizePath: normalizeLocalFsPath,
          isFile: (absolutePath) => {
            try {
              return fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile();
            } catch {
              return false;
            }
          },
        });
        if (!resolved) {
          return new Response("forbidden", { status: 403 });
        }
        return electronNet.fetch(pathToFileURL(resolved).href);
      });
      logProxyConfig();
      if (process.platform === "win32" || process.platform === "linux") {
        Menu.setApplicationMenu(null);
      } else {
        Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate()));
      }
      if (process.platform === "darwin") {
        const iconPath = app.isPackaged
          ? path.join(process.resourcesPath, "assets", "icon.png")
          : path.resolve(process.cwd(), "assets", "icon.png");
        if (fs.existsSync(iconPath)) {
          app.dock?.setIcon(iconPath);
        }
      }

      configureSplashLayoutThemeReader(() => {
        const theme = loadLayoutData().theme;
        return theme === "light" ? "light" : "dark";
      });
      registerSplashIpcHandlers({
        showMainWindow: () => {
          if (startHidden) return;
          showMainWindowSafely();
        },
        quitApp: () => app.quit(),
      });
      const presence = loadAutomationConfigFromAgx(loadAgxConfig());
      const loginInfo = app.getLoginItemSettings();
      startHidden = shouldStartHidden({
        argv: process.argv,
        wasOpenedAtLogin: Boolean(loginInfo.wasOpenedAtLogin),
        wasOpenedAsHidden: Boolean((loginInfo as { wasOpenedAsHidden?: boolean }).wasOpenedAsHidden),
        isPackaged: app.isPackaged,
      });
      applyLoginItemFromConfig(loadAgxConfig());
      if (!presence.notify_bootstrapped) {
        bootstrapWelcomeNotification();
        persistNotifyBootstrapped(loadAgxConfig());
      }
      if (!startHidden) {
        createSplashWindow();
      }

      // Register basic IPC handlers immediately so the renderer never hits
      // "No handler registered" errors during the agx serve startup delay.
      registerEarlyIpc();

      remoteConfig = loadRemoteConfig();

      // Register the FULL IPC handler set BEFORE the long
      // `await startStudioServe()` below. On macOS `app.on("activate")`
      // fires during that await and — together with the idempotent
      // `createWindow()` guard — opens the window early. The renderer
      // then boots and a burst of invoke("load-agx-account"),
      // invoke("list-avatars"), invoke("list-groups"),
      // invoke("load-automation-tasks"), invoke("load-feishu-binding"),
      // invoke("load-mcp-status") etc. fires on mount. If those handlers
      // are still inside the deferred `registerIpc()` call, every one
      // rejects with "No handler registered for 'X'" and each affected
      // panel falls into its empty-state fallback — the user sees
      // "account logged out / 0 agents / no history / settings reset"
      // even though all of that data is safely on disk. A second launch
      // "fixes" it only because the backend warms up faster and the
      // timing lands differently.
      //
      // Moving registration up is safe: handlers either read local files
      // (~/.agenticx, SQLite) that don't depend on the backend, or proxy
      // to `getStudioUrl()` at invoke time — in the latter case early
      // registration just means the renderer sees the same graceful
      // "fetch failed while serve is still booting" response it would
      // see a few seconds later. No handler references state that's
      // only created inside startStudioServe / waitServeReady.
      registerIpc();

      const startLocalBackendFlow = async (): Promise<boolean> => {
        const bundledPath = resolveBundledBackend();
        if (!bundledPath) {
          const agxOk = await checkAgxCli();
          if (!agxOk) {
            const installDocsUrl = "https://www.agxbuilder.com/docs/getting-started/installation";
            const ctxHint = app.isPackaged
              ? "当前为发布版安装包但未内嵌后端，且未检测到 agx 命令。可选："
              : "当前为开发构建，且未检测到 agx 命令。可选：";
            await closeSplash({ fade: false });
            const { response } = await dialog.showMessageBox({
              type: "warning",
              title: "缺少 agx 命令行工具",
              message: "Near 需要本地 agx CLI 或内嵌后端才能启动",
              detail: [
                ctxHint,
                "",
                "1) 安装 agx（终端）：",
                "   pip install agenticx",
                "   或见官方安装脚本说明",
                "",
                "2) 在「设置」中启用远程服务器模式，连接已部署的 agx serve",
                "",
                "3) 发布版安装包会内嵌 agx-server：macOS 使用 packaging/build_dmg.sh；Windows 使用 packaging/build_windows_installer.ps1",
              ].join("\n"),
              buttons: ["查看安装说明", "退出"],
              defaultId: 0,
              cancelId: 1,
            });
            if (response === 0) {
              void shell.openExternal(installDocsUrl);
            }
            app.quit();
            return false;
          }
        }

        updateSplashStage("backend-starting");
        await startStudioServe();
        updateSplashStage("backend-waiting");
        await waitServeReady();
        markStudioReady();
        startFeishuProcess();
        void startWechatSidecar();
        return true;
      };

      // Persist `remote_server.enabled = false` so subsequent launches stay
      // on local mode after the user falls back from an unreachable remote.
      const disableRemoteInConfig = (): void => {
        try {
          const cfg = loadAgxConfig();
          if (cfg.remote_server) {
            cfg.remote_server = { ...cfg.remote_server, enabled: false };
            saveAgxConfig(cfg);
          }
        } catch (err) {
          console.warn("[main] failed to disable remote_server in config:", err);
        }
      };

      if (remoteConfig) {
        updateSplashStage("pinging-remote");
        let connected = await pingRemoteServer(remoteConfig);
        while (!connected) {
          await closeSplash({ fade: false });
          const { response } = await dialog.showMessageBox({
            type: "warning",
            title: "无法连接远程服务器",
            message: `无法连接到 ${remoteConfig.url}`,
            detail: [
              "你之前配置了远程后端（公司/云服务器），现在似乎不可达。",
              "",
              "请检查：",
              "1. 云主机上 agx serve 是否已启动",
              "2. URL 和端口是否正确（是否需要在内网/VPN 环境）",
              "3. 防火墙是否放行",
              "4. Token 是否匹配",
              "",
              "或者切换回本地模式：使用本机内嵌/本地安装的 agx serve 启动。",
            ].join("\n"),
            buttons: ["重试", "切换到本地模式", "退出"],
            defaultId: 0,
            cancelId: 2,
          });
          if (response === 0) {
            connected = await pingRemoteServer(remoteConfig);
            continue;
          }
          if (response === 1) {
            disableRemoteInConfig();
            remoteConfig = null;
            notifyRendererConnectionModeChanged();
            const ok = await startLocalBackendFlow();
            if (!ok) return;
            break;
          }
          app.quit();
          return;
        }
        if (remoteConfig && connected) {
          markStudioReady();
        }
      } else {
        const ok = await startLocalBackendFlow();
        if (!ok) return;
      }

      // registerIpc() was moved above the backend-await block so the
      // renderer can't hit "No handler registered" when `app.on("activate")`
      // races with the studio-serve cold start.
      applyPreventSleepFromConfig(loadAgxConfig());
      applyLoginItemFromConfig(loadAgxConfig());
      // HA mode: server 侧调度器启用时，Electron 侧不再启动，避免双触发。
      if (!isServerAutomationScheduler(loadAgxConfig())) {
        automationScheduler.start();
      }
      // 与 commandLine proxy-bypass-list 互补：部分 Chromium/Electron 版本下仅 appendSwitch 仍会让
      // 渲染进程 fetch(127.0.0.1) 走系统代理 → TypeError: network error；显式声明环回绕过。
      await session.defaultSession.setProxy({
        proxyBypassRules: "<-loopback>,127.0.0.1,localhost,[::1]",
      });
      createWindow();
      startSkillsDirWatcher();
      createTray();
    } catch (error) {
      await closeSplash({ fade: false });
      await dialog.showErrorBox(
        "Near 启动失败",
        remoteConfig
          ? `无法连接远程服务器。\n\n${String(error)}`
          : `无法启动本地服务，请检查 agx 是否可用。\n\n${String(error)}`
      );
      app.quit();
    }
  });

  app.on("activate", () => {
    if (focusSplashIfOpen()) return;
    // Avoid creating the window before backend mode is resolved — otherwise
    // preload argv bakes in stale remote scope until a full reload.
    if (!studioReady) return;
    if (!mainWindow) {
      createWindow();
      return;
    }
    mainWindow.show();
    mainWindow.focus();
  });

  app.on("before-quit", () => {
    isQuitting = true;
    void flushActionAuditOnce(actionAuditUploaderDeps()).catch(() => null);
    automationScheduler.stop();
    stopSkillsDirWatcher();
    killAllTerminalSessions();
    stopFeishuProcess();
    if (tmeetAuthProcess) {
      try { tmeetAuthProcess.kill("SIGTERM"); } catch { /* noop */ }
      tmeetAuthProcess = null;
    }
    stopWechatSidecar();
    stopConnectorRuntime();
    stopStudioServe();
    stopNearBrowserBridge();
  });
}
