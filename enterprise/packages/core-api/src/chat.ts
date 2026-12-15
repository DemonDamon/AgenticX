export type IsoDateTime = string;
export type EntityId = string;

export type ChatMessageRole = "system" | "user" | "assistant" | "tool";

export type ToolCallSummary = {
  id: string;
  tool_name: string;
  status: "queued" | "running" | "success" | "failed";
  args_preview?: string;
  result_preview?: string;
};

/**
 * Chat attachment persisted in chat_messages.metadata.
 * - images: `data_url` → OpenAI image_url
 * - documents: `parsed_text` injected into user content for Q&A
 */
export type ChatMessageAttachment = {
  name: string;
  mime_type: string;
  size?: number;
  /** Image (or small binary) data URL; omit for text-only document attachments. */
  data_url?: string;
  /** Extracted plain text for document Q&A. */
  parsed_text?: string;
  kind?: "image" | "document" | "video";
  /** Original-file blob id in enterprise_chat_attachments (when retained). */
  attachment_id?: string;
};

/** Web-search hit attached to an assistant message (portal BFF). */
export type WebSearchSource = {
  title: string;
  url: string;
  snippet: string;
  /** True when this hit was injected into the model prompt for the turn. */
  usedByModel?: boolean;
};

/** User-facing research plan snapshot (no model chain-of-thought). */
export type ResearchPlanSnapshot = {
  version: number;
  objective: string;
  scope: string[];
  subQuestions: Array<{
    id: string;
    title: string;
    purpose?: string;
  }>;
  sourceStrategy: string[];
  deliverables: string[];
  assumptions: string[];
};

/** Run-level interaction profile: depth / clarify mode / plan visibility are independent. */
export type ResearchInteractionProfile = {
  researchDepth: "light" | "standard" | "deep";
  clarifyMode: "card" | "chat" | "none";
  clarifyBudget: { maxRounds: number; allowMidRun: boolean };
  planVisibility: "hidden" | "preview" | "editable" | "chat_editable";
  assumptions: string[];
};

/** Deep-research workbench state attached to an assistant message. */
export type DeepResearchEventPayload =
  | { type: "run_started"; runId: string }
  | {
      type: "phase";
      phase: "recon" | "clarify" | "plan" | "lanes" | "reflect" | "synthesize" | "done";
      message: string;
    }
  | {
      type: "clarify";
      runId: string;
      step: number;
      total: number;
      questionId: string;
      question: string;
      options: Array<{ id: string; label: string }>;
      allowCustom?: boolean;
      /** default true；false = single-select chips */
      multiSelect?: boolean;
      /** 0 = preflight, 1..n = midrun；缺省视为 0（旧事件兼容） */
      roundIndex?: number;
      phase?: "preflight" | "midrun";
      /** true = 高风险缺关键槽位，「直接开始」也不能静默绕过 */
      blocking?: boolean;
    }
  /** Conversational clarify (no card): assistant asks in natural language. */
  | {
      type: "clarify_chat";
      runId: string;
      roundIndex: number;
      /** `plan` = 计划对齐多轮对话引导（与 preflight/midrun 澄清区分） */
      phase: "preflight" | "midrun" | "plan";
      /** 模型发的自然语言引导 */
      promptText: string;
      /** 后端解析用户回复后得到的槽位（hydrate 用） */
      resolvedSlots?: Record<string, string>;
    }
  | {
      type: "research_profile";
      runId: string;
      researchDepth: "light" | "standard" | "deep";
      clarifyMode: "card" | "chat" | "none";
      clarifyBudget: { maxRounds: number; allowMidRun: boolean };
      planVisibility: "hidden" | "preview" | "editable" | "chat_editable";
      assumptions: string[];
    }
  | {
      type: "research_plan";
      runId: string;
      action: "proposed" | "updated" | "approved";
      version: number;
      plan: ResearchPlanSnapshot;
    }
  | { type: "lane_started"; laneId: string; title: string; index: number; total: number }
  | { type: "lane_progress"; laneId: string; message: string; sourcesCollected?: number }
  | { type: "lane_done"; laneId: string; artifactPath?: string; status: "ok" | "failed" }
  /** Per-lane source list so the workbench can show which pages were searched. */
  | {
      type: "lane_sources";
      laneId: string;
      sources: Array<{
        title: string;
        url: string;
        /** Truncated search snippet (<= 200 chars). */
        snippet?: string;
        /** Artifact path when the full text was archived. */
        archivedPath?: string;
        /** Whether the full text was fetched successfully. */
        fetched?: boolean;
      }>;
    }
  | {
      type: "artifact";
      id: string;
      path: string;
      title: string;
      kind: "memo" | "report" | "other";
      bytes: number;
    }
  | { type: "clarify_timeout"; runId: string }
  | { type: "reflection"; gaps: string[] }
  | {
      type: "research_stats";
      queriesPlanned: number;
      urlsDiscovered: number;
      sourcesSelected: number;
      pagesFetched: number;
    }
  /** Short assistant prose between workbench steps (not part of final report content). */
  | { type: "narrative"; text: string }
  /** Saved chapters can be continued. Emitted only when the report stopped early. */
  | {
      type: "report_resume_available";
      runId: string;
      nextRunId: string;
      completedSections: number;
      totalSections: number;
    };

