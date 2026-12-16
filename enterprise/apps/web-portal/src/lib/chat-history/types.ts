import type { AuthUser } from "@agenticx/auth";
import type { ChatMessage, ChatSession } from "@agenticx/core-api";

export type ChatHistoryContext = {
  tenantId: string;
  userId: string;
};

/* ED-021: 会话与产出授权分享（所有者 → 同租户指定受授人，只读可撤销）。
 * 冻结副本不引用现存消息（现存消息可整表替换，见 sql-store replaceAllChatSessionMessages）；
 * 产物只消费 ED-082 的 (artifactId, version, sha256) 钉子，不自造身份。 */

export type ShareSourceKind = "ordinary" | "hosted";

export type ArtifactPin = {
  artifactId: string;
  version: number;
  /** 完整 SHA256 十六进制（64 字符），禁止 16 位摘要当身份。 */
  sha256: string;
  /** 快照内钉子内容（钉子时刻的产物文本副本）；存在时读路径优先用它并以 sha256 复核。
   * 无副本的历史分享保持三字段语义（实时读原件 + 验 SHA）。 */
  content?: string;
};

/** 冻结行联合类型：行序即展示序。字段白名单按 kind 固定，永不含 reasoning/
 * args_preview/result_preview/model/provider/trace_id/token 等元数据。 */
export type FrozenRow =
  | { kind: "user" | "assistant"; refId: string; text: string; createdAt?: string }
  | {
      kind: "tool";
      seq?: number;
      toolUseId: string;
      toolName: string;
      status: string;
      resultSummary?: string;
    }
  | { kind: "status"; seq: number; text: string };

export type ShareToolSummarySource = "present" | "missing";

export type ShareRecord = {
  id: string;
  tenantId: string;
  ownerId: string;
  granteeId: string;
  sourceKind: ShareSourceKind;
  sourceSessionId: string;
  allowDownload: boolean;
  createdAt: string;
  /** 租户保留策略到期时间（默认 90 天可调，见 sharing.ts normalizeRetentionDays）；永不为空（不得永久保留）。 */
  expiresAt: string;
  revokedAt: string | null;
  frozenRows: FrozenRow[];
  artifactPins: ArtifactPin[];
  /** 冻结行有序摘要（规范序列化完整 SHA256）。 */
  rowsDigest: string;
  /** 产物钉子清单摘要（排序后完整 SHA256）。 */
  manifestDigest: string;
  /** 托管来源冻结水位；普通来源为 null。 */
  freezeLastSeq: number | null;
  /** 普通来源持久化层不保存 tool_calls，如实标记 missing（不编造工具行）。 */
  toolSummarySource: ShareToolSummarySource;
  /** 托管来源拉齐页数；普通来源为 1（一次全量读）。 */
  pageCount: number;
};

export type ShareAuditEventType = "created" | "viewed" | "previewed" | "downloaded" | "revoked";

/** 审计只存标识、能力与时间，不存正文副本。 */
export type ShareAuditEvent = {
  id: string;
  tenantId: string;
  shareId: string;
  type: ShareAuditEventType;
  actorUserId: string;
  createdAt: string;
};

/**
 * 分享记录存储端口（sql-store 实现；测试以内存 fake 实现同语义）。
 * 表结构（迁移已落 0083/0057，生产应用待发版窗口，见 sharing.ts 头注）：chat_session_shares /
 * chat_session_share_snapshots / chat_session_share_audit_events。
 * 受授人读取以 ctx.tenantId + ctx.userId===granteeId 过滤，撤销/到期同路拒绝。
 */
export interface ShareStorePort {
  createShare(record: ShareRecord, audit: ShareAuditEvent): Promise<void>;
  readShareForGrantee(
    ctx: ChatHistoryContext,
    shareId: string,
    now: Date,
  ): Promise<ShareRecord | null>;
  listSharesForGrantee(ctx: ChatHistoryContext, now: Date): Promise<ShareRecord[]>;
  revokeShare(
    ownerCtx: ChatHistoryContext,
    shareId: string,
    revokedAt: Date,
    audit: ShareAuditEvent,
  ): Promise<boolean>;
  appendShareAudit(event: ShareAuditEvent): Promise<void>;
  /** 惰性清理：删除 expires_at 早于 (now - auditRetentionDays) 的分享（先删审计再删分享行）。 */
  purgeExpiredShares(ctx: ChatHistoryContext, now: Date, auditRetentionDays: number): Promise<number>;
}

export type ChatSessionListCursor = {
  pinnedAt: string | null;
  createdAt: string;
  id: string;
};

export type ChatSessionListPage = {
  sessions: ChatSession[];
  nextCursor: ChatSessionListCursor | null;
};

export class ChatHistoryNotFoundError extends Error {
  public constructor(message = "session not found") {
    super(message);
    this.name = "ChatHistoryNotFoundError";
  }
}

export class ChatHistoryConflictError extends Error {
  public constructor(message = "conflict") {
    super(message);
    this.name = "ChatHistoryConflictError";
  }
}

export type AppendChatMessagesOptions = {
  operationId?: string;
  payloadHash?: string;
};

export interface ChatHistoryStore extends ShareStorePort {
  isChatSessionOwned(ctx: ChatHistoryContext, sessionId: string): Promise<boolean>;
  getChatSession(ctx: ChatHistoryContext, sessionId: string): Promise<ChatSession>;
  listChatSessions(
    ctx: ChatHistoryContext,
    input?: { projectId?: string | null },
  ): Promise<ChatSession[]>;
  listChatSessionsPage(
    ctx: ChatHistoryContext,
    input: { limit: number; cursor: ChatSessionListCursor | null; projectId?: string | null },
  ): Promise<ChatSessionListPage>;
  createChatSession(
    ctx: ChatHistoryContext,
    input: { title: string; activeModel?: string; projectId?: string | null },
  ): Promise<ChatSession>;
  getChatSessionMessages(ctx: ChatHistoryContext, sessionId: string): Promise<ChatMessage[]>;
  appendChatMessages(
    ctx: ChatHistoryContext,
    sessionId: string,
    messages: ChatMessage[],
    options?: AppendChatMessagesOptions,
  ): Promise<void>;
  replaceAllChatSessionMessages(
    ctx: ChatHistoryContext,
    sessionId: string,
    messages: ChatMessage[],
  ): Promise<void>;
  patchChatSession(
    ctx: ChatHistoryContext,
    sessionId: string,
    patch: { title?: string; activeModel?: string | null; pinned?: boolean },
  ): Promise<ChatSession>;
  renameChatSession(
    ctx: ChatHistoryContext,
    sessionId: string,
    title: string,
  ): Promise<ChatSession>;
  softDeleteChatSession(ctx: ChatHistoryContext, sessionId: string): Promise<void>;
  softDeleteChatSessions(ctx: ChatHistoryContext, sessionIds: string[]): Promise<number>;
  syncAuthUser(user: AuthUser): Promise<void>;
  resetForTests(): void | Promise<void>;
}
