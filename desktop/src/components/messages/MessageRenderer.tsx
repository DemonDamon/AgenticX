import type { Message } from "../../store";
import { useContext, useMemo, type ReactNode } from "react";
import { AlertTriangle, ArrowLeftRight, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../store";
import { ImBubble } from "./ImBubble";
import { TerminalLine } from "./TerminalLine";
import { CleanBlock } from "./CleanBlock";
import { ToolCallCard } from "./ToolCallCard";
import { SystemNotice } from "./SystemNotice";
import { ContextNoticeLine } from "./ContextNoticeLine";
import { SupervisorNoticeLine } from "./SupervisorNoticeLine";
import { ContinuationNoticeLine } from "./ContinuationNoticeLine";
import { TurnInterruptionNoticeLine } from "./TurnInterruptionNoticeLine";
import { isSupervisorNoticeMessage } from "../../utils/supervisor-notice";
import { isContinuationNoticeMessage } from "../../utils/continuation-notice";
import { isTurnInterruptionNoticeMessage } from "../../utils/turn-interruption-notice";
import {
  isInterruptedAssistantPlaceholder,
  isNoisyToolStatusMessage,
} from "../../utils/noisy-chat-messages";
import {
  buildHookBlockFriendlyNotice,
  findNearbyHookBlockedTool,
  isHookBlockEchoAssistantMessage,
} from "../../utils/hook-block-message";
import { HookBlockNoticeLine } from "./HookBlockNoticeLine";
import { ViewImageInjectCard } from "./ViewImageInjectCard";
import { BudgetExceededCard } from "./BudgetExceededCard";
import { WidgetBlock } from "./WidgetBlock";
import { ClarificationCard } from "./ClarificationCard";
import { JevDecisionCard } from "./JevDecisionCard";
import { isJevDecisionMessage } from "../../utils/jev-decision";
import { useTypesafeSettings } from "../../hooks/useTypesafeSettings";
import { InlineConfirmCard } from "./InlineConfirmCard";
import { shouldOfferSessionRemember } from "../../utils/confirm-remember";
import { i18n } from "../../i18n/i18n";
import { GroupSenderRail } from "./GroupSenderRail";
import { parseWidgetPayload, isBrokenStockChartAttempt, stockChartDegradedMessage } from "./widget-preview";
import { parseContextNotice } from "../../utils/context-notice";
import { parseBudgetExceededFromText } from "../../utils/budget-exceeded";
import { shouldShowBudgetIncompleteHint } from "../../utils/budget-incomplete-message";
import { readRoundsExhaustedMeta } from "../../utils/run-incomplete";
import { isViewImageInjectMessage } from "../../utils/view-image-inject";
import { parseTodoMessage } from "../TodoUpdateCard";
import { isMetaLeaderIdentity, resolveMetaDisplayName } from "../../utils/display-name";
import { preferLiveAvatarUrl } from "../../utils/live-avatar-url";
import { resolveReferencesForAssistant } from "../../utils/turn-reference-context";
import { collectSessionReferences } from "../../utils/session-references";
import {
  collectTurnLightboxImages,
  hasImageBlock,
  readyLightboxImages,
  resolveAssistantBlocks,
} from "../../utils/content-blocks";
import {
  appendMissingImageMarkdown,
  collectSessionArtifactPaths,
  collectSessionFileChanges,
  collectTurnArtifactPaths,
  collectTurnPreviewImagePaths,
  shouldHoldTurnArtifactCard,
} from "../../utils/session-artifacts";
import { isGroupStreamMessageId } from "../../utils/group-stream-text";
import { TurnArtifactCard } from "./TurnArtifactCard";
import { MarkdownContext } from "./markdown-components";
import type { SkillPatchPreviewPayload } from "./skill-manage-preview";
import type { FileReferenceOpenRequest } from "../../utils/reference-attachment";
import { HistoricalSubAgentClusterCard } from "../subagent";
import { PlanArtifactCard } from "./PlanArtifactCard";
import {
  parsePlanArtifactToolResult,
  type PlanArtifactPayload,
} from "../../utils/plan-artifact";
import type {
  ActionConfirmationDecision,
  PendingActionConfirmation,
} from "../../utils/action-confirmation";
import { BranchLineageCard } from "../replay/BranchLineageCard";
import {
  parseBranchLineage,
  type BranchLineage,
} from "../../utils/session-message-map";

type Props = {
  message: Message;
  highlightTerms?: string[];
  assistantBadge?: ReactNode;
  onRevealPath?: (path: string) => void;
  onOpenFileReference?: (request: FileReferenceOpenRequest) => void;
  onOpenSubAgentRun?: (runId: string) => void;
  assistantName?: string;
  assistantAvatarUrl?: string;
  /** Harness that answered this user turn (corner badge on user bubble). */
  turnHarnessId?: string | null;
  /** IM assistant: align with ReAct block tool column (no duplicate avatar). */
  imAssistantVisual?: "default" | "compact-inline" | "compact-inline-with-actions";
  /** Pass-through to ImBubble: remove inner bubble border when inside unified ReAct container. */
  noBubbleBorder?: boolean;
  /** IM default ToolCallCard: omit w-8 left spacer when inside ReAct work column */
  toolCardOmitLeadingSpacer?: boolean;
  /** IM 风格下用户气泡旁显示名（默认「我」） */
  userName?: string;
  userAvatarUrl?: string;
  onCopyMessage?: (message: Message) => void;
  onQuoteMessage?: (message: Message, selectedText?: string) => void;
  onWebSearchMessage?: (message: Message, selectedText: string) => void;
  onQuoteToNewPane?: (message: Message, selectedText?: string) => void;
  onOpenScratchChat?: (message: Message, selectedText?: string) => void;
  onFavoriteMessage?: (message: Message, selectedText?: string) => void;
  onToggleSelectMessage?: (message: Message) => void;
  onForwardMessage?: (message: Message, selectedText?: string) => void;
  onRetryMessage?: (message: Message) => void;
  onEditMessage?: (message: Message, newContent: string) => void;
  selectable?: boolean;
  selected?: boolean;
  onResolveInlineConfirm?: (
    confirm: NonNullable<Message["inlineConfirm"]>,
    approved: boolean,
    remember?: "session",
  ) => void;
  onFollowupClick?: (text: string, ctx?: { ownerSessionId?: string }) => void;
  omitReasoning?: boolean;
  omitSuggestedQuestions?: boolean;
  actionRhythmBodyTail?: boolean;
  /** When true, assistant messages cut off before budget_exceeded may show an incomplete hint. */
  budgetExceededActive?: boolean;
  allMessages?: Message[];
  sessionId?: string;
  onResumeInNewSession?: () => void;
  /** Primary truncation CTA: inject the resume draft into the current composer. */
  onResumeDraft?: () => void;
  onOpenBudgetSettings?: () => void;
  onResumeTask?: () => void;
  resumeInFlight?: boolean;
  /** When true, the turn-interrupted resume button is hidden (task already complete). */
  isFutileResume?: boolean;
  /** Group chat: avatar + name on each user/assistant bubble. */
  /** Scheduled-task user queries collapse when the instruction is long. */
  collapseLongUserQuery?: boolean;
  showSenderIdentity?: boolean;
  clusterContinue?: boolean;
  senderAvatarVariant?: "circle" | "rounded-square";
  senderAvatarId?: string;
  sessionBusy?: boolean;
  isLastAssistantInPane?: boolean;
  presenting?: boolean;
  streamStalled?: boolean;
  streamStalledSeconds?: number;
  onSkillManageApply?: (message: Message, payload: SkillPatchPreviewPayload, targetIndex: number | null) => void;
  onOpenClarification?: (
    requestId: string,
    prompt: string,
    options: string[],
    allowFreeText: boolean,
    agentId?: string,
    context?: Record<string, unknown>
  ) => Promise<{ answerText: string; selectedOptions: string[] } | null>;
  /**
   * Preferred for inline card: submit directly without forcing a blocking dialog.
   * Should perform POST /api/clarify and return true on success.
   */
  onSubmitClarification?: (
    requestId: string,
    answer: { answerText: string; selectedOptions: string[] },
    sessionId?: string,
    agentId?: string
  ) => Promise<boolean> | boolean;
  onResolveActionConfirmation?: (
    confirmation: PendingActionConfirmation,
    decision: ActionConfirmationDecision,
  ) => Promise<void> | void;
  /** Open WorkPanel「任务产物」for the session file list. */
  onOpenAllArtifacts?: () => void;
  /** Open WorkPanel「变更」for the session write/edit list. */
  onOpenAllChanges?: () => void;
  /** Open WorkPanel「参考信息」for web citations. */
  onOpenAllRefs?: () => void;
  onViewPlan?: (path: string) => void;
  onBuildPlan?: (plan: PlanArtifactPayload) => void;
  onOpenBranchSource?: (lineage: BranchLineage) => void;
  onContinueFromMessage?: (message: Message) => void;
  activeHarnessId?: string | null;
  onCodebuddyLogin?: () => void;
  codebuddyLoginAwaitingRetry?: boolean;
  codebuddyLoginAuthorizing?: boolean;
  codebuddyLoginOAuthFailed?: boolean;
  codebuddyLoginOAuthError?: string | null;
};

function extractPathFromToolResult(msg: string): string {
  const match = msg.match(/```(?:[a-zA-Z0-9_-]+)?\n([^`\n]+)\n```/);
  return (match?.[1] ?? "").trim();
}

/** Reconstruct a ClarificationAnswer from persisted metadata (refresh survival). */
function extractClarificationAnswerFromMeta(
  meta: Record<string, unknown>,
): { answerText: string; selectedOptions: string[] } | null {
  const rawAnswer = meta.clarification_answer;
  if (rawAnswer && typeof rawAnswer === "object") {
    const a = rawAnswer as Record<string, unknown>;
    const answerText = typeof a.answer_text === "string" ? a.answer_text : "";
    const selectedOptions = Array.isArray(a.selected_options)
      ? a.selected_options.map((o) => String(o)).filter(Boolean)
      : [];
    return { answerText, selectedOptions };
  }
  // No stored answer payload, but the flag says it was answered: treat as empty
  // (shows the "已回复 / 按默认推进" state instead of re-prompting).
  return { answerText: "", selectedOptions: [] };
}

function GroupProgressLine({ message }: { message: Message }) {
  const text = String(message.toolResultPreview || message.content || "").trim();
  if (!text) return null;
  // Drop low-signal round-start chatter (historical + live). Expert label + stream covers it.
  if (/(?:^|：|:)\s*开始处理任务/.test(text) || /已接收任务/.test(text)) return null;
  const running = message.toolStatus === "running" || message.toolStatus === "pending";
  return (
    <div className="flex min-w-0 items-center gap-2 px-3 py-1 text-[13px] text-text-muted">
      <span className="flex h-[20px] w-[20px] shrink-0 items-center justify-center" aria-hidden>
        <span
          className={`flex h-[18px] w-[18px] items-center justify-center rounded-full ring-1 ${
            running
              ? "bg-cyan-400/15 text-cyan-400/90 ring-cyan-400/35"
              : "bg-emerald-400/15 text-emerald-400/90 ring-emerald-400/35"
          }`}
        >
          <Wrench className="h-3 w-3" strokeWidth={2.2} />
        </span>
      </span>
      <span className="min-w-0 break-words leading-[1.65]">{text}</span>
    </div>
  );
}

function isExplicitGroupExpert(message: Message): boolean {
  const agentId = String(message.agentId ?? "").trim();
  return Boolean(agentId) && agentId !== "meta" && agentId !== "__meta__";
}

function wrapGroupIntervention(
  show: boolean,
  message: Message,
  fallbackName: string | undefined,
  fallbackAvatarUrl: string | undefined,
  fallbackAvatarId: string | undefined,
  children: ReactNode,
): ReactNode {
  if (!show || message.role !== "tool" || !isExplicitGroupExpert(message)) {
    return children;
  }
  const name =
    String(message.avatarName ?? "").trim() ||
    String(fallbackName ?? "").trim() ||
    String(message.agentId ?? "").trim();
  return (
    <GroupSenderRail
      name={name}
      avatarUrl={preferLiveAvatarUrl(fallbackAvatarUrl, message.avatarUrl)}
      avatarId={fallbackAvatarId || message.agentId}
    >
      {children}
    </GroupSenderRail>
  );
}

export function isTodoUpdateToolMessage(content: string): boolean {
  return parseTodoMessage(content) !== null;
}

export { isNoisyToolStatusMessage } from "../../utils/noisy-chat-messages";

function isStreamingAssistantId(id: string | undefined): boolean {
  return id === "__stream__" || isGroupStreamMessageId(id);
}

function assistantHandoff(
  message: Message,
  allMessages: Message[],
  onRevealPath: ((path: string) => void) | undefined,
  browse?: {
    onOpenAllArtifacts?: () => void;
    onOpenAllChanges?: () => void;
  },
  sessionBusy = false,
): { paths: string[]; card: ReactNode } {
  if (
    message.role !== "assistant"
    || isStreamingAssistantId(message.id)
    || message.presentationHoldDeliverables
    || shouldHoldTurnArtifactCard(allMessages, message.id, sessionBusy)
  ) {
    return { paths: [], card: null };
  }
  const paths = collectTurnArtifactPaths(allMessages, message.id);
  const artifactCount = collectSessionArtifactPaths(allMessages).length;
  const changeCount = collectSessionFileChanges(allMessages).length;
  return {
    paths,
    card:
      paths.length > 0 ? (
        <TurnArtifactCard
          paths={paths}
          onOpenPath={onRevealPath}
          onOpenAllArtifacts={browse?.onOpenAllArtifacts}
          onOpenAllChanges={browse?.onOpenAllChanges}
          artifactCount={artifactCount || paths.length}
          changeCount={changeCount || paths.length}
        />
      ) : null,
  };
}

function HandoffMarkdownContext({
  paths,
  onRevealPath,
  children,
}: {
  paths: string[];
  onRevealPath?: (path: string) => void;
  children: ReactNode;
}) {
  const parent = useContext(MarkdownContext);
  const value = useMemo(
    () => ({
      ...parent,
      handoffPaths: paths,
      onRevealPath: onRevealPath ?? parent.onRevealPath,
    }),
    [parent, paths, onRevealPath],
  );
  if (paths.length === 0) return children;
  return <MarkdownContext.Provider value={value}>{children}</MarkdownContext.Provider>;
}

function withHandoffContext(
  paths: string[],
  onRevealPath: ((path: string) => void) | undefined,
  node: ReactNode,
): ReactNode {
  return (
    <HandoffMarkdownContext paths={paths} onRevealPath={onRevealPath}>
      {node}
    </HandoffMarkdownContext>
  );
}

/** Shared extras row under tool cards (inline confirm + workspace reveal). */
export function renderToolMessageExtras(
  message: Message,
  opts: {
    onRevealPath?: (path: string) => void;
    onResolveInlineConfirm?: (
      confirm: NonNullable<Message["inlineConfirm"]>,
      approved: boolean,
      remember?: "session",
    ) => void;
  }
): ReactNode {
  const inlineConfirm = message.inlineConfirm;
  const inlineConfirmAction =
    inlineConfirm && opts.onResolveInlineConfirm ? (
      <div className="mt-1 flex items-center gap-2">
        <button
          type="button"
          className="rounded border border-border bg-surface-hover px-2 py-0.5 text-[11px] text-text-strong hover:opacity-90"
          onClick={() => opts.onResolveInlineConfirm!(inlineConfirm, true)}
        >
          同意
        </button>
        <button
          type="button"
          className="rounded border border-border bg-surface-hover px-2 py-0.5 text-[11px] text-text-strong hover:opacity-90"
          onClick={() => opts.onResolveInlineConfirm!(inlineConfirm, false)}
        >
          拒绝
        </button>
        {shouldOfferSessionRemember(inlineConfirm.context) ? (
          <button
            type="button"
            className="rounded border border-border bg-transparent px-2 py-0.5 text-[11px] text-text-muted hover:bg-surface-hover"
            onClick={() => opts.onResolveInlineConfirm!(inlineConfirm, true, "session")}
          >
            {i18n.t("confirm.rememberSession", { ns: "chat" })}
          </button>
        ) : null}
      </div>
    ) : null;
  const path = extractPathFromToolResult(message.content);
  return (
    <>
      {inlineConfirmAction}
      {path && opts.onRevealPath ? (
        <button
          type="button"
          className="rounded bg-surface-hover px-1.5 py-0.5 text-[10px] text-cyan-300 hover:bg-surface-hover"
          onClick={() => opts.onRevealPath!(path)}
        >
          查看此文件
        </button>
      ) : null}
    </>
  );
}

export function MessageRenderer({
  message,
  highlightTerms,
  assistantBadge,
  onRevealPath,
  onOpenFileReference,
  onOpenSubAgentRun,
  assistantName,
  assistantAvatarUrl,
  turnHarnessId,
  userName,
  userAvatarUrl,
  onCopyMessage,
  onQuoteMessage,
  onWebSearchMessage,
  onQuoteToNewPane,
  onOpenScratchChat,
  onFavoriteMessage,
  onToggleSelectMessage,
  onForwardMessage,
  onRetryMessage,
  onEditMessage,
  selectable,
  selected,
  onResolveInlineConfirm,
  imAssistantVisual = "default",
  toolCardOmitLeadingSpacer = false,
  noBubbleBorder = false,
  onFollowupClick,
  omitReasoning = false,
  omitSuggestedQuestions = false,
  actionRhythmBodyTail = false,
  budgetExceededActive = false,
  allMessages = [],
  sessionId,
  onResumeInNewSession,
  onResumeDraft,
  onOpenBudgetSettings,
  onResumeTask,
  resumeInFlight = false,
  isFutileResume = false,
  collapseLongUserQuery = false,
  showSenderIdentity = false,
  clusterContinue = false,
  senderAvatarVariant = "circle",
  senderAvatarId,
  sessionBusy = false,
  isLastAssistantInPane = false,
  presenting = false,
  streamStalled = false,
  streamStalledSeconds = 0,
  onSkillManageApply,
  onOpenClarification,
  onSubmitClarification,
  onResolveActionConfirmation,
  onOpenAllArtifacts,
  onOpenAllChanges,
  onOpenAllRefs,
  onViewPlan,
  onBuildPlan,
  onOpenBranchSource,
  onContinueFromMessage,
  activeHarnessId,
  onCodebuddyLogin,
  codebuddyLoginAwaitingRetry,
  codebuddyLoginAuthorizing,
  codebuddyLoginOAuthFailed,
  codebuddyLoginOAuthError,
}: Props) {
  const { t } = useTranslation("chat");
  const chatStyle = useAppStore((s) => s.chatStyle);
  const typesafeSettings = useTypesafeSettings();
  const resolvedReferences = useMemo(() => {
    if (message.role !== "assistant") return undefined;
    return resolveReferencesForAssistant(message, allMessages);
  }, [message, allMessages]);
  const sessionWebRefs = useMemo(() => {
    const bundle = collectSessionReferences(allMessages);
    return [...bundle.webGroups, ...bundle.kbGroups].map((group) => group.primary);
  }, [allMessages]);
  const displayMessage = useMemo(() => {
    if (message.role !== "assistant") return message;
    if (message.presentationHoldDeliverables) return message;
    const resolvedBlocks = resolveAssistantBlocks(message, allMessages);
    const withBlocks =
      resolvedBlocks && resolvedBlocks !== message.blocks
        ? { ...message, blocks: resolvedBlocks }
        : message;
    if (hasImageBlock(withBlocks.blocks)) return withBlocks;
    const images = collectTurnPreviewImagePaths(allMessages, message.id);
    if (images.length === 0) return withBlocks;
    const next = appendMissingImageMarkdown(withBlocks.content, images);
    if (next === withBlocks.content) return withBlocks;
    return { ...withBlocks, content: next };
  }, [message, allMessages]);
  const lightboxGallery = useMemo(() => {
    if (displayMessage.role !== "assistant") return undefined;
    const patched = allMessages.map((row) =>
      row.id === displayMessage.id ? { ...row, blocks: displayMessage.blocks } : row,
    );
    const fromTurn = collectTurnLightboxImages(patched, displayMessage.id);
    return fromTurn.length > 0 ? fromTurn : readyLightboxImages(displayMessage.blocks);
  }, [displayMessage, allMessages]);
  const branchLineage = parseBranchLineage(message.metadata);
  if (branchLineage) {
    return (
      <BranchLineageCard
        lineage={branchLineage}
        onOpenSource={onOpenBranchSource}
      />
    );
  }
  if (message.systemNotice) {
    const text = String(message.content ?? "").trim();
    if (!text) return null;
    const noticeMeta =
      message.metadata && typeof message.metadata === "object"
        ? (message.metadata as Record<string, unknown>)
        : undefined;
    if (noticeMeta?.kind === "harness_switch") {
      // Harness switch boundary (SP5b): render from metadata when present so
      // the label localizes; fall back to the stored backend text.
      const fromRaw = noticeMeta.from_harness;
      const toRaw = noticeMeta.to_harness;
      const strategyRaw = noticeMeta.strategy;
      const from = typeof fromRaw === "string" && fromRaw ? fromRaw : t("harness.builtin");
      const to = typeof toRaw === "string" && toRaw ? toRaw : t("harness.builtin");
      const strategy = typeof strategyRaw === "string" && strategyRaw ? strategyRaw : "";
      const label = fromRaw !== undefined || toRaw !== undefined
        ? t("harness.switchBoundary", { from, to, strategy })
        : text;
      return (
        <div className="flex items-center justify-center gap-1.5 py-2">
          <span className="h-px w-8 bg-border" aria-hidden />
          <ArrowLeftRight
            className="h-3 w-3 shrink-0 text-text-faint"
            strokeWidth={2}
            aria-hidden
          />
          <span className="text-[12px] text-text-muted">{label}</span>
          <span className="h-px w-8 bg-border" aria-hidden />
        </div>
      );
    }
    return <div className="py-1 text-center text-[12px] text-text-muted">{text}</div>;
  }
  if (isViewImageInjectMessage(message)) {
    return <ViewImageInjectCard message={message} />;
  }
  if (message.role === "user" || message.role === "assistant") {
    const roundsFinalMeta = message.role === "assistant" ? readRoundsExhaustedMeta(message) : null;
    const roundsFinalHint = roundsFinalMeta ? (
      <RoundsFinalHint
        round={roundsFinalMeta.round}
        maxRounds={roundsFinalMeta.maxRounds}
        onContinue={onResumeDraft ? () => onResumeDraft() : undefined}
      />
    ) : null;
    if (message.role === "assistant" && message.subAgentCluster) {
      return (
        <div className="my-2 w-full min-w-0 px-4">
          <HistoricalSubAgentClusterCard
            anchor={message.subAgentCluster}
            sessionId={message.ownerSessionId ?? sessionId}
            onOpenRun={onOpenSubAgentRun}
          />
        </div>
      );
    }
    if (isInterruptedAssistantPlaceholder(message)) {
      return null;
    }
    if (isHookBlockEchoAssistantMessage(message)) {
      const messageIndex = allMessages.findIndex((row) => row.id === message.id);
      const toolCtx =
        messageIndex >= 0 ? findNearbyHookBlockedTool(allMessages, messageIndex) : null;
      return <HookBlockNoticeLine text={buildHookBlockFriendlyNotice(toolCtx)} />;
    }
    if (chatStyle === "terminal") {
      const handoff = assistantHandoff(displayMessage, allMessages, onRevealPath, {
        onOpenAllArtifacts,
        onOpenAllChanges,
      }, sessionBusy);
      return withHandoffContext(
        handoff.paths,
        onRevealPath,
        <TerminalLine
          message={displayMessage}
          badge={assistantBadge}
          onRevealPath={onRevealPath}
          onOpenFileReference={onOpenFileReference}
          afterBody={
            roundsFinalHint || handoff.card ? (
              <>
                {roundsFinalHint}
                {handoff.card}
              </>
            ) : undefined
          }
        />,
      );
    }
    if (chatStyle === "clean") {
      const handoff = assistantHandoff(displayMessage, allMessages, onRevealPath, {
        onOpenAllArtifacts,
        onOpenAllChanges,
      }, sessionBusy);
      return withHandoffContext(
        handoff.paths,
        onRevealPath,
        <CleanBlock
          message={displayMessage}
          badge={assistantBadge}
          onRevealPath={onRevealPath}
          onOpenFileReference={onOpenFileReference}
          afterBody={
            roundsFinalHint || handoff.card ? (
              <>
                {roundsFinalHint}
                {handoff.card}
              </>
            ) : undefined
          }
        />,
      );
    }
    const rawAssist = (message.avatarName ?? "").trim();
    const metaLeaderRow = message.role === "assistant" && isMetaLeaderIdentity(message.agentId, rawAssist);
    const mergedAssistName =
      message.role === "assistant"
        ? metaLeaderRow
          ? resolveMetaDisplayName(null)
          : rawAssist && rawAssist !== "分身"
            ? resolveMetaDisplayName(rawAssist)
            : assistantName
        : assistantName;
    const mergedAssistAvatarUrl = preferLiveAvatarUrl(assistantAvatarUrl, message.avatarUrl);
    const handoff = assistantHandoff(displayMessage, allMessages, onRevealPath, {
        onOpenAllArtifacts,
        onOpenAllChanges,
      }, sessionBusy);
    return withHandoffContext(
      handoff.paths,
      onRevealPath,
      <ImBubble
        message={displayMessage}
        turnHarnessId={turnHarnessId}
        resolvedReferences={resolvedReferences}
        highlightTerms={highlightTerms}
        badge={assistantBadge}
        assistantName={mergedAssistName}
        assistantAvatarUrl={mergedAssistAvatarUrl}
        assistantVisual={message.role === "assistant" ? imAssistantVisual : "default"}
        noBubbleBorder={noBubbleBorder}
        userName={userName}
        userAvatarUrl={userAvatarUrl}
        onCopyMessage={onCopyMessage}
        onQuoteMessage={onQuoteMessage}
        onWebSearchMessage={onWebSearchMessage}
        onQuoteToNewPane={onQuoteToNewPane}
        onOpenScratchChat={onOpenScratchChat}
        onContinueFromMessage={onContinueFromMessage}
        onFavoriteMessage={onFavoriteMessage}
        onToggleSelectMessage={onToggleSelectMessage}
        onForwardMessage={onForwardMessage}
        onRetryMessage={onRetryMessage}
        onEditMessage={onEditMessage}
        selectable={selectable}
        selected={selected}
        onFollowupClick={onFollowupClick}
        onRevealPath={onRevealPath}
        onOpenFileReference={onOpenFileReference}
        omitReasoning={omitReasoning}
        omitSuggestedQuestions={omitSuggestedQuestions}
        actionRhythmBodyTail={actionRhythmBodyTail}
        budgetIncompleteHint={
          budgetExceededActive && allMessages.length > 0
            ? shouldShowBudgetIncompleteHint(message, allMessages, budgetExceededActive)
            : false
        }
        collapseLongUserQuery={collapseLongUserQuery}
        showSenderIdentity={showSenderIdentity}
        clusterContinue={clusterContinue}
        senderAvatarVariant={showSenderIdentity ? senderAvatarVariant : "circle"}
        senderAvatarId={senderAvatarId ?? (showSenderIdentity && message.role === "user" ? "user-self" : undefined)}
        sessionBusy={sessionBusy}
        isLastAssistantInPane={isLastAssistantInPane}
        presenting={presenting}
        streamStalled={streamStalled}
        streamStalledSeconds={streamStalledSeconds}
        lightboxGallery={lightboxGallery}
        afterBody={
          roundsFinalHint || handoff.card ? (
            <>
              {roundsFinalHint}
              {handoff.card}
            </>
          ) : undefined
        }
        onOpenWorkspaceRefs={onOpenAllRefs}
        sessionWebRefs={sessionWebRefs}
        activeHarnessId={activeHarnessId}
        conversationMessages={allMessages}
        onCodebuddyLogin={onCodebuddyLogin}
        codebuddyLoginAwaitingRetry={codebuddyLoginAwaitingRetry}
        codebuddyLoginAuthorizing={codebuddyLoginAuthorizing}
        codebuddyLoginOAuthFailed={codebuddyLoginOAuthFailed}
        codebuddyLoginOAuthError={codebuddyLoginOAuthError}
      />,
    );
  }
  if (message.role === "tool") {
    if (isNoisyToolStatusMessage(message)) {
      return null;
    }
    if (isJevDecisionMessage(message)) {
      if (!typesafeSettings.show_decision_card) return null;
      return (
        <JevDecisionCard
          message={message}
          groupChatRail={showSenderIdentity}
        />
      );
    }
    if (message.toolName === "group_progress") {
      return <GroupProgressLine message={message} />;
    }
    if ((message.toolName ?? "").trim() === "plan_update") {
      return null;
    }
    if ((message.toolName ?? "").trim() === "plan_create") {
      const plan = parsePlanArtifactToolResult(message.content);
      if (plan) {
        return (
          <PlanArtifactCard
            initialPlan={plan}
            onViewPlan={onViewPlan}
            onBuildPlan={onBuildPlan}
          />
        );
      }
    }
    if (message.noticeKind === "rounds_exhausted" || String(message.content ?? "").includes("已达到最大工具调用轮数")) {
      const round = Number(message.roundsRound);
      const maxRounds = Number(message.roundsMax);
      if (Number.isFinite(round) && Number.isFinite(maxRounds) && maxRounds > 0) {
        return (
          <BudgetExceededCard
            kind="rounds"
            rounds={{ round: round || maxRounds, maxRounds }}
            onResumeDraft={() => onResumeDraft?.()}
            onResumeInNewSession={() => onResumeInNewSession?.()}
            onOpenSettings={() => onOpenBudgetSettings?.()}
          />
        );
      }
    }
    if (message.noticeKind === "budget_exceeded" || /Token budget exceeded/i.test(String(message.content ?? ""))) {
      const current = Number(message.budgetCurrent);
      const maxAllowed = Number(message.budgetMax);
      const source = String(message.budgetSource ?? "session").trim() || "session";
      const parsed =
        Number.isFinite(current) && Number.isFinite(maxAllowed)
          ? { source, current, maxAllowed }
          : parseBudgetExceededFromText(message.content);
      if (parsed) {
        return (
          <BudgetExceededCard
            kind="token"
            info={{ ...parsed, sessionId }}
            onResumeDraft={() => onResumeDraft?.()}
            onResumeInNewSession={() => onResumeInNewSession?.()}
            onOpenSettings={() => onOpenBudgetSettings?.()}
          />
        );
      }
    }
    const contextNotice = parseContextNotice(message);
    if (contextNotice) {
      return <ContextNoticeLine text={contextNotice.text} />;
    }
    if (isSupervisorNoticeMessage(message)) {
      return <SupervisorNoticeLine message={message} />;
    }
    if (isContinuationNoticeMessage(message)) {
      return <ContinuationNoticeLine message={message} />;
    }
    if (isTurnInterruptionNoticeMessage(message)) {
      return (
        <TurnInterruptionNoticeLine
          message={message}
          resumeInFlight={resumeInFlight}
          onResume={presenting ? undefined : onResumeTask}
          isFutile={isFutileResume}
        />
      );
    }
    // Inline「任务清单」card removed — StickyTaskBar owns the live checklist UI.
    if (isTodoUpdateToolMessage(message.content) || (message.toolName ?? "").trim() === "todo_write") {
      return null;
    }
    if ((message.toolName ?? "").trim() === "show_widget") {
      const payload = parseWidgetPayload(message.content);
      if (payload) {
        return (
          <div className="my-2 w-full min-w-0 px-4">
            <WidgetBlock payload={payload} />
          </div>
        );
      }
      if (/\[micro-compact tool=show_widget/i.test(message.content)) {
        return (
          <div className="my-2 w-full min-w-0 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200">
            图表内容被上下文压缩截断，无法渲染。请重新生成或升级 Near 后重试本对话。
          </div>
        );
      }
      if (isBrokenStockChartAttempt(message.content)) {
        return (
          <div className="my-2 w-full min-w-0 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200">
            {stockChartDegradedMessage()}
          </div>
        );
      }
    }
    if (message.actionConfirmation) {
      return wrapGroupIntervention(
        showSenderIdentity,
        message,
        assistantName,
        assistantAvatarUrl,
        senderAvatarId,
        <InlineConfirmCard
          confirmation={message.actionConfirmation}
          groupChatRail={showSenderIdentity}
          onResolve={
            onResolveActionConfirmation
              ? (confirmation, decision) => onResolveActionConfirmation(confirmation, decision)
              : async () => undefined
          }
        />,
      );
    }
    if (message.clarificationPrompt) {
      const clarMeta =
        message.metadata && typeof message.metadata === "object"
          ? (message.metadata as Record<string, unknown>)
          : null;
      const initialAnswer =
        clarMeta && clarMeta.clarification_answered === true
          ? extractClarificationAnswerFromMeta(clarMeta)
          : null;
      return wrapGroupIntervention(
        showSenderIdentity,
        message,
        assistantName,
        assistantAvatarUrl,
        senderAvatarId,
        <ClarificationCard
          prompt={message.clarificationPrompt}
          suspended={message.clarificationSuspended}
          initialAnswer={initialAnswer}
          groupChatRail={showSenderIdentity}
          onReply={
            onOpenClarification
              ? (p) => {
                  void onOpenClarification(
                    p.requestId,
                    p.prompt,
                    p.options,
                    p.allowFreeText,
                    p.agentId,
                    p.context,
                  );
                }
              : undefined
          }
          onSubmitAnswer={
            onSubmitClarification
              ? (requestId, answer) =>
                  onSubmitClarification(
                    requestId,
                    answer,
                    message.clarificationPrompt?.sessionId,
                    message.clarificationPrompt?.agentId,
                  )
              : undefined
          }
          onSkip={
            onSubmitClarification
              ? (requestId) => {
                  void onSubmitClarification(
                    requestId,
                    { answerText: "", selectedOptions: [] },
                    message.clarificationPrompt?.sessionId,
                    message.clarificationPrompt?.agentId,
                  );
                }
              : undefined
          }
        />,
      );
    }
    const toolCard = (
      <ToolCallCard
        message={message}
        highlightTerms={highlightTerms}
        forceExpand={!!message.inlineConfirm || !!message.actionConfirmation}
        omitLeadingSpacer={toolCardOmitLeadingSpacer}
        variant={noBubbleBorder ? "flat" : "default"}
        selectable={selectable}
        selected={selected}
        onToggleSelectMessage={onToggleSelectMessage}
        action={renderToolMessageExtras(message, { onRevealPath, onResolveInlineConfirm })}
        onSkillManageApply={onSkillManageApply}
      />
    );
    const wrapToolCard =
      message.toolStatus === "error" || Boolean(message.inlineConfirm);
    return wrapToolCard
      ? wrapGroupIntervention(
          showSenderIdentity,
          message,
          assistantName,
          assistantAvatarUrl,
          senderAvatarId,
          toolCard,
        )
      : toolCard;
  }
  return <SystemNotice text={message.content} />;
}

/**
 * Soft honest hint under a final assistant reply that was produced in the
 * last allowed round (silent half-product marker; see run-incomplete.ts).
 */
function RoundsFinalHint({
  round,
  maxRounds,
  onContinue,
}: {
  round: number;
  maxRounds: number;
  onContinue?: () => void;
}) {
  const { t } = useTranslation("chat");
  return (
    <div className="mt-2 flex w-full flex-wrap items-center gap-2 rounded-md border border-amber-500/35 bg-amber-500/5 px-2.5 py-1.5 text-xs text-text-muted">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden />
      <span className="min-w-0 flex-1">
        {t("budget.lastRoundHint", { rounds: round || "?", max: maxRounds || "?" })}
      </span>
      {onContinue ? (
        <button
          type="button"
          onClick={onContinue}
          className="shrink-0 rounded-md bg-btnPrimary px-2.5 py-1 text-[11px] font-medium text-btnPrimary-text transition hover:bg-btnPrimary-hover"
        >
          {t("budget.resumeDraft")}
        </button>
      ) : null}
    </div>
  );
}