/** Optional wall-clock ISO timestamp stamped at emit time for trace duration. */
export type DeepResearchEvent = DeepResearchEventPayload & { ts?: string };

export type ChatMessageDeepResearch = {
  runId: string;
  status: "running" | "awaiting_clarify" | "completed" | "failed" | "cancelled";
  events: DeepResearchEvent[];
  artifactIds?: string[];
  /** User answers from clarify panel (client + persist). */
  clarifyAnswers?: Record<string, string>;
  /** Latest interaction profile (from research_profile event). */
  profile?: ResearchInteractionProfile;
  /** Latest plan snapshot + version (from research_plan event). */
  plan?: ResearchPlanSnapshot;
  planVersion?: number;
  assumptions?: string[];
};

export type ChatMessage = {
  id: EntityId;
  session_id: EntityId;
  tenant_id: EntityId;
  user_id: EntityId;
  role: ChatMessageRole;
  content: string;
  /**
   * Continuation trigger. Not a user question: hide it in the transcript and
   * drop it before the message is sent to a model.
   */
  control?: "continue_report";
  /**
   * Question source marker (ED-109 D1): written at send time on user
   * rows; persisted via message metadata. Absent on historical rows
   * (never backfilled); "unknown" is stamped by the server at receive
   * time for new rows that arrive without a marker.
   */
  source?: "ordinary_chat" | "deep_research" | "unknown";
  /**
   * 助手回答未正常结束时的说明。
   * contentLength 之前是模型真实输出，之后是系统追加的提示。
   */
  interruption?: {
    reason: "cancelled" | "failed" | "disconnected";
    contentLength: number;
  };
  attachments?: ChatMessageAttachment[];
  web_search_sources?: WebSearchSource[];
  deep_research?: ChatMessageDeepResearch;
  model?: string;
  /**
   * 本轮请求的 x-agenticx-trace-id（26 位 ULID）。
   * 用于把这条助手回复关联到 admin-console 的 Portal 日志 / 网关审计。
   * 仅助手消息有值；历史消息在该字段引入前写入的为 undefined。
   */
  trace_id?: string;
  provider?: string;
  reasoning?: string;
  tool_calls?: ToolCallSummary[];
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  created_at: IsoDateTime;
};

export type ChatSession = {
  id: EntityId;
  tenant_id: EntityId;
  user_id: EntityId;
  title: string;
  active_model?: string;
  message_count: number;
  last_message_at?: IsoDateTime;
  /** ISO time when pinned; omit/undefined when not pinned. */
  pinned_at?: IsoDateTime;
  /** Short preview for history list (first assistant, else first user). */
  preview?: string;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
};

export type ChatRequest = {
  session_id: EntityId;
  tenant_id: EntityId;
  user_id: EntityId;
  model?: string;
  provider?: string;
  stream?: boolean;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  messages: ChatMessage[];
  metadata?: Record<string, string | number | boolean | null>;
};

export type ChatError = {
  // 4xxxx: 业务错误；9xxxx: 策略拦截（由 gateway/policy-engine 触发）
  code: string;
  message: string;
  retryable?: boolean;
  detail?: string;
};

export type ChatChunk = {
  request_id: EntityId;
  session_id: EntityId;
  delta?: string;
  reasoning?: string;
  tool_call?: ToolCallSummary;
  done: boolean;
  error?: ChatError;
};

export type ChatResponse = {
  request_id: EntityId;
  session: ChatSession;
  messages: ChatMessage[];
  usage?: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    cost_usd?: number;
  };
  route?: "local" | "private-cloud" | "third-party";
};

export type ApiEnvelope<T> = {
  code: string;
  message: string;
  data?: T;
};

