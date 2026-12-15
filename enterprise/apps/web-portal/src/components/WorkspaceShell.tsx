"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { HttpChatClient, MockChatClient } from "@agenticx/sdk-ts";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  MachiAvatar,
  Separator,
  Toaster,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  toast,
  useLocale,
  useUiTheme,
} from "@agenticx/ui";
import { getEnterpriseVersionLabel } from "@agenticx/branding";
import { resolveAdminConsoleUrl } from "../lib/admin-console-url";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Crown,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  MessageSquarePlus,
  Microscope,
  Monitor,
  Moon,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Settings,
  Sun,
  Trash2,
  Languages,
  Users,
  Waypoints,
} from "lucide-react";
import {
  ChatLocaleProvider,
  createPortalChatHistoryClient,
  disposeHistoryOutbox,
  startHistoryOutboxCoordinator,
  useChatStore,
  useUsableViewport,
  usableViewportStyle,
  type HistoryAppendPayload,
} from "@agenticx/feature-chat";
import {
  refreshSessionKeepalive,
  shouldRenewVisibleSession,
} from "../lib/session-keepalive";
import { MachiChatView } from "./MachiChatView";
import { QuotaCard } from "./QuotaCard";
import { SettingsPanel } from "./settings/SettingsPanel";
import { SessionGeneratingDots } from "./SessionGeneratingDots";
import { HistorySessionsPanel } from "./HistorySessionsPanel";
import { MaSessionPeek } from "./MaSessionPeek";
import { maStatusLabel } from "../lib/ma-transcript-map";
import type { MaPublicSession } from "../lib/ma-public-dto";
import {
  groupHistory,
  sortHistorySessions,
  type HistoryListItem,
} from "../lib/history-grouping";

type WorkspaceShellProps = {
  userEmail: string;
  userScopes: string[];
};

type PanelMode = "chat" | "settings";
type HistorySession = HistoryListItem;

const COLLAPSED_KEY = "agenticx-portal-sidebar-collapsed";
const HISTORY_SECTION_KEY = "agenticx-portal-history-section-collapsed";

