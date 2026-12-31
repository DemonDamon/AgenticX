"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  DeepResearchFilesPanel,
  type DeepResearchPanelLane,
  DeepResearchRecoverBanner,
  AttachmentContentPanel,
  EmptyChatPane,
  intersectViewportRects,
  placeMenuAboveTrigger,
  resolveUsableViewport,
  DOCUMENT_ACCEPT,
  InputArea,
  MessageList,
  MessageQueuePanel,
  classifyAttachment,
  STREAM_UPDATE_DEPTH_ERROR,
  probeNote,
  useChatStore,
  useComposerAttachments,
  extractClipboardImageFiles,
  withClipboardImageNames,
  modelSupportsVision,
  consumeDeepResearchReconnectStream,
  startDeepResearchReconnect,
  abortAllDeepResearchReconnects,
  isSessionStreaming,
  getDeepResearchInteractionPref,
  setDeepResearchInteractionPref,
  DEEP_RESEARCH_INTERACTION_OPTION_IDS,
  findActivePlanChatGate,
  findContinuableResponse,
  createPortalChatFeedbackClient,
  type DeepResearchInteractionPref,
  type ActiveDeepResearchRun,
} from "@agenticx/feature-chat";
import { type ChatClient } from "@agenticx/sdk-ts";
import { localizeChatErrorMessage, localizeChatMessageError } from "../lib/chat-error-i18n";
import { findPortalReportContinuation } from "../lib/portal-continuation";
import { useFeatureUsage } from "../lib/use-feature-usage";
import { takeDeepResearchRunsToRecover } from "../lib/deep-research/auto-recover";
import { DeepResearchRemainingBadge, SearchQuotaExhaustedNotice } from "./FeatureUsageNotice";
import type { ChatMessageAttachment } from "@agenticx/core-api";
import {
  Activity,
  Check,
  ChevronDown,
  Cpu,
  Hash,
  Microscope,
  Pencil,
  Share,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  cn,
  toast,
} from "@agenticx/ui";
import { NearEmptyWordmark } from "./NearEmptyWordmark";
import { ComposerPlusMenu, type WebSearchMode } from "./ComposerPlusMenu";

// 模型清单从 /api/me/models 动态获取（admin 配置 + 用户可见性）。
// 没有任何分配时为空，UI 会提示「请联系管理员分配模型」。
type PortalModelOption = {
  id: string;
  provider: string;
  providerLabel: string;
  model: string;
  label: string;
  route: "local" | "private-cloud" | "third-party";
  isDefault: boolean;
  capabilities?: string[];
};

/** ED-021 受授人只读视图（GET /api/chat/shares/[shareId] 冻结分享）。 */
type SharedFrozenRow =
  | { kind: "user" | "assistant"; refId: string; text: string; createdAt?: string }
  | { kind: "tool"; seq?: number; toolUseId: string; toolName: string; status: string; resultSummary?: string }
  | { kind: "status"; seq: number; text: string };

type SharedShareView = {
  id: string;
  createdAt: string;
  expiresAt: string;
  allowDownload: boolean;
  containsArtifacts: boolean;
  artifactCount: number;
  toolSummarySource: "present" | "missing";
  frozenRows: SharedFrozenRow[];
  artifactPins: Array<{ artifactId: string; version: number; sha256: string }>;
};

type SharedViewState =
  | { status: "loading" }
  | { status: "ready"; share: SharedShareView }
  | { status: "error"; message: string };

/** 会话 active_model（provider/model）在可见列表为空时的展示兜底。 */
function formatActiveModelFallback(modelId: string): string {
  const slash = modelId.indexOf("/");
  if (slash <= 0) return modelId;
  const provider = modelId.slice(0, slash);
  const model = modelId.slice(slash + 1);
  if (!model) return modelId;
  return `${model} · ${provider}`;
}

type MachiChatViewProps = {
  client: ChatClient;
  deepResearchMode?: boolean;
  onDeepResearchModeChange?: (next: boolean) => void;
};

export function shouldIgnoreComposerSubmission(
  revision: number,
  sendingRevision: number | null,
  acceptedRevision: number | null,
): boolean {
  return revision === sendingRevision || revision === acceptedRevision;
}

function isComplianceError(message: string): boolean {
  return (/合规|策略|compliance|policy/i.test(message) && !/Gateway/i.test(message));
}

function isApprovalWait(message: string): boolean {
  return /approval_required|等待批准|idempotency_key_required/i.test(message);
}