export function WorkspaceShell({ userEmail, userScopes }: WorkspaceShellProps) {
  const router = useRouter();
  const t = useTranslations("workspace");
  const showAdminEntry = userScopes.includes("admin:enter");
  const { locale, setLocale } = useLocale();
  const { resolved: resolvedTheme, theme, setTheme, toggle: toggleTheme } = useUiTheme();
  const sessions = useChatStore((s) => s.sessions);
  const activeSessionId = useChatStore((s) => s.activeSessionId);
  const activeModel = useChatStore((s) => s.activeModel);
  const [sessionModelIds, setSessionModelIds] = React.useState<string[]>([]);
  const [deptDefaultModelId, setDeptDefaultModelId] = React.useState<string | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    void fetch("/api/me/models", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { data?: { models?: Array<{ id: string }>; deptDefaultModelId?: string | null } } | null) => {
        if (cancelled || !json?.data) return;
        setSessionModelIds((json.data.models ?? []).map((m) => m.id));
        setDeptDefaultModelId(json.data.deptDefaultModelId ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const pickedSessionModel = React.useCallback(() => {
    if (activeModel && sessionModelIds.includes(activeModel)) return activeModel;
    if (deptDefaultModelId && sessionModelIds.includes(deptDefaultModelId)) return deptDefaultModelId;
    return sessionModelIds[0] || activeModel || "deepseek-chat";
  }, [activeModel, sessionModelIds, deptDefaultModelId]);
  const messages = useChatStore((s) => s.messages);
  const historyLoading = useChatStore((s) => s.historyLoading);
  const createSession = useChatStore((s) => s.createSession);
  const switchSession = useChatStore((s) => s.switchSession);
  const renameSessionInStore = useChatStore((s) => s.renameSession);
  const pinSessionInStore = useChatStore((s) => s.pinSession);
  const deleteSessionInStore = useChatStore((s) => s.deleteSession);
  const deleteSessionsInStore = useChatStore((s) => s.deleteSessions);
  const streamStateBySessionId = useChatStore((s) => s.streamStateBySessionId);

  const history = React.useMemo<HistorySession[]>(
    () =>
      sortHistorySessions(
        sessions.map((session) => ({
          id: session.id,
          title: session.title,
          createdAt: new Date(session.created_at).getTime(),
          pinnedAt: session.pinned_at ? new Date(session.pinned_at).getTime() : null,
          preview: session.preview,
        })),
      ),
    [sessions],
  );

  const [collapsed, setCollapsed] = React.useState(false);
  const [historySectionCollapsed, setHistorySectionCollapsed] = React.useState(false);
  const [historyPanelOpen, setHistoryPanelOpen] = React.useState(false);
  const [maSessions, setMaSessions] = React.useState<MaPublicSession[]>([]);
  const [maPeekSessionId, setMaPeekSessionId] = React.useState<string | null>(null);
  const [maNextBeforeId, setMaNextBeforeId] = React.useState<string | null>(null);
  const [maListState, setMaListState] = React.useState<"loading" | "ready" | "error">("loading");
  const maListRequestRef = React.useRef(0);
  const maSessionsRef = React.useRef<MaPublicSession[]>([]);

  const loadMaSessions = React.useCallback(async (beforeId?: string) => {
    const token = ++maListRequestRef.current;
    if (!beforeId && maSessionsRef.current.length === 0) setMaListState("loading");
    const query = beforeId ? `?limit=50&before_id=${encodeURIComponent(beforeId)}` : "?limit=50";
    try {
      const res = await fetch(`/api/ma-sessions${query}`, { cache: "no-store" });
      if (token !== maListRequestRef.current) return;
      if (!res.ok) throw new Error("ma list request failed");
      const json = (await res.json()) as {
        data?: { items?: MaPublicSession[]; nextBeforeId?: string | null };
      };
      if (token !== maListRequestRef.current) return;
      const items = json.data?.items ?? [];
      setMaNextBeforeId(json.data?.nextBeforeId ?? null);
      let merged = items;
      if (beforeId) {
        const byId = new Map(maSessionsRef.current.map((session) => [session.id, session]));
        for (const item of items) byId.set(item.id, item);
        merged = [...byId.values()];
      }
      maSessionsRef.current = merged;
      setMaSessions(merged);
      setMaListState("ready");
    } catch {
      if (token !== maListRequestRef.current) return;
      // Never surface the raw error. With an existing list, keep it visible;
      // only an empty list falls into the retryable error state.
      if (maSessionsRef.current.length === 0) setMaListState("error");
      else setMaListState("ready");
    }
  }, []);

  React.useEffect(() => {
    void loadMaSessions();
  }, [loadMaSessions]);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const workspaceRef = React.useRef<HTMLElement>(null);
  const compactViewport = useUsableViewport(workspaceRef);
  const [panelMode, setPanelMode] = React.useState<PanelMode>("chat");
  const [deepResearchMode, setDeepResearchMode] = React.useState(false);
  /** Tenant gate: sidebar entry hidden when admin disables deep research. Default ON. */
  const [deepResearchAvailable, setDeepResearchAvailable] = React.useState(true);

  const activeSessionEmpty = React.useMemo(() => {
    if (!activeSessionId) return true;
    return !messages.some((message) => message.session_id === activeSessionId);
  }, [activeSessionId, messages]);

  const applyDeepResearchAvailable = React.useCallback((enabled: boolean) => {
    setDeepResearchAvailable(enabled);
    if (!enabled) setDeepResearchMode(false);
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/me/web-search", { cache: "no-store" });
        const json = (await res.json()) as {
          data?: { deepResearchEnabled?: boolean };
        };
        if (cancelled || !res.ok) return;
        applyDeepResearchAvailable(json.data?.deepResearchEnabled ?? true);
      } catch {
        // Keep product default ON when the flag cannot be loaded.
      }
    })();
    const onConfig = (event: Event) => {
      const detail = (event as CustomEvent<{ deepResearchEnabled?: boolean }>).detail;
      if (typeof detail?.deepResearchEnabled === "boolean") {
        applyDeepResearchAvailable(detail.deepResearchEnabled);
      }
    };
    window.addEventListener("agenticx:web-search-config", onConfig);
    return () => {
      cancelled = true;
      window.removeEventListener("agenticx:web-search-config", onConfig);
    };
  }, [applyDeepResearchAvailable]);

  React.useEffect(() => {
    try {
      const stored = window.localStorage.getItem(COLLAPSED_KEY);
      if (stored === "1") setCollapsed(true);
      const historyStored = window.localStorage.getItem(HISTORY_SECTION_KEY);
      if (historyStored === "1") setHistorySectionCollapsed(true);
    } catch {
      // noop
    }
  }, []);

  React.useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {
      // noop
    }
  }, [collapsed]);

  React.useEffect(() => {
    try {
      window.localStorage.setItem(HISTORY_SECTION_KEY, historySectionCollapsed ? "1" : "0");
    } catch {
      // noop
    }
  }, [historySectionCollapsed]);

  const client = React.useMemo(() => {
    const mode = process.env.NEXT_PUBLIC_CHAT_CLIENT_MODE;
    if (mode === "mock") return new MockChatClient();
    return new HttpChatClient({ endpoint: "/api/chat/completions" });
  }, []);

  const onNewChat = React.useCallback(() => {
    void createSession({ defaultModel: pickedSessionModel(), title: t("newChat") });
    setMaPeekSessionId(null);
    setDeepResearchMode(false);
    setPanelMode("chat");
    setMobileOpen(false);
  }, [createSession, pickedSessionModel, t]);

  const onDeepResearchNav = React.useCallback(() => {
    void createSession({ defaultModel: pickedSessionModel(), title: t("newChat") });
    setMaPeekSessionId(null);
    setDeepResearchMode(true);
    setPanelMode("chat");
    setMobileOpen(false);
  }, [createSession, pickedSessionModel, t]);

  const onSelectSession = React.useCallback((id: string) => {
    void switchSession(id);
    setMaPeekSessionId(null);
    setDeepResearchMode(false);
    setPanelMode("chat");
    setMobileOpen(false);
  }, [switchSession]);

  const onRenameSession = React.useCallback((id: string) => {
    const current = history.find((item) => item.id === id);
    const next = window.prompt(t("renameSessionPrompt"), current?.title ?? "");
    if (!next) return;
    void renameSessionInStore(id, next);
  }, [history, renameSessionInStore, t]);

  const onDeleteSession = React.useCallback(
    (id: string) => {
      if (!window.confirm(t("deleteSessionConfirm"))) return;
      void deleteSessionInStore(id);
    },
    [deleteSessionInStore, t],
  );

  const onPinSession = React.useCallback(
    (id: string, pinned: boolean) => {
      void pinSessionInStore(id, pinned);
    },
    [pinSessionInStore],
  );

  const onDeleteManySessions = React.useCallback(
    (ids: string[]) => {
      void deleteSessionsInStore(ids);
    },
    [deleteSessionsInStore],
  );

  React.useEffect(() => {
    let cancelled = false;
    const historyClient = createPortalChatHistoryClient();
    (async () => {
      try {
        const res = await fetch("/api/auth/session", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as {
          data?: { tenantId?: string; userId?: string };
        };
        const tenantId = json.data?.tenantId?.trim();
        const userId = json.data?.userId?.trim();
        if (!tenantId || !userId || cancelled) return;
        const principal = { tenantId, userId };
        useChatStore.getState().setHistoryPrincipal(principal);
        startHistoryOutboxCoordinator(
          principal,
          {
            async appendMessages(sessionId, messages, opts) {
              await historyClient.appendMessages(
                sessionId,
                messages as HistoryAppendPayload[],
                {
                  operationId: opts.operationId,
                  payloadHash: opts.payloadHash,
                  retries: 5,
                },
              );
            },
          },
          {
            onSyncStateChange(bySessionId) {
              useChatStore.getState().setHistorySyncBySessionId(bySessionId);
            },
            async onFlushSuccess(sessionIds) {
              for (const sessionId of sessionIds) {
                await useChatStore.getState().refetchSessionMessages(sessionId);
              }
            },
          },
        );
      } catch {
        // Principal not ready — outbox stays idle until next mount/login.
      }
    })();
    return () => {
      cancelled = true;
      disposeHistoryOutbox();
      useChatStore.getState().setHistoryPrincipal(null);
    };
  }, []);

  React.useEffect(() => {
    let stopped = false;
    let mismatched = false;
    let renewing = false;
    let expiresAtMs: number | null = null;
    const renewIfNeeded = () => {
      if (stopped || mismatched || renewing) return;
      const visible = document.visibilityState === "visible";
      if (!shouldRenewVisibleSession(expiresAtMs, Date.now(), visible)) return;
      renewing = true;
      void refreshSessionKeepalive({
        expectedPrincipal: useChatStore.getState().historyPrincipal,
        fetcher: (input, init) => fetch(input, init),
        isActive: () => !stopped && !mismatched,
        onPrincipalMismatch() {
          mismatched = true;
          toast.error("登录账号已变化，请重新登录");
        },
        onRenewed(result) {
          const parsed = Date.parse(result.expiresAt);
          expiresAtMs = Number.isFinite(parsed) ? parsed : null;
        },
      }).finally(() => {
        renewing = false;
      });
    };
    renewIfNeeded();
    const timer = window.setInterval(renewIfNeeded, 60_000);
    window.addEventListener("focus", renewIfNeeded);
    document.addEventListener("visibilitychange", renewIfNeeded);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", renewIfNeeded);
      document.removeEventListener("visibilitychange", renewIfNeeded);
    };
  }, []);

  const onSignOut = React.useCallback(async () => {
    disposeHistoryOutbox();
    useChatStore.getState().setHistoryPrincipal(null);
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/auth");
  }, [router]);

  const grouped = React.useMemo(
    () =>
      groupHistory(history, {
        pinned: t("historyPinned"),
        today: t("historyToday"),
        yesterday: t("historyYesterday"),
        week: t("historyWeek"),
        month: t("historyMonth"),
        older: t("historyOlder"),
      }),
    [history, t],
  );

  const sidebarToggleLabel = collapsed ? t("expandSidebar") : t("collapseSidebar");
  const languageLabel = locale === "zh" ? t("languageZh") : t("languageEn");

  return (
    <ChatLocaleProvider locale={locale === "en" ? "en" : "zh"}>
    <TooltipProvider delayDuration={200}>
      <main ref={workspaceRef} style={usableViewportStyle} data-compact={compactViewport ?? undefined} className="fixed box-border flex min-w-0 overflow-hidden bg-background pt-[env(safe-area-inset-top)] text-foreground">
        {/* 侧栏 */}
        <aside
          data-collapsed={collapsed ? "1" : undefined}
          data-mobile-open={mobileOpen ? "1" : undefined}
          className={[
            "group/sidebar inset-y-0 left-0 z-40 flex flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width,transform] duration-200",
            "w-[272px] data-[collapsed=1]:w-[72px]",
            compactViewport === null
              ? "absolute -translate-x-full data-[mobile-open=1]:translate-x-0 lg:relative lg:translate-x-0"
              : compactViewport
                ? "absolute -translate-x-full data-[mobile-open=1]:translate-x-0"
                : "relative translate-x-0",
          ].join(" ")}
        >
          {/* 顶部品牌 + 收起侧栏（与主区分界侧对齐，见设计稿图2；窄栏时纵向排布） */}
          <div
            className={[
              "flex shrink-0 border-b border-sidebar-border",
              collapsed
                ? "flex-col items-center gap-1.5 px-1 py-2.5"
                : "h-14 flex-row items-center gap-1 px-2 sm:px-3",
            ].join(" ")}
          >
            <div className={`flex min-w-0 items-center gap-2 ${collapsed ? "justify-center" : "flex-1"}`}>
              <span className="flex h-9 w-9 shrink-0 items-center justify-center">
                <MachiAvatar size={36} className="h-9 w-9" />
              </span>
              {!collapsed && (
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">AgenticX</div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {t("brandSubtitle")} · {getEnterpriseVersionLabel()}
                  </div>
                </div>
              )}
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="icon-sm"
                  onClick={() => setCollapsed((prev) => !prev)}
                  aria-label={sidebarToggleLabel}
                  className={[
                    "shrink-0 border-sidebar-border/80 bg-background/60 text-muted-foreground shadow-none hover:bg-muted/80 hover:text-foreground",
                    compactViewport === null ? "hidden lg:inline-flex" : compactViewport ? "hidden" : "inline-flex",
                    collapsed ? "h-7 w-7" : "h-8 w-8",
                  ].join(" ")}
                >
                  {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-[12rem]">
                {sidebarToggleLabel}
              </TooltipContent>
            </Tooltip>
          </div>

          {/* 主操作 */}
          <div className={["flex flex-col gap-1.5 p-3", collapsed ? "items-center" : ""].join(" ")}>
            <Button onClick={onNewChat} className={collapsed ? "" : "w-full justify-start"} size={collapsed ? "icon" : "default"}>
              <MessageSquarePlus />
              {!collapsed && t("newChat")}
            </Button>
            {deepResearchAvailable ? (
              <Button
                variant={deepResearchMode && activeSessionEmpty ? "default" : "outline"}
                onClick={onDeepResearchNav}
                className={collapsed ? "" : "w-full justify-start"}
                size={collapsed ? "icon" : "default"}
                aria-label={t("deepResearch")}
              >
                <Microscope />
                {!collapsed && t("deepResearch")}
              </Button>
            ) : null}
            <Button
              variant="outline"
              onClick={() => router.push("/rooms")}
              className={collapsed ? "" : "w-full justify-start"}
              size={collapsed ? "icon" : "default"}
              aria-label={t("collabRoom")}
            >
              <Users />
              {!collapsed && t("collabRoom")}
            </Button>
            <Button
              variant="outline"
              onClick={() => router.push("/projects")}
              className={collapsed ? "" : "w-full justify-start"}
              size={collapsed ? "icon" : "default"}
              aria-label={t("myProjects")}
            >
              <Waypoints />
              {!collapsed && t("myProjects")}
            </Button>
          </div>

          <QuotaCard collapsed={collapsed} />

          <Separator className="bg-sidebar-border" />

          {/* 历史分组 */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 py-2">
            {!collapsed ? (
              <>
                <div className="mb-1 flex items-center gap-1 px-1">
                  <button
                    type="button"
                    onClick={() => setHistorySectionCollapsed((v) => !v)}
                    className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-2 py-1.5 text-sm font-medium text-foreground/90 transition-colors hover:bg-muted"
                    aria-expanded={!historySectionCollapsed}
                  >
                    <span className="truncate">{t("historySection")}</span>
                    <ChevronDown
                      className={[
                        "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                        historySectionCollapsed ? "-rotate-90" : "",
                      ].join(" ")}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistoryPanelOpen(true)}
                    className="shrink-0 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {t("viewAllHistory")}
                  </button>
                </div>
                {historySectionCollapsed ? null : (
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    {historyLoading ? (
                      <div className="px-3 py-4 text-xs text-muted-foreground">{t("loadingHistory")}</div>
                    ) : grouped.length === 0 ? (
                      <div className="flex flex-col items-center justify-center gap-2 px-3 py-10 text-center text-xs text-muted-foreground">
                        <MessageSquare className="h-5 w-5" />
                        <span>{t("noHistory")}</span>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {grouped.map((group) => (
                          <div key={group.key}>
                            <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">
                              {group.label}
                            </div>
                            <div className="space-y-0.5">
                              {group.items.map((item) => (
                                <SessionItem
                                  key={item.id}
                                  session={item}
                                  active={activeSessionId === item.id}
                                  isGenerating={Boolean(streamStateBySessionId[item.id])}
                                  onSelect={() => onSelectSession(item.id)}
                                  onRename={() => onRenameSession(item.id)}
                                  onPin={() => onPinSession(item.id, !Boolean(item.pinnedAt))}
                                  onDelete={() => onDeleteSession(item.id)}
                                />
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {
                  <div className="mt-3">
                    <div className="flex items-center justify-between px-2 pb-1">
                      <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">
                        托管任务
                      </div>
                      <button
                        type="button"
                        aria-label="refreshMaSessions"
                        onClick={() => void loadMaSessions()}
                        className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        刷新
                      </button>
                    </div>
                    {maListState === "error" && maSessions.length === 0 ? (
                      <div className="flex items-center justify-between px-2 py-1.5">
                        <span className="text-xs text-muted-foreground">加载失败</span>
                        <button
                          type="button"
                          aria-label="retryMaSessions"
                          onClick={() => void loadMaSessions()}
                          className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          重试
                        </button>
                      </div>
                    ) : maListState === "loading" && maSessions.length === 0 ? (
                      <div className="px-2 py-1.5 text-xs text-muted-foreground">加载中…</div>
                    ) : maSessions.length === 0 ? (
                      <div className="px-2 py-1.5 text-xs text-muted-foreground">暂无托管任务</div>
                    ) : (
                      <>
                    <div className="space-y-0.5">
                      {maSessions.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setMaPeekSessionId(item.id);
                            setPanelMode("chat");
                            setMobileOpen(false);
                          }}
                          className={[
                            "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted",
                            maPeekSessionId === item.id
                              ? "bg-muted text-foreground"
                              : "text-foreground/90",
                          ].join(" ")}
                        >
                          <span className="truncate">{item.title || item.id}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {maStatusLabel(item.status)}
                          </span>
                        </button>
                      ))}
                    </div>
                    {maNextBeforeId ? (
                      <button
                        type="button"
                        onClick={() => void loadMaSessions(maNextBeforeId)}
                        className="mt-1 w-full rounded-md px-2 py-1.5 text-center text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        加载更多
                      </button>
                    ) : null}
                      </>
                    )}
                  </div>
                }
              </>
            ) : (
              <div className="flex flex-col items-center gap-2 py-2">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => setHistoryPanelOpen(true)}
                      aria-label={t("viewAllHistory")}
                    >
                      <MessageSquare className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="right">{t("viewAllHistory")}</TooltipContent>
                </Tooltip>
                {history.slice(0, 8).map((item) => (
                  <Tooltip key={item.id}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => onSelectSession(item.id)}
                        className={[
                          "flex h-8 w-8 items-center justify-center rounded-md transition-colors",
                          activeSessionId === item.id
                            ? "bg-sidebar-accent text-sidebar-accent-foreground"
                            : "text-muted-foreground hover:bg-muted hover:text-foreground",
                        ].join(" ")}
                        aria-label={
                          streamStateBySessionId[item.id] ? `${item.title} · ${t("sessionGenerating")}` : item.title
                        }
                      >
                        {streamStateBySessionId[item.id] ? (
                          <SessionGeneratingDots className="text-foreground/75" />
                        ) : item.pinnedAt ? (
                          <Pin className="h-4 w-4" />
                        ) : (
                          <MessageSquare className="h-4 w-4" />
                        )}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="right">
                      {streamStateBySessionId[item.id] ? `${item.title} · ${t("sessionGenerating")}` : item.title}
                    </TooltipContent>
                  </Tooltip>
                ))}
              </div>
            )}
          </div>

          <Separator className="bg-sidebar-border" />

          {/* 用户卡片 */}
          <div className="p-3">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className={[
                    "flex w-full items-center gap-2.5 rounded-md py-2 transition-colors hover:bg-muted",
                    collapsed ? "justify-center px-0" : "px-2 text-left",
                  ].join(" ")}
                >
                  <div className="relative shrink-0">
                    <MachiAvatar size={32} className="h-8 w-8" />
                    <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <Crown className="h-2 w-2" />
                    </span>
                  </div>
                  {!collapsed && (
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{userEmail}</p>
                      <div className="flex items-center gap-1.5">
                        <Badge variant="soft" className="h-4 text-[10px]">
                          {t("enterpriseBadge")}
                        </Badge>
                      </div>
                    </div>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top" className="w-60">
                <DropdownMenuLabel>
                  <div className="text-sm font-medium">{userEmail}</div>
                  <div className="text-xs font-normal text-muted-foreground">{t("enterpriseRole")}</div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setPanelMode("settings")}>
                  <Settings className="mr-2 h-4 w-4" />
                  {t("settings")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={toggleTheme}>
                  {resolvedTheme === "dark" ? <Sun className="mr-2 h-4 w-4" /> : <Moon className="mr-2 h-4 w-4" />}
                  {resolvedTheme === "dark" ? t("switchToLight") : t("switchToDark")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTheme("system")}>
                  <Monitor className="mr-2 h-4 w-4" />
                  {t("followSystem")}
                  {theme === "system" ? <span className="ml-auto text-xs text-primary">✓</span> : null}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setLocale(locale === "zh" ? "en" : "zh")}>
                  <Languages className="mr-2 h-4 w-4" />
                  {t("languageMenu", { language: languageLabel })}
                </DropdownMenuItem>
                {showAdminEntry ? (
                  <DropdownMenuItem
                    onClick={() =>
                      window.open(
                        resolveAdminConsoleUrl(),
                        "_blank",
                        "noopener,noreferrer",
                      )
                    }
                  >
                    <LayoutDashboard className="mr-2 h-4 w-4" />
                    {t("adminConsole")}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={onSignOut}>
                  <LogOut className="mr-2 h-4 w-4" />
                  {t("signOut")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </aside>

        {mobileOpen && (
          <div
            className={["absolute inset-0 z-30 bg-black/40 backdrop-blur-sm", compactViewport === null ? "lg:hidden" : compactViewport ? "" : "hidden"].join(" ")}
            onClick={() => setMobileOpen(false)}
            aria-hidden
          />
        )}

        {/* 主区 */}
        <section className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
          <div className={["absolute left-4 top-4 z-30", compactViewport === null ? "lg:hidden" : compactViewport ? "" : "hidden"].join(" ")}>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setMobileOpen((prev) => !prev)}
              aria-label={t("openMenu")}
            >
              <Menu />
            </Button>
          </div>
          {panelMode === "settings" && (
            <div className="absolute right-4 top-4 z-30">
              <Button variant="outline" size="sm" onClick={() => setPanelMode("chat")}>
                {t("backToChat")}
              </Button>
            </div>
          )}

          <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden">
            {panelMode === "chat" ? (
              maPeekSessionId ? (
                <MaSessionPeek
                  key={maPeekSessionId}
                  sessionId={maPeekSessionId}
                  onClose={() => setMaPeekSessionId(null)}
                />
              ) : (
                <MachiChatView
                  client={client}
                  deepResearchMode={deepResearchMode}
                  onDeepResearchModeChange={setDeepResearchMode}
                />
              )
            ) : (
              <div className="h-full w-full overflow-auto">
                <SettingsPanel />
              </div>
            )}
          </div>
        </section>

        <HistorySessionsPanel
          open={historyPanelOpen}
          onOpenChange={setHistoryPanelOpen}
          sessions={history}
          activeSessionId={activeSessionId}
          onSelect={onSelectSession}
          onRename={onRenameSession}
          onPin={onPinSession}
          onDelete={(id) => {
            void deleteSessionInStore(id);
          }}
          onDeleteMany={onDeleteManySessions}
        />

        <Toaster />
      </main>
    </TooltipProvider>
    </ChatLocaleProvider>
  );
}

function SessionItem({
  session,
  active,
  isGenerating,
  onSelect,
  onRename,
  onPin,
  onDelete,
}: {
  session: HistorySession;
  active: boolean;
  isGenerating: boolean;
  onSelect: () => void;
  onRename: () => void;
  onPin: () => void;
  onDelete: () => void;
}) {
  const t = useTranslations("workspace");
  const pinned = Boolean(session.pinnedAt && session.pinnedAt > 0);

  return (
    <div
      className={[
        "group/session flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
        active ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-foreground/85 hover:bg-muted",
      ].join(" ")}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        aria-label={isGenerating ? `${session.title} · ${t("sessionGenerating")}` : session.title}
      >
        {isGenerating ? (
          <span
            className="flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground"
            title={t("sessionGenerating")}
            aria-label={t("sessionGenerating")}
          >
            <SessionGeneratingDots />
          </span>
        ) : pinned ? (
          <Pin className="h-3.5 w-3.5 shrink-0 text-primary" />
        ) : null}
        <span className="min-w-0 flex-1 truncate">{session.title}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity hover:bg-background/50 hover:text-foreground group-hover/session:opacity-100 data-[state=open]:opacity-100"
            aria-label={t("sessionActions")}
            onClick={(event) => event.stopPropagation()}
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-36">
          <DropdownMenuItem onClick={onRename}>
            <Pencil className="mr-2 h-3.5 w-3.5" />
            {t("rename")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onPin}>
            {pinned ? (
              <PinOff className="mr-2 h-3.5 w-3.5" />
            ) : (
              <Pin className="mr-2 h-3.5 w-3.5" />
            )}
            {pinned ? t("unpin") : t("pin")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onDelete} className="text-danger focus:text-danger">
            <Trash2 className="mr-2 h-3.5 w-3.5" />
            {t("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