export function MachiChatView({
  client,
  deepResearchMode = false,
  onDeepResearchModeChange,
}: MachiChatViewProps) {
  const t = useTranslations("chat");
  const tw = useTranslations("workspace");
  // Selector split: avoid bare useChatStore() so stream message/token ticks do not
  // re-run model-menu / switchModel fallback logic on every delta.
  const sessions = useChatStore((s) => s.sessions);
  const activeSessionId = useChatStore((s) => s.activeSessionId);
  const draftSessionId = useChatStore((s) => s.draftSessionId);
  const messages = useChatStore((s) => s.messages);
  const status = useChatStore((s) => s.status);
  const { states: featureUsage, refresh: refreshFeatureUsage } = useFeatureUsage();
  const previousStatusRef = React.useRef(status);
  React.useEffect(() => {
    const wasBusy = previousStatusRef.current === "sending" || previousStatusRef.current === "streaming";
    previousStatusRef.current = status;
    if (wasBusy && status !== "sending" && status !== "streaming") refreshFeatureUsage();
  }, [status, refreshFeatureUsage]);
  const planChatRevising = useChatStore((s) => s.planChatRevising);
  const activeModel = useChatStore((s) => s.activeModel);
  const errorMessage = useChatStore((s) => s.errorMessage);
  const sessionTokens = useChatStore((s) => s.sessionTokens);
  const responseVersionsByUserMessageId = useChatStore((s) => s.responseVersionsByUserMessageId);
  const hydrateSessions = useChatStore((s) => s.hydrateSessions);
  const historyError = useChatStore((s) => s.historyError);
  const historySyncBySessionId = useChatStore((s) => s.historySyncBySessionId);
  const retryHistorySync = useChatStore((s) => s.retryHistorySync);
  const sessionMessagesLoading = useChatStore((s) => s.sessionMessagesLoading);
  const renameSession = useChatStore((s) => s.renameSession);
  const switchModel = useChatStore((s) => s.switchModel);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const resumePlanChatFromComposer = useChatStore((s) => s.resumePlanChatFromComposer);
  const sendQueuedMessageNow = useChatStore((s) => s.sendQueuedMessageNow);
  const removePendingMessage = useChatStore((s) => s.removePendingMessage);
  const editPendingMessage = useChatStore((s) => s.editPendingMessage);
  const pendingMessages = useChatStore((s) => s.pendingMessages);
  const editUserMessageAndResend = useChatStore((s) => s.editUserMessageAndResend);
  const regenerateAssistantResponse = useChatStore((s) => s.regenerateAssistantResponse);
  const showPreviousResponseVersion = useChatStore((s) => s.showPreviousResponseVersion);
  const showNextResponseVersion = useChatStore((s) => s.showNextResponseVersion);
  const showPreviousRetryVersion = useChatStore((s) => s.showPreviousRetryVersion);
  const showNextRetryVersion = useChatStore((s) => s.showNextRetryVersion);
  const cancel = useChatStore((s) => s.cancel);
  const continueResponse = useChatStore((s) => s.continueResponse);
  const continuableResponse = findContinuableResponse(messages, activeSessionId);
  const displayErrorMessage = errorMessage ? localizeChatErrorMessage(errorMessage, t) : errorMessage;
  const [draft, setDraft] = React.useState("");
  const composerDraftRef = React.useRef(draft);
  const composerRevisionRef = React.useRef(0);
  const sendingComposerRevisionRef = React.useRef<number | null>(null);
  const acceptedComposerRevisionRef = React.useRef<number | null>(null);
  const markComposerChanged = React.useCallback(() => {
    composerRevisionRef.current += 1;
    sendingComposerRevisionRef.current = null;
    acceptedComposerRevisionRef.current = null;
  }, []);
  const updateComposerDraft = React.useCallback((value: string) => {
    if (composerDraftRef.current !== value) markComposerChanged();
    composerDraftRef.current = value;
    setDraft(value);
  }, [markComposerChanged]);
  const clearComposerDraft = React.useCallback(() => {
    composerDraftRef.current = "";
    setDraft("");
  }, []);
  const [feedbackByMessageId, setFeedbackByMessageId] = React.useState<
    Record<string, "like" | "dislike">
  >({});
  const feedbackClient = React.useMemo(() => createPortalChatFeedbackClient(), []);
  const feedbackWriteGen = React.useRef(0);
  React.useEffect(() => {
    const sessionId =
      activeSessionId && activeSessionId !== draftSessionId ? activeSessionId : "";
    const genAtStart = feedbackWriteGen.current;
    let cancelled = false;
    setFeedbackByMessageId({});
    if (!sessionId) return;
    void feedbackClient
      .list(sessionId)
      .then((next) => {
        if (cancelled || feedbackWriteGen.current !== genAtStart) return;
        if (useChatStore.getState().activeSessionId !== sessionId) return;
        setFeedbackByMessageId(next);
      })
      .catch(() => {
        // 回显失败不影响当前对话。
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, draftSessionId, feedbackClient]);
  const handleFeedback = React.useCallback(
    async (messageId: string, type: "like" | "dislike") => {
      const sessionId =
        activeSessionId && activeSessionId !== draftSessionId ? activeSessionId : "";
      if (!sessionId || !messageId) return;
      const clearing = feedbackByMessageId[messageId] === type;
      feedbackWriteGen.current += 1;
      try {
        if (clearing) {
          await feedbackClient.clear({ sessionId, messageId });
        } else {
          await feedbackClient.set({ sessionId, messageId, value: type });
        }
        if (useChatStore.getState().activeSessionId !== sessionId) return;
        setFeedbackByMessageId((prev) => {
          if (clearing) {
            if (!Object.prototype.hasOwnProperty.call(prev, messageId)) return prev;
            const next = { ...prev };
            delete next[messageId];
            return next;
          }
          return { ...prev, [messageId]: type };
        });
      } catch {
        toast.error(t("feedbackSaveFailed"));
      }
    },
    [activeSessionId, draftSessionId, feedbackByMessageId, feedbackClient, t],
  );
  const [orgSkills, setOrgSkills] = React.useState<
    Array<{ id: string; displayName: string; selectable: boolean; reason?: string }>
  >([]);
  const [focusedSkillBySession, setFocusedSkillBySession] = React.useState<Record<string, string>>({});
  React.useEffect(() => {
    let cancelled = false;
    void fetch("/api/me/skills", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { data?: { skills?: typeof orgSkills } } | null) => {
        if (!cancelled) setOrgSkills(json?.data?.skills ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const focusedSkillId = activeSessionId ? focusedSkillBySession[activeSessionId] ?? "" : "";
  /** Default auto (on) — aligned with product expectation for portal chat. */
  const [webSearchMode, setWebSearchMode] = React.useState<WebSearchMode>("auto");
  /** 深度研究确认方式偏好（localStorage 持久化；auto = 交给服务端 policy）。 */
  const [interactionPref, setInteractionPref] =
    React.useState<DeepResearchInteractionPref>(() => getDeepResearchInteractionPref());
  const interactionLabel = React.useMemo(() => {
    switch (interactionPref) {
      case "direct":
        return tw("deepResearchInteractionDirect");
      case "card_first":
        return tw("deepResearchInteractionCard");
      case "plan_chat":
        return tw("deepResearchInteractionPlan");
      default:
        return tw("deepResearchInteractionAuto");
    }
  }, [interactionPref, tw]);
  const interactionOptions = React.useMemo(
    () =>
      DEEP_RESEARCH_INTERACTION_OPTION_IDS.map((id) => {
        switch (id) {
          case "direct":
            return {
              id,
              label: tw("deepResearchInteractionDirect"),
              hint: tw("deepResearchInteractionDirectHint"),
            };
          case "card_first":
            return {
              id,
              label: tw("deepResearchInteractionCard"),
              hint: tw("deepResearchInteractionCardHint"),
            };
          case "plan_chat":
            return {
              id,
              label: tw("deepResearchInteractionPlan"),
              hint: tw("deepResearchInteractionPlanHint"),
            };
          default:
            return {
              id,
              label: tw("deepResearchInteractionAuto"),
              hint: tw("deepResearchInteractionAutoHint"),
            };
        }
      }),
    [tw],
  );
  const [prefMenuOpen, setPrefMenuOpen] = React.useState(false);
  const prefMenuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!prefMenuOpen) return;
    const onDocMouseDown = (event: MouseEvent) => {
      if (prefMenuRef.current && !prefMenuRef.current.contains(event.target as Node)) {
        setPrefMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [prefMenuOpen]);
  const [filesPanelSessionId, setFilesPanelSessionId] = React.useState<string | null>(null);
  const [filesPanelFocusId, setFilesPanelFocusId] = React.useState<string | null>(null);
  const [filesPanelLane, setFilesPanelLane] = React.useState<DeepResearchPanelLane | null>(
    null,
  );
  const [attachmentPreview, setAttachmentPreview] = React.useState<ChatMessageAttachment | null>(null);
  // ED-021 分享：所有者授权弹层状态 + 受授人只读视图状态（无任何写回调）
  const [shareDialogOpen, setShareDialogOpen] = React.useState(false);
  const [shareGranteeId, setShareGranteeId] = React.useState("");
  const [shareAllowDownload, setShareAllowDownload] = React.useState(false);
  const [shareSubmitting, setShareSubmitting] = React.useState(false);
  const [sharedView, setSharedView] = React.useState<SharedViewState | null>(null);
  const [previewByArtifact, setPreviewByArtifact] = React.useState<Record<string, string>>({});

  React.useEffect(() => {
    const shareId = new URLSearchParams(window.location.search).get("shareId")?.trim();
    if (!shareId) return;
    let cancelled = false;
    setSharedView({ status: "loading" });
    void (async () => {
      try {
        const res = await fetch(`/api/chat/shares/${encodeURIComponent(shareId)}`);
        const json = (await res.json().catch(() => null)) as {
          data?: { share?: SharedShareView };
          error?: { message?: string };
        } | null;
        if (!res.ok || !json?.data?.share) {
          throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
        }
        if (!cancelled) setSharedView({ status: "ready", share: json.data.share });
      } catch (error) {
        if (!cancelled) {
          setSharedView({
            status: "error",
            message: error instanceof Error ? error.message : "分享加载失败",
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function submitShareGrant() {
    const granteeId = shareGranteeId.trim();
    if (!granteeId || !activeSessionId || shareSubmitting) return;
    setShareSubmitting(true);
    try {
      const res = await fetch(`/api/chat/sessions/${encodeURIComponent(activeSessionId)}/shares`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ granteeId, allowDownload: shareAllowDownload }),
      });
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
      toast.success("已分享，受授人只读查看");
      setShareDialogOpen(false);
      setShareGranteeId("");
      setShareAllowDownload(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "分享失败");
    } finally {
      setShareSubmitting(false);
    }
  }

  async function loadSharePreview(shareId: string, artifactId: string) {
    try {
      const res = await fetch(
        `/api/chat/shares/${encodeURIComponent(shareId)}/artifacts/${encodeURIComponent(artifactId)}?mode=preview`,
      );
      const json = (await res.json().catch(() => null)) as {
        data?: { preview?: { content?: string } };
        error?: { message?: string };
      } | null;
      const content = json?.data?.preview?.content;
      if (!res.ok || content == null) {
        throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
      }
      setPreviewByArtifact((prev) => ({ ...prev, [artifactId]: content }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "预览不可用");
    }
  }

  async function downloadShareArtifact(shareId: string, artifactId: string) {
    try {
      const res = await fetch(
        `/api/chat/shares/${encodeURIComponent(shareId)}/artifacts/${encodeURIComponent(artifactId)}?mode=download`,
      );
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${artifactId}.bin`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "下载失败");
    }
  }

  // Stable identities: MessageList folds these into memo dependencies that decide whether
  // the assistant markdown component map is rebuilt, so inline arrows here would rebuild
  // (and visibly re-mount) every rendered citation chip on each composer keystroke.
  const requestDeepResearchFiles = React.useCallback(
    (sessionId: string, focusArtifactId?: string | null) => {
      setAttachmentPreview(null);
      setFilesPanelSessionId(sessionId);
      setFilesPanelLane(null);
      setFilesPanelFocusId(focusArtifactId ?? null);
    },
    [],
  );
  const requestDeepResearchLaneSources = React.useCallback(
    (sessionId: string, lane: DeepResearchPanelLane) => {
      setAttachmentPreview(null);
      setFilesPanelSessionId(sessionId);
      setFilesPanelFocusId(null);
      setFilesPanelLane(lane);
    },
    [],
  );
  const requestAttachmentPreview = React.useCallback((attachment: ChatMessageAttachment) => {
    setFilesPanelSessionId(null);
    setFilesPanelFocusId(null);
    setFilesPanelLane(null);
    setAttachmentPreview(attachment);
  }, []);

  React.useEffect(() => {
    setFilesPanelSessionId(null);
    setFilesPanelFocusId(null);
  }, [activeSessionId]);

  // 切换会话时必须停掉所有重连流：否则旧流继续轮询并把事件追加到别条消息上。
  React.useEffect(() => {
    return () => {
      abortAllDeepResearchReconnects();
    };
  }, [activeSessionId]);

  const handleDeepResearchRecover = React.useCallback((run: ActiveDeepResearchRun) => {
    const sessionId = run.sessionId;
    const state = useChatStore.getState();
    // 原始聊天流仍活着时，它就是事件的唯一来源；此时再走重连回放会把同一批
    // live 事件追加两遍（撰写报告卡片翻倍的根因之一）。只把视图带回去即可。
    if (isSessionStreaming(state, sessionId)) {
      console.info("[deep-research] recover skipped: original stream still live for", run.runId);
      return;
    }
    const existing = [...state.messages]
      .reverse()
      .find(
        (m) =>
          m.session_id === sessionId &&
          m.role === "assistant" &&
          m.deep_research?.runId === run.runId,
      );
    const targetId = existing?.id;
    const savedEvents = existing?.deep_research?.events ?? [];
    const skipReplayDelta = Boolean(existing?.content?.trim());
    if (!targetId) {
      // No matching bubble yet — stream still reconnects into a local placeholder via content only.
      console.info("[deep-research] reconnect: no assistant bubble for", run.runId);
    }

    let skippedReplayDelta = false;
    void startDeepResearchReconnect(run.runId, {
      savedEvents,
      onEvent: (event) => {
        if (!targetId) return;
        useChatStore.setState((prev) => ({
          messages: prev.messages.map((m) => {
            if (m.id !== targetId) return m;
            const prevDr = m.deep_research;
            let status: NonNullable<typeof prevDr>["status"] = prevDr?.status ?? "running";
            if (event.type === "clarify" || event.type === "clarify_chat") status = "awaiting_clarify";
            else if (event.type === "research_plan" && event.action === "proposed") {
              status = "awaiting_clarify";
            } else if (
              event.type === "research_plan" &&
              (event.action === "approved" || event.action === "updated")
            ) {
              status = "running";
            } else if (event.type === "phase" && event.phase === "done") {
              const eventsSoFar = [...(prevDr?.events ?? []), event];
              status = eventsSoFar.some((item) => item.type === "report_resume_available")
                ? "failed"
                : "completed";
            }
            else if (status === "awaiting_clarify") {
              // 与 store.applyDeepResearchEvent 对齐：plan proposed 期间 narrative 不解除 awaiting。
              const eventsSoFar = [...(prevDr?.events ?? []), event];
              const latestPlan = [...eventsSoFar]
                .reverse()
                .find((e) => e.type === "research_plan");
              const planGateOpen =
                latestPlan?.type === "research_plan" && latestPlan.action === "proposed";
              if (!(event.type === "narrative" && planGateOpen)) {
                status = "running";
              }
            }
            const events = [...(prevDr?.events ?? []), event].slice(-400);
            const artifactIds = [...(prevDr?.artifactIds ?? [])];
            if (event.type === "artifact" && !artifactIds.includes(event.id)) {
              artifactIds.push(event.id);
            }
            const nextProfile =
              event.type === "research_profile"
                ? {
                    researchDepth: event.researchDepth,
                    clarifyMode: event.clarifyMode,
                    clarifyBudget: event.clarifyBudget,
                    planVisibility: event.planVisibility,
                    assumptions: event.assumptions,
                  }
                : prevDr?.profile;
            const nextPlan = event.type === "research_plan" ? event.plan : prevDr?.plan;
            const nextPlanVersion =
              event.type === "research_plan" ? event.version : prevDr?.planVersion;
            return {
              ...m,
              deep_research: {
                runId: run.runId,
                status,
                events,
                artifactIds,
                clarifyAnswers: prevDr?.clarifyAnswers,
                ...(nextProfile ? { profile: nextProfile } : {}),
                ...(nextPlan ? { plan: nextPlan } : {}),
                ...(nextPlanVersion ? { planVersion: nextPlanVersion } : {}),
                ...(nextProfile?.assumptions?.length
                  ? { assumptions: nextProfile.assumptions }
                  : {}),
              },
            };
          }),
        }));
      },
      onDelta: (text) => {
        if (!targetId) return;
        if (skipReplayDelta && !skippedReplayDelta) {
          skippedReplayDelta = true;
          return;
        }
        useChatStore.setState((prev) => ({
          messages: prev.messages.map((m) =>
            m.id === targetId ? { ...m, content: `${m.content ?? ""}${text}` } : m,
          ),
        }));
      },
      onDone: () => {
        if (!targetId) return;
        useChatStore.setState((prev) => ({
          messages: prev.messages.map((m) =>
            m.id === targetId && m.deep_research
              ? {
                  ...m,
                  deep_research: {
                    ...m.deep_research,
                    status:
                      m.deep_research.status === "awaiting_clarify"
                        ? "awaiting_clarify"
                        : "completed",
                  },
                }
              : m,
          ),
        }));
      },
    }).catch((error) => {
      console.warn("[deep-research] reconnect failed:", error);
    });
  }, []);

  // 计划确认提交后（含进程重启后的孤儿续跑）：若原 SSE 已死，拉起 reconnect 吃 run-store 事件。
  React.useEffect(() => {
    const onPlanResumed = (event: Event) => {
      const runId = (event as CustomEvent<{ runId?: string }>).detail?.runId?.trim();
      const sessionId = useChatStore.getState().activeSessionId?.trim();
      if (!runId || !sessionId) return;
      if (isSessionStreaming(useChatStore.getState(), sessionId)) return;
      handleDeepResearchRecover({
        runId,
        sessionId,
        status: "running",
        phase: "lanes",
        topic: "",
        updatedAt: new Date().toISOString(),
      });
    };
    window.addEventListener("agx-deep-research-plan-resumed", onPlanResumed);
    return () => {
      window.removeEventListener("agx-deep-research-plan-resumed", onPlanResumed);
    };
  }, [handleDeepResearchRecover]);

  const filesPanelSources = React.useMemo(() => {
    if (!filesPanelSessionId) return [];
    const sessionMsgs = messages.filter((m) => m.session_id === filesPanelSessionId);
    for (let i = sessionMsgs.length - 1; i >= 0; i -= 1) {
      const sources = sessionMsgs[i]?.web_search_sources;
      if (sources && sources.length > 0) return sources;
    }
    return [];
  }, [messages, filesPanelSessionId]);

  const setDeepResearchMode = React.useCallback(
    (next: boolean) => {
      onDeepResearchModeChange?.(next);
    },
    [onDeepResearchModeChange],
  );
  const [visionWarning, setVisionWarning] = React.useState<string | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const {
    attachments,
    attachmentError,
    addFiles,
    removeAttachment,
    clearAttachments,
    toMessageAttachments,
  } = useComposerAttachments();
  const [modelMenuOpen, setModelMenuOpen] = React.useState(false);
  const modelMenuRef = React.useRef<HTMLDivElement>(null);
  const modelTriggerRef = React.useRef<HTMLButtonElement>(null);
  const [modelMenuPosition, setModelMenuPosition] = React.useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({
    top: 0,
    left: 0,
    width: 320,
    maxHeight: 320,
  });

  // 动态拉取当前用户可见的模型清单。
  // 管理员随时可能改变部门/用户的可见模型分配，因此这里不能只在挂载时拉一次：
  // 定期轮询 + 页面重新可见/聚焦时立即刷新，让列表与实际权限自动保持同步，无需用户手动刷新整页。
  const [availableModels, setAvailableModels] = React.useState<PortalModelOption[]>([]);
  const [deptDefaultModelId, setDeptDefaultModelId] = React.useState<string | null>(null);
  const [modelsLoaded, setModelsLoaded] = React.useState(false);

  const refreshAvailableModels = React.useCallback(async () => {
    try {
      const res = await fetch("/api/me/models", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        data?: { models: PortalModelOption[]; deptDefaultModelId?: string | null };
      };
      setAvailableModels(json.data?.models ?? []);
      setDeptDefaultModelId(json.data?.deptDefaultModelId ?? null);
    } catch {
      // 开发服过载 / 本机代理劫持 localhost 时 fetch 会抛 TypeError: Failed to fetch。
      // 轮询失败不应打到 Next 运行时错误浮层；保留上一份 models，等下次轮询。
    } finally {
      setModelsLoaded(true);
    }
  }, []);

  React.useEffect(() => {
    void refreshAvailableModels();
    const intervalId = window.setInterval(() => void refreshAvailableModels(), 20_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshAvailableModels();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refreshAvailableModels]);

  // 收到模型列表后兜底选默认：优先 isDefault，否则首项。
  // 依赖模型 id 序列而非 availableModels 数组引用，避免轮询刷新单独触发无意义 switchModel。
  const availableModelIdsKey = availableModels.map((m) => m.id).join("|");
  React.useEffect(() => {
    if (!modelsLoaded) return;
    if (!availableModelIdsKey) return;
    const exists = availableModels.some((m) => m.id === activeModel);
    if (exists) return;
    const next =
      (deptDefaultModelId ? availableModels.find((m) => m.id === deptDefaultModelId) : undefined) ??
      availableModels.find((m) => m.isDefault) ??
      availableModels[0];
    if (!next) return;
    if (useChatStore.getState().activeModel === next.id) return;
    probeNote("MachiChatView.switchModelFallback", { from: activeModel, to: next.id });
    switchModel(next.id);
    // availableModels read from latest render when ids key / activeModel changes
    // eslint-disable-next-line react-hooks/exhaustive-deps -- availableModelIdsKey proxies list identity
  }, [modelsLoaded, availableModelIdsKey, activeModel, switchModel, deptDefaultModelId]);

  // 若发送因「模型已不在可见范围内」被服务端拒绝（管理员刚收窄了权限，轮询尚未来得及刷新），
  // 立即补拉一次最新列表，让下拉框与兜底选择马上纠正，不必等下一个轮询周期或用户手动刷新整页。
  React.useEffect(() => {
    if (errorMessage && errorMessage.includes("不在您的可见范围内")) {
      void refreshAvailableModels();
    }
  }, [errorMessage, refreshAvailableModels]);

  React.useEffect(() => {
    void hydrateSessions();
  }, [hydrateSessions]);

  React.useEffect(() => {
    if (!modelMenuOpen) return;
    let pendingFrame: number | null = null;
    const updatePosition = () => {
      pendingFrame = null;
      const trigger = modelTriggerRef.current;
      if (!trigger) return;
      const viewport = window.visualViewport;
      const visible = resolveUsableViewport({ width: window.innerWidth, height: window.innerHeight,
        visual: viewport ? { left: viewport.offsetLeft, top: viewport.offsetTop, width: viewport.width, height: viewport.height, scale: viewport.scale } : null,
      });
      if (!visible) return;
      const frame = trigger.closest("main")?.getBoundingClientRect();
      const bounds = frame ? intersectViewportRects(frame, visible) : visible;
      if (!bounds) return;
      const position = placeMenuAboveTrigger(trigger.getBoundingClientRect(), bounds);
      if (position) setModelMenuPosition(position);
    };
    const queuePosition = () => {
      if (pendingFrame === null) pendingFrame = window.requestAnimationFrame(updatePosition);
    };
    updatePosition();
    const frame = modelTriggerRef.current?.closest("main");
    const geometryObserver = new MutationObserver(queuePosition);
    if (frame) geometryObserver.observe(frame, { attributes: true, attributeFilter: ["style", "data-compact"] });
    const sizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(queuePosition);
    if (frame) sizeObserver?.observe(frame);
    if (modelTriggerRef.current) sizeObserver?.observe(modelTriggerRef.current);

    const onClickOutside = (event: MouseEvent) => {
      const el = modelMenuRef.current;
      if (!el) return;
      if (!el.contains(event.target as Node)) setModelMenuOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) setModelMenuOpen(false);
    };
    document.addEventListener("mousedown", onClickOutside);
    document.addEventListener("keydown", onEscape);
    window.addEventListener("resize", queuePosition);
    window.addEventListener("scroll", queuePosition, true);
    window.visualViewport?.addEventListener("resize", queuePosition);
    window.visualViewport?.addEventListener("scroll", queuePosition);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      document.removeEventListener("keydown", onEscape);
      window.removeEventListener("resize", queuePosition);
      window.removeEventListener("scroll", queuePosition, true);
      window.visualViewport?.removeEventListener("resize", queuePosition);
      window.visualViewport?.removeEventListener("scroll", queuePosition);
      geometryObserver.disconnect();
      sizeObserver?.disconnect();
      if (pendingFrame !== null) window.cancelAnimationFrame(pendingFrame);
    };
  }, [modelMenuOpen]);

  const activeOption = React.useMemo(
    () => availableModels.find((m) => m.id === activeModel) ?? null,
    [availableModels, activeModel],
  );

  const modelTriggerLabel = React.useMemo(() => {
    if (activeOption) return activeOption.label;
    if (!modelsLoaded) return t("loading");
    if (activeModel && activeModel !== "mock-model-v1") {
      return formatActiveModelFallback(activeModel);
    }
    return availableModels.length === 0 ? t("noAvailableModel") : t("selectModel");
  }, [activeOption, modelsLoaded, activeModel, availableModels.length, t]);

  const modelMenuEmptyHint = React.useMemo(() => {
    if (availableModels.length > 0) return null;
    if (activeModel && activeModel !== "mock-model-v1") {
      return t("modelNotAssignedHint", { model: formatActiveModelFallback(activeModel) });
    }
    return t("noModelsHint");
  }, [availableModels.length, activeModel, t]);

  const visibleMessages = React.useMemo(() => {
    if (!activeSessionId) return [];
    return messages.filter((message) => message.session_id === activeSessionId);
  }, [messages, activeSessionId]);
  const displayMessages = React.useMemo(
    () => visibleMessages.map((message) => localizeChatMessageError(message, t)),
    [visibleMessages, t],
  );

  /** 工作台已有事件的 run：用户正在看，不必再挂「继续查看」。空壳（刷新未回放）仍要露出横条。 */
  const visibleDeepResearchRunIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const message of visibleMessages) {
      if (message.role !== "assistant" || !message.deep_research?.runId) continue;
      const runId = message.deep_research.runId;
      if (runId === "pending") continue;
      if ((message.deep_research.events?.length ?? 0) > 0) ids.add(runId);
    }
    return ids;
  }, [visibleMessages]);

  const streamStateBySessionId = useChatStore((s) => s.streamStateBySessionId);
  const suppressRecoverWhileStreaming = isSessionStreaming(
    { streamStateBySessionId },
    activeSessionId,
  );

  // A restored workbench hides the recover banner, so reconnect it here; the
  // session-switch cleanup above aborts these streams, hence the per-session reset.
  const autoRecoverRef = React.useRef<{ sessionId: string | null; handled: Set<string> }>({
    sessionId: null,
    handled: new Set(),
  });
  React.useEffect(() => {
    if (!activeSessionId) return;
    if (autoRecoverRef.current.sessionId !== activeSessionId) {
      autoRecoverRef.current = { sessionId: activeSessionId, handled: new Set() };
    }
    const runIds = takeDeepResearchRunsToRecover({
      messages: visibleMessages,
      sessionId: activeSessionId,
      streaming: suppressRecoverWhileStreaming,
      handled: autoRecoverRef.current.handled,
    });
    for (const runId of runIds) {
      handleDeepResearchRecover({
        runId,
        sessionId: activeSessionId,
        status: "running",
        phase: "lanes",
        topic: "",
        updatedAt: new Date().toISOString(),
      });
    }
  }, [activeSessionId, visibleMessages, suppressRecoverWhileStreaming, handleDeepResearchRecover]);

  const userIdsInActiveSession = React.useMemo(() => {
    return new Set(visibleMessages.filter((message) => message.role === "user").map((message) => message.id));
  }, [visibleMessages]);

  const isEmpty = visibleMessages.length === 0;
  React.useEffect(() => {
    setModelMenuOpen(false);
  }, [isEmpty]);
  const { responseVersionMetaByUserMessageId, retryVersionMetaByUserMessageId } = React.useMemo(() => {
    const queryMeta: Record<string, { activeIndex: number; total: number }> = {};
    const retryMeta: Record<string, { activeIndex: number; total: number }> = {};

    Object.entries(responseVersionsByUserMessageId).forEach(([userMessageId, versionState]) => {
      if (!userIdsInActiveSession.has(userMessageId)) return;
      const versions = versionState.versions ?? [];
      if (versions.length === 0) {
        queryMeta[userMessageId] = { activeIndex: 0, total: 0 };
        retryMeta[userMessageId] = { activeIndex: 0, total: 0 };
        return;
      }

      const queryVersionIndices = Array.from(new Set(versions.map((version) => version.queryVersionIndex ?? 0))).sort((a, b) => a - b);
      const activeVersion = versions[versionState.activeIndex] ?? versions[versions.length - 1];
      const activeQueryVersionIndex = activeVersion?.queryVersionIndex ?? 0;
      const activeQueryPosition = Math.max(0, queryVersionIndices.indexOf(activeQueryVersionIndex));
      queryMeta[userMessageId] = {
        activeIndex: activeQueryPosition,
        total: queryVersionIndices.length,
      };

      const activeRetryVersions = versions
        .map((version, index) => ({ version, index }))
        .filter(({ version }) => (version.queryVersionIndex ?? 0) === activeQueryVersionIndex)
        .sort((a, b) => ((a.version.retryAttempt ?? 0) - (b.version.retryAttempt ?? 0)) || (a.index - b.index));
      const activeRetryIndices = activeRetryVersions.map(({ index }) => index);
      const activeRetryPosition = Math.max(0, activeRetryIndices.indexOf(versionState.activeIndex));
      retryMeta[userMessageId] = {
        activeIndex: activeRetryPosition,
        total: activeRetryIndices.length,
      };
    });

    return {
      responseVersionMetaByUserMessageId: queryMeta,
      retryVersionMetaByUserMessageId: retryMeta,
    };
  }, [responseVersionsByUserMessageId, userIdsInActiveSession]);
  const activeSession = React.useMemo(
    () => sessions.find((session) => session.id === activeSessionId),
    [sessions, activeSessionId],
  );
  const [sessionTitle, setSessionTitle] = React.useState(t("newConversation"));
  const [isEditingTitle, setIsEditingTitle] = React.useState(false);
  const [copiedSessionId, setCopiedSessionId] = React.useState(false);
  const titleInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    setIsEditingTitle(false);
    if (activeSession) {
      setSessionTitle(activeSession.title);
      return;
    }
    setSessionTitle(t("newConversation"));
  }, [activeSession?.id, activeSession?.title, activeSessionId, t]);

  const activeModelOption = React.useMemo(
    () => availableModels.find((item) => item.id === activeModel),
    [availableModels, activeModel],
  );

  const visionSupported = React.useMemo(
    () =>
      modelSupportsVision(
        activeModelOption?.provider ?? "",
        activeModelOption?.model ?? activeModel,
        activeModelOption?.capabilities,
      ),
    [activeModelOption, activeModel],
  );

  const warnIfNonVision = React.useCallback(() => {
    if (visionSupported) return false;
    setVisionWarning("模型不支持该文件类型");
    window.setTimeout(() => setVisionWarning(null), 3200);
    return true;
  }, [visionSupported]);

  const handleAddFiles = React.useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const hasImages = files.some((file) => classifyAttachment(file) === "image");
      if (hasImages && warnIfNonVision()) {
        const nonImages = files.filter((file) => classifyAttachment(file) !== "image");
        if (nonImages.length === 0) return;
        addFiles(nonImages);
        return;
      }
      addFiles(files);
    },
    [addFiles, warnIfNonVision],
  );

  const handlePaste = React.useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const raw = extractClipboardImageFiles(event.clipboardData);
      if (raw.length === 0) return;
      event.preventDefault();
      if (warnIfNonVision()) return;
      handleAddFiles(withClipboardImageNames(raw));
    },
    [handleAddFiles, warnIfNonVision],
  );

  const handleSend = React.useCallback(
    (opts?: { forceSend?: boolean }) => {
      const submissionRevision = composerRevisionRef.current;
      if (
        shouldIgnoreComposerSubmission(
          submissionRevision,
          sendingComposerRevisionRef.current,
          acceptedComposerRevisionRef.current,
        )
      ) {
        return;
      }
      const trimmed = composerDraftRef.current.trim();
      const messageAttachments = toMessageAttachments();
      if (!trimmed && messageAttachments.length === 0) return;
      const sendSessionId = String(useChatStore.getState().activeSessionId ?? "").trim();
      if (!sendSessionId) return;
      sendingComposerRevisionRef.current = submissionRevision;
      clearComposerDraft();
      clearAttachments();
      // 计划卡仍在时：主输入只改方案，绝不排队 / forceSend 开新对话。
      void (async () => {
        try {
          const store = useChatStore.getState();
          if (findActivePlanChatGate(store.messages, sendSessionId)) {
            const handled = await resumePlanChatFromComposer(trimmed);
            if (handled && composerRevisionRef.current === submissionRevision) {
              acceptedComposerRevisionRef.current = submissionRevision;
            }
            return;
          }
          // 计划对齐中禁止 forceSend：会 cancel 原 SSE，模型会「直接开写」而不是改计划卡。
          const gateStillOpen = Boolean(
            findActivePlanChatGate(useChatStore.getState().messages, sendSessionId),
          );
          await sendMessage(
            client,
            {
              content: trimmed,
              attachments: messageAttachments,
              webSearch: webSearchMode === "auto",
              deepResearch: deepResearchMode,
              skillId: focusedSkillId,
            },
            {
              targetSessionId: sendSessionId,
              ...(opts?.forceSend && !gateStillOpen ? { forceSend: true } : {}),
              onAccepted: (acceptedSessionId) => {
                const activeSessionId = useChatStore.getState().activeSessionId;
                if (activeSessionId !== acceptedSessionId && activeSessionId !== sendSessionId) return;
                if (composerRevisionRef.current === submissionRevision) {
                  acceptedComposerRevisionRef.current = submissionRevision;
                }
              },
            },
          );
        } finally {
          if (sendingComposerRevisionRef.current === submissionRevision) {
            sendingComposerRevisionRef.current = null;
          }
        }
      })();
    },
    [
      clearAttachments,
      clearComposerDraft,
      client,
      deepResearchMode,
      resumePlanChatFromComposer,
      sendMessage,
      toMessageAttachments,
      webSearchMode,
      focusedSkillId,
    ],
  );

  const queuedForSession = React.useMemo(() => {
    if (!activeSessionId) return [];
    return pendingMessages.filter((message) => message.sessionId === activeSessionId);
  }, [activeSessionId, pendingMessages]);

  const planChatGateActive = React.useMemo(() => {
    if (!activeSessionId) return false;
    return Boolean(findActivePlanChatGate(messages, activeSessionId));
  }, [activeSessionId, messages]);

  const activeHistorySync = activeSessionId
    ? historySyncBySessionId[activeSessionId]
    : undefined;
  const showSessionHistorySync =
    !!activeHistorySync &&
    activeHistorySync.state !== "idle" &&
    (activeHistorySync.pendingCount > 0 ||
      activeHistorySync.state === "dead_letter" ||
      activeHistorySync.state === "paused");

  const composer = (
    <div className={cn("mx-auto w-full space-y-3", isEmpty ? "max-w-[46rem]" : "max-w-4xl")}>
      {historyError && (
        <Alert variant="warning" className="border-warning/30 bg-warning-soft/80 shadow-sm">
          <ShieldAlert className="h-5 w-5" />
          <div>
            <AlertTitle>{t("historySyncTitle")}</AlertTitle>
            <AlertDescription>{historyError}</AlertDescription>
          </div>
        </Alert>
      )}
      {showSessionHistorySync && activeHistorySync && (
        <Alert
          variant="warning"
          className="border-warning/30 bg-warning-soft/80 shadow-sm"
          aria-live={
            activeHistorySync.state === "dead_letter" || activeHistorySync.state === "paused"
              ? "assertive"
              : "polite"
          }
        >
          <ShieldAlert className="h-5 w-5" />
          <div className="flex flex-1 items-start justify-between gap-3">
            <div>
              <AlertTitle>{t("historySyncTitle")}</AlertTitle>
              <AlertDescription>
                {activeHistorySync.message || t("historySyncPending")}
              </AlertDescription>
            </div>
            {activeHistorySync.state === "dead_letter" &&
              activeHistorySync.pendingCount > 0 &&
              activeSessionId && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => {
                  void retryHistorySync(activeSessionId);
                }}
              >
                {t("historySyncRetry")}
              </Button>
            )}
          </div>
        </Alert>
      )}
      {displayErrorMessage && (
        <Alert variant="warning" className="border-warning/30 bg-warning-soft/80 shadow-sm">
          <ShieldAlert className="h-5 w-5" />
          <div>
            <AlertTitle>
              {errorMessage === STREAM_UPDATE_DEPTH_ERROR
                ? t("updateDepthTitle")
                : isApprovalWait(errorMessage ?? "")
                  ? "等待批准"
                  : isComplianceError(errorMessage ?? "")
                    ? t("complianceTitle")
                    : t("chatErrorTitle")}
            </AlertTitle>
            <AlertDescription>{displayErrorMessage}</AlertDescription>
          </div>
        </Alert>
      )}
      {(visionWarning || attachmentError) && (
        <Alert variant="warning" className="border-amber-300/60 bg-amber-50/90 text-amber-950 shadow-sm dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
          <ShieldAlert className="h-5 w-5" />
          <AlertDescription>{visionWarning ?? attachmentError}</AlertDescription>
        </Alert>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept={DOCUMENT_ACCEPT}
        multiple
        className="hidden"
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          if (files.length > 0) handleAddFiles(files);
          event.target.value = "";
        }}
      />

      <MessageQueuePanel
        messages={queuedForSession}
        onEdit={editPendingMessage}
        onRemove={removePendingMessage}
        onSendNow={(id) => void sendQueuedMessageNow(client, id)}
      />

      {orgSkills.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 px-1">
          {orgSkills.map((skill) => {
            const selected = skill.selectable && focusedSkillId === skill.id;
            const reason = skill.reason && skill.reason in { caution: 1, dangerous: 1, unscanned: 1, inactive: 1 }
              ? tw(`skills.${skill.reason as "caution" | "dangerous" | "unscanned" | "inactive"}`)
              : undefined;
            return (
              <button
                key={skill.id}
                type="button"
                disabled={!skill.selectable}
                title={reason}
                className={[
                  "rounded-full border px-2.5 py-1 text-xs",
                  selected ? "border-primary bg-primary-soft text-foreground" : "border-border text-muted-foreground",
                  skill.selectable ? "" : "cursor-not-allowed opacity-60",
                ].join(" ")}
                onClick={() => {
                  if (!activeSessionId || !skill.selectable) return;
                  setFocusedSkillBySession((prev) => ({
                    ...prev,
                    [activeSessionId]: prev[activeSessionId] === skill.id ? "" : skill.id,
                  }));
                }}
              >
                {skill.displayName}
              </button>
            );
          })}
        </div>
      ) : null}

      <SearchQuotaExhaustedNotice
        state={featureUsage.search_provider_calls ?? null}
        scopeKey={activeSessionId ?? ""}
      />

      <InputArea
        value={draft}
        // 计划对齐：空闲时隐藏停止钮；正在改计划时显示 sending，避免「发出去没反应」。
        status={
          planChatRevising ? "sending" : planChatGateActive ? "idle" : status
        }
        onChange={updateComposerDraft}
        onSend={() => handleSend()}
        onForceSend={() => handleSend({ forceSend: true })}
        onCancel={() => void cancel(client)}
        onContinue={
          continuableResponse && status !== "sending" && status !== "streaming" && !planChatRevising
            ? () => void continueResponse(client, continuableResponse.id)
            : undefined
        }
        appearance="portal"
        minTextareaHeight={isEmpty ? 96 : undefined}
        className={
          isEmpty
            ? "min-h-[9.75rem] !rounded-[1.75rem] !px-4 !pb-3 !pt-3.5 shadow-[0_10px_40px_-18px_rgba(15,23,42,0.18)]"
            : undefined
        }
        placeholder={
          planChatGateActive
            ? t("planRevisePlaceholder")
            : deepResearchMode
              ? tw("deepResearchPlaceholder")
              : t("composerPlaceholder")
        }
        attachments={Object.values(attachments)}
        onAddFiles={handleAddFiles}
        onRemoveAttachment={removeAttachment}
        onPaste={handlePaste}
        leftToolbar={
          <>
            <ComposerPlusMenu
              key="composer-plus"
              webSearchMode={webSearchMode}
              onWebSearchModeChange={setWebSearchMode}
              onPickFiles={() => fileInputRef.current?.click()}
              menuSide={isEmpty ? "bottom" : "top"}
            />
            {deepResearchMode || planChatGateActive ? (
              <span
                key="deep-research-chip"
                className="group/dr-chip inline-flex h-8 max-w-full items-center gap-1.5 rounded-full bg-primary-soft/70 px-2.5 text-xs font-medium text-primary"
                aria-label={`${tw("deepResearchChip")} · ${interactionLabel}`}
              >
                <button
                  type="button"
                  onClick={() => {
                    // 计划对齐等待中不允许关掉标签，否则后续输入会误开成普通对话。
                    if (planChatGateActive) return;
                    setDeepResearchMode(false);
                  }}
                  className="relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary transition-colors hover:bg-primary hover:text-primary-foreground"
                  aria-label={tw("exitDeepResearch")}
                  title={
                    planChatGateActive
                      ? tw("deepResearchPlanGateHint")
                      : tw("exitDeepResearch")
                  }
                >
                  <Microscope className="h-3.5 w-3.5 group-hover/dr-chip:hidden" />
                  <X className="hidden h-3.5 w-3.5 group-hover/dr-chip:block" strokeWidth={2.5} />
                </button>
                <span className="shrink-0">{tw("deepResearchChip")}</span>
                <DeepResearchRemainingBadge state={featureUsage.deep_research_runs ?? null} />
                <div ref={prefMenuRef} className="relative min-w-0">
                  <button
                    type="button"
                    onClick={() => setPrefMenuOpen((v) => !v)}
                    className="inline-flex h-5 max-w-[7.5rem] items-center gap-0.5 rounded-full bg-primary/12 px-1.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
                    aria-label={tw("deepResearchInteractionAria", { label: interactionLabel })}
                    title={tw("deepResearchInteractionHint", { label: interactionLabel })}
                    data-testid="deep-research-pref-trigger"
                  >
                    <span className="truncate" data-testid="deep-research-pref-tag">
                      {interactionLabel}
                    </span>
                    <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                  </button>
                  {prefMenuOpen ? (
                    <div
                      className="absolute left-0 top-7 z-50 w-64 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl"
                      data-testid="deep-research-pref-menu"
                    >
                      <div className="px-2.5 pb-1.5 pt-1 text-[11px] font-medium text-muted-foreground">
                        {tw("deepResearchInteractionTitle")}
                      </div>
                      {interactionOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setInteractionPref(opt.id);
                            setDeepResearchInteractionPref(opt.id);
                            setPrefMenuOpen(false);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-muted ${
                            interactionPref === opt.id ? "bg-muted" : ""
                          }`}
                        >
                          <span className="flex flex-col">
                            <span className="text-xs font-medium text-foreground">
                              {opt.label}
                            </span>
                            <span className="text-[11px] text-muted-foreground">{opt.hint}</span>
                          </span>
                          {interactionPref === opt.id ? (
                            <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                          ) : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </span>
            ) : null}
          </>
        }
        rightToolbar={
          <div ref={modelMenuRef} className="relative">
            {modelMenuOpen ? (
              <div
                className="fixed z-[80] overflow-y-auto overscroll-contain rounded-2xl border border-border/70 bg-popover/95 p-1 shadow-2xl backdrop-blur"
                style={{
                  width: modelMenuPosition.width,
                  left: modelMenuPosition.left,
                  top: modelMenuPosition.top,
                  maxHeight: modelMenuPosition.maxHeight,
                  transform: "translateY(-100%)",
                }}
              >
                {availableModels.length === 0 ? (
                  <div className="px-3 py-3 text-xs leading-relaxed text-muted-foreground">
                    {modelMenuEmptyHint}
                  </div>
                ) : (
                  availableModels.map((opt) => {
                    const isSelected = opt.id === activeModel;
                    const icon = opt.route === "local"
                      ? <Cpu className="h-4 w-4" />
                      : opt.route === "private-cloud"
                        ? <Microscope className="h-4 w-4" />
                        : <Sparkles className="h-4 w-4" />;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          switchModel(opt.id);
                          setModelMenuOpen(false);
                        }}
                        className={`flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${isSelected ? "bg-primary-soft/70" : "hover:bg-muted/70"}`}
                      >
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center pt-0.5 text-primary">{icon}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold leading-5 text-foreground">
                            {opt.label}
                          </span>
                          <span className="block truncate text-[11px] leading-4 text-muted-foreground mt-0.5">
                            {opt.providerLabel} · <span className="font-mono">{opt.model}</span>
                          </span>
                        </span>
                        {isSelected && <Check className="h-4 w-4 shrink-0 text-primary mt-0.5" />}
                      </button>
                    );
                  })
                )}
              </div>
            ) : null}
            <button
              ref={modelTriggerRef}
              type="button"
              onClick={() => setModelMenuOpen((prev) => !prev)}
              className="flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
            >
              <span>{modelTriggerLabel}</span>
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${modelMenuOpen ? "rotate-180" : ""}`} />
            </button>
          </div>
        }
      />
    </div>
  );

  // ED-021 受授人只读视图：独立渲染面，无输入框、无重试/编辑/反馈写回调
  if (sharedView) {
    const share = sharedView.status === "ready" ? sharedView.share : null;
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        <div className="border-b border-border px-6 py-4">
          <p className="text-sm font-semibold">分享对话（只读）</p>
          {share ? (
            <p className="mt-1 text-xs text-muted-foreground">
              分享于 {new Date(share.createdAt).toLocaleString()} · 有效期至{" "}
              {new Date(share.expiresAt).toLocaleDateString()} · 产物为分享时版本
              {share.containsArtifacts ? "" : " · 仅对话，不含产物"}
              {share.toolSummarySource === "missing" ? " · 该来源无工具行" : ""}
            </p>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {sharedView.status === "loading" ? (
            <p role="status" className="text-sm text-muted-foreground">
              加载中…
            </p>
          ) : null}
          {sharedView.status === "error" ? (
            <Alert variant="destructive">
              <AlertTitle>无法查看该分享</AlertTitle>
              <AlertDescription>
                {sharedView.message}（分享可能已被撤销、已到期，或您不在受授人之列。已下载的副本不受影响。）
              </AlertDescription>
            </Alert>
          ) : null}
          {share ? (
            <>
              <div className="flex flex-col gap-3 pb-6">
                {share.frozenRows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">（无可见内容）</p>
                ) : null}
                {share.frozenRows.map((row, idx) => {
                  if (row.kind === "tool") {
                    return (
                      <p key={idx} className="text-xs text-muted-foreground">
                        工具状态：{row.toolName} · {row.status}
                        {row.resultSummary ? `（${row.resultSummary}）` : ""}
                      </p>
                    );
                  }
                  if (row.kind === "status") {
                    return (
                      <p key={idx} className="text-xs text-muted-foreground">
                        {row.text}
                      </p>
                    );
                  }
                  return (
                    <div key={idx} className={row.kind === "user" ? "flex justify-end" : "flex justify-start"}>
                      <div
                        className={
                          row.kind === "user"
                            ? "max-w-[80%] whitespace-pre-wrap rounded-2xl bg-primary px-4 py-2 text-sm text-primary-foreground"
                            : "max-w-[80%] whitespace-pre-wrap rounded-2xl bg-muted px-4 py-2 text-sm"
                        }
                      >
                        {row.text}
                      </div>
                    </div>
                  );
                })}
              </div>
              {share.artifactPins.length > 0 ? (
                <div className="border-t border-border pt-4">
                  <p className="text-sm font-semibold">产物（分享时版本）</p>
                  <ul className="mt-2 space-y-3 pb-6">
                    {share.artifactPins.map((pin) => (
                      <li key={pin.artifactId} className="rounded-xl border border-border px-4 py-3">
                        <p className="text-sm">
                          {pin.artifactId} · 版本 v{pin.version}
                        </p>
                        <p className="mt-1 break-all text-[11px] text-muted-foreground" title={pin.sha256}>
                          SHA256 {pin.sha256.slice(0, 16)}…（完整哈希见 title）
                        </p>
                        <div className="mt-2 flex items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => void loadSharePreview(share.id, pin.artifactId)}
                          >
                            预览
                          </Button>
                          {share.allowDownload ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => void downloadShareArtifact(share.id, pin.artifactId)}
                            >
                              下载
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">下载未被所有者允许</span>
                          )}
                        </div>
                        {previewByArtifact[pin.artifactId] ? (
                          <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-xs">
                            {previewByArtifact[pin.artifactId]}
                          </pre>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* 顶部 - 对话标题 */}
        <div data-chat-header className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-y-2 px-6 py-4 pl-14 lg:pl-6">
          <div className="flex min-w-0 basis-40 flex-1 items-center gap-2">
            {isEditingTitle ? (
              <input
                ref={titleInputRef}
                type="text"
                value={sessionTitle}
                onChange={(e) => setSessionTitle(e.target.value)}
                onBlur={() => {
                  setIsEditingTitle(false);
                  if (activeSessionId) {
                    void renameSession(activeSessionId, sessionTitle.trim() || tw("newChat"));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  if (e.key === "Escape") {
                    if (activeSession) setSessionTitle(activeSession.title);
                    setIsEditingTitle(false);
                  }
                }}
                className="min-w-0 max-w-full rounded-md border border-border bg-background px-2 py-1 text-sm font-medium outline-none focus:border-ring"
                autoFocus
              />
            ) : (
              <button
                type="button"
                onClick={() => setIsEditingTitle(true)}
                className="group flex min-w-0 items-center gap-2 rounded-md px-2 py-1 hover:bg-muted"
              >
                <span className="truncate text-base font-semibold tracking-tight">{sessionTitle}</span>
                <Pencil className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100" />
              </button>
            )}
          </div>
          <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
            {activeSessionId ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 rounded-full text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      void navigator.clipboard.writeText(activeSessionId).then(
                        () => {
                          setCopiedSessionId(true);
                          window.setTimeout(() => setCopiedSessionId(false), 1600);
                        },
                        () => {},
                      );
                    }}
                  >
                    {copiedSessionId ? <Check className="h-3.5 w-3.5 text-success" /> : <Hash className="h-3.5 w-3.5" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{tw("copySessionId")}</TooltipContent>
              </Tooltip>
            ) : null}
            <Badge variant="success" className="mr-2 gap-1 px-2.5 py-0.5 text-[11px] font-medium">
              <Activity className="h-3 w-3" />
              <span className="hidden sm:inline">{t("gatewayOnline")}</span>
              <span className="sm:hidden">{t("gatewayOnlineShort")}</span>
            </Badge>
            {sessionTokens.totalTokens > 0 && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge variant="soft" className="mr-2 gap-1 px-2.5 py-0.5 font-mono text-[11px]">
                    <span aria-hidden>↑</span>
                    {sessionTokens.inputTokens.toLocaleString()}
                    <span className="opacity-50" aria-hidden>·</span>
                    <span aria-hidden>↓</span>
                    {sessionTokens.outputTokens.toLocaleString()}
                    <span className="opacity-50" aria-hidden>·</span>
                    Σ {sessionTokens.totalTokens.toLocaleString()}
                  </Badge>
                </TooltipTrigger>
                <TooltipContent>
                  {t("tokenTooltip", {
                    input: sessionTokens.inputTokens.toLocaleString(),
                    output: sessionTokens.outputTokens.toLocaleString(),
                    total: sessionTokens.totalTokens.toLocaleString(),
                  })}
                </TooltipContent>
              </Tooltip>
            )}
            {!isEmpty && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground"
                    onClick={() => setShareDialogOpen(true)}
                  >
                    <Share className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("shareConversation")}</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground">
                  <Trash2 className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("deleteConversation")}</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* 主对话区 */}
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {isEmpty ? (
            /* 空态：线稿发顶与侧栏「深度研究」按钮上沿对齐
             * 侧栏：h-14 品牌行 + p-3 + h-9 新对话 + gap-1.5 → ≈110px
             * 主区顶栏：py-4 + h-8 操作行 → ≈64px
             * 故空态 pt ≈ 110-64 = 46px（pt-11） */
            <EmptyChatPane hero={
              <NearEmptyWordmark caption={deepResearchMode ? tw("deepResearchEmptySubtitle") : undefined} />
            }>{composer}</EmptyChatPane>
          ) : (
            <div className="relative h-full min-h-0">
              {sessionMessagesLoading && (
                <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/60 text-sm text-muted-foreground backdrop-blur-[1px]">
                  {t("loadingMessages")}
                </div>
              )}
              <div className="flex h-full min-h-0 flex-col">
                <div className="shrink-0 px-4 pt-2">
                  <DeepResearchRecoverBanner
                    sessionId={activeSessionId}
                    onRecover={handleDeepResearchRecover}
                    visibleRunIds={visibleDeepResearchRunIds}
                    suppressWhileStreaming={suppressRecoverWhileStreaming}
                  />
                </div>
                <MessageList
                  messages={displayMessages}
                  className="min-h-0 flex-1"
                  styleVariant="im"
                  assistantFrameless
                  scrollToBottomLabel={t("scrollToBottom")}
                  responseVersionMetaByUserMessageId={responseVersionMetaByUserMessageId}
                  retryVersionMetaByUserMessageId={retryVersionMetaByUserMessageId}
                  onShowPreviousResponseVersion={showPreviousResponseVersion}
                  onShowNextResponseVersion={showNextResponseVersion}
                  onShowPreviousRetryVersion={showPreviousRetryVersion}
                  onShowNextRetryVersion={showNextRetryVersion}
                  onRequestDeepResearchFiles={requestDeepResearchFiles}
                  onRequestDeepResearchLaneSources={requestDeepResearchLaneSources}
                  onContinueReport={(messageId) => {
                    const state = useChatStore.getState();
                    const message = state.messages.find((item) => item.id === messageId);
                    const sourceRunId = message?.deep_research?.runId;
                    if (!message || !sourceRunId || !activeSessionId) return;
                    if (!findPortalReportContinuation([message], activeSessionId)) return;
                    void state.attachReportContinuation(activeSessionId, sourceRunId);
                  }}
                  onRequestAttachmentPreview={requestAttachmentPreview}
                  onCopy={(content) => {
                    console.log("Copied:", content);
                  }}
                  onRetry={(messageId) => {
                    void regenerateAssistantResponse(client, messageId);
                  }}
                  onUserEditResend={(messageId, content) => {
                    if (!content.trim()) return;
                    void editUserMessageAndResend(client, { messageId, content });
                  }}
                  feedbackByMessageId={feedbackByMessageId}
                  onFeedback={(messageId, type) => {
                    void handleFeedback(messageId, type);
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {!isEmpty && (
          <div data-chat-composer className="relative z-10 min-w-0 shrink-0 bg-gradient-to-t from-background via-background/95 to-transparent px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 sm:px-6 lg:pb-8 lg:pt-4">
            {composer}
          </div>
        )}
      </div>
      <Dialog open={shareDialogOpen} onOpenChange={setShareDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>分享对话（只读）</DialogTitle>
            <DialogDescription>
              受授人仅能查看分享时刻冻结的对话与产物版本；您后续的更新需重新分享。撤销后受授人立即无法查看，已下载副本不回收。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="share-grantee-id">受授人（同租户成员用户 ID）</Label>
              <Input
                id="share-grantee-id"
                value={shareGranteeId}
                onChange={(e) => setShareGranteeId(e.target.value)}
                placeholder="输入同租户成员的用户 ID"
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={shareAllowDownload}
                onCheckedChange={(value) => setShareAllowDownload(value === true)}
              />
              允许下载产物原件（默认关闭，仅可预览）
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setShareDialogOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              disabled={shareSubmitting || !shareGranteeId.trim() || !activeSessionId}
              onClick={() => void submitShareGrant()}
            >
              确认分享
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DeepResearchFilesPanel
        open={filesPanelSessionId != null}
        onOpenChange={(open) => {
          if (!open) {
            setFilesPanelSessionId(null);
            setFilesPanelFocusId(null);
            setFilesPanelLane(null);
          }
        }}
        sessionId={filesPanelSessionId}
        focusArtifactId={filesPanelFocusId}
        focusLane={filesPanelLane}
        sources={filesPanelSources}
      />
      <AttachmentContentPanel
        open={attachmentPreview != null}
        onOpenChange={(open) => {
          if (!open) setAttachmentPreview(null);
        }}
        attachment={attachmentPreview}
      />
      </div>
    </TooltipProvider>
  );
}
