/**
 * ED-021: 授权用户查看完整对话与任务产出（所有者 → 同租户指定受授人，只读可撤销）。
 *
 * 路线（已确认决策 2026-12-15）：仅分享时完整可见对话（提问、助手可见回复、工具状态摘要，
 * 不含内部推理与原始工具参数）及对应产物版本；后续更新须重新分享。默认仅预览，
 * 所有者单独允许后才可下载；撤销阻止后续访问，不收回已下载副本。保留期随租户策略、
 * 默认 90 天可调（参数化，永不硬编码永久保留）；永不默认租户内全员可见（逐份授权制）。
 *
 * 持久化说明：三表（chat_session_shares / chat_session_share_snapshots /
 * chat_session_share_audit_events）的迁移文件已落（PG 0083 / MySQL 0057）并在本地
 * 合成库应用验证；生产应用待发版窗口，未落库的库上 SqlChatHistoryStore 的
 * 分享 SQL 会明确失败，不得以内存结构冒充持久化；本模块的服务层只依赖 ShareStorePort，
 * 单测以同语义内存 fake 与真实 SqlChatHistoryStore（假 SQL 客户端）覆盖。
 *
 * 产物层说明（ED-021 余项 D1，2026-12-16）：钉子条目随快照携带钉子时刻的内容副本
 * （ArtifactPin.content），完整 SHA256 由装配层对记录内容计算、version 无版本化存储时
 * 恒为 1；所有者改写/删除原件后受授人仍读钉住内容。无内容副本的历史分享维持
 * 实时读原件 + 验 SHA 路径，派生预览体仍归 ED-082（无副本时无派生体即 preview-unavailable）。
 * resolveArtifactPin 记录缺失返回 null → artifact-pin-missing 整次终止（枚举非空）。
 */
import { createHash } from "node:crypto";
import type { ChatMessage } from "@agenticx/core-api";
import type { MaSessionEventView } from "@agenticx/iam-core";
import { ulid } from "ulid";
import {
  normalizeThinkTags,
  stripLeakedToolCallMarkup,
  stripModelCitationTags,
  stripPlaceholderCitationMarkers,
} from "@agenticx/feature-chat/src/assistant-content";
import { toPublicMaEventRow, type MaPublicEventRow } from "../ma-public-dto";
import { mapMaPublicRowsToDisplay } from "../ma-transcript-map";
import type {
  ArtifactPin,
  ChatHistoryContext,
  FrozenRow,
  ShareAuditEvent,
  ShareRecord,
  ShareSourceKind,
  ShareStorePort,
  ShareToolSummarySource,
} from "./types";

export type {
  ArtifactPin,
  FrozenRow,
  ShareRecord,
  ShareSourceKind,
  ShareStorePort,
  ShareToolSummarySource,
} from "./types";

/* ---------------- 错误与常量 ---------------- */

export class FreezeIncompleteError extends Error {
  public readonly code: string;
  public constructor(code: string) {
    super(`blocked:freeze-incomplete:${code}`);
    this.name = "FreezeIncompleteError";
    this.code = code;
  }
}

export class ShareNotFoundError extends Error {
  public constructor(message = "share not found") {
    super(message);
    this.name = "ShareNotFoundError";
  }
}

export class ShareAccessDeniedError extends Error {
  public constructor(message = "access denied") {
    super(message);
    this.name = "ShareAccessDeniedError";
  }
}

export class ShareValidationError extends Error {
  public constructor(message = "invalid share request") {
    super(message);
    this.name = "ShareValidationError";
  }
}

/** 默认保留 90 天（用户决策 2026-12-15：随租户策略可调，不得永久）。 */
export const DEFAULT_SHARE_RETENTION_DAYS = 90;
const MAX_SHARE_RETENTION_DAYS = 3650;

/** 租户保留天数归一化：合法正整数（1..3650）透传，其余一律回退默认 90，永不返回永久/null。 */
export function normalizeRetentionDays(value?: number | string | null): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  if (
    typeof parsed === "number" &&
    Number.isInteger(parsed) &&
    parsed >= 1 &&
    parsed <= MAX_SHARE_RETENTION_DAYS
  ) {
    return parsed;
  }
  return DEFAULT_SHARE_RETENTION_DAYS;
}

/** 分享到期后审计留存天数（D5：到期后再留 180 天删除整份，环境变量 AGX_SHARE_AUDIT_RETENTION_DAYS 可调）。 */
export const DEFAULT_SHARE_AUDIT_RETENTION_DAYS = 180;

/** 审计留存天数归一化：同 normalizeRetentionDays 口径（合法正整数 1..3650 透传），非法回退默认 180。 */
export function normalizeAuditRetentionDays(value?: number | string | null): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  if (
    typeof parsed === "number" &&
    Number.isInteger(parsed) &&
    parsed >= 1 &&
    parsed <= MAX_SHARE_RETENTION_DAYS
  ) {
    return parsed;
  }
  return DEFAULT_SHARE_AUDIT_RETENTION_DAYS;
}

/**
 * 未裁定分项：无。D1 钉子内容进快照、D2 删除即失效、D3 再分享拒绝、D4 整份下载开关、
 * D5 审计留存 180 天惰性清理均已裁定落地（2026-12-16 ED-021 余项计划）。
 */
export const SHARE_PENDING_DECISIONS = [] as const;

/* ---------------- 可见正文投影 ---------------- */

const THINK_OPEN_TAG = "<think>";
const THINK_CLOSE_TAG = "</think>";

/**
 * 显式可见正文投影：多段推理整段剔除；未闭合推理自首个未闭合 <think> 起整段丢弃并标记。
 * 禁止复用 parseAssistantContent 的 recoverIncompleteCodeFences 补文路径——代码围栏
 * 未闭合时绝不从推理段取文本补进可见正文。随后剥离泄漏工具标记/引用占位。
 */
export function projectVisibleAssistantText(raw: string): {
  text: string;
  omittedReasoningTail: boolean;
} {
  let text = normalizeThinkTags(raw ?? "");
  let omittedReasoningTail = false;
  for (;;) {
    const lower = text.toLowerCase();
    const openIdx = lower.indexOf(THINK_OPEN_TAG);
    if (openIdx < 0) break;
    const closeIdx = lower.indexOf(THINK_CLOSE_TAG, openIdx + THINK_OPEN_TAG.length);
    if (closeIdx < 0) {
      text = text.slice(0, openIdx);
      omittedReasoningTail = true;
      break;
    }
    text = text.slice(0, openIdx) + text.slice(closeIdx + THINK_CLOSE_TAG.length);
  }
  text = stripPlaceholderCitationMarkers(
    stripModelCitationTags(stripLeakedToolCallMarkup(text)),
  );
  return { text: text.trim(), omittedReasoningTail };
}

/* ---------------- 双来源冻结 ---------------- */

/**
 * 普通门户聊天分支：全量顺序读的 ChatMessage[]。角色白名单仅 user/assistant；
 * tool/system 行不入快照（原始返回文本不入）。结构化 tool_calls 若存在，
 * 在助手行之后按序产出独立 tool 行（仅 toolName+status，丢弃 args/result 预览）；
 * 经 SqlChatHistoryStore 读回的消息无 tool_calls 源（持久化层既定缺口），
 * 如实标记 toolSummarySource="missing"，不编造工具行。
 */
export function freezeOrdinary(messages: readonly ChatMessage[]): {
  rows: FrozenRow[];
  toolSummarySource: ShareToolSummarySource;
} {
  const rows: FrozenRow[] = [];
  let sawToolCalls = false;
  for (const m of messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    if (m.role === "assistant" && m.tool_calls !== undefined) sawToolCalls = true;
    const text =
      m.role === "assistant" ? projectVisibleAssistantText(m.content ?? "").text : (m.content ?? "");
    rows.push({ kind: m.role, refId: m.id, text, createdAt: m.created_at });
    if (m.role === "assistant" && m.tool_calls) {
      for (const t of m.tool_calls) {
        rows.push({ kind: "tool", toolUseId: t.id, toolName: t.tool_name, status: t.status });
      }
    }
  }
  return { rows, toolSummarySource: sawToolCalls ? "present" : "missing" };
}

export interface HostedSessionSource {
  /** 返回冻结水位 lastSeq 快照；会话不存在/非所有者时由适配层抛 ShareNotFoundError，返回 null 亦按不存在处理。 */
  getLastSeq(tenantId: string, sessionId: string): Promise<number | null>;
  listEvents(
    tenantId: string,
    sessionId: string,
    opts: { afterSeq: number; limit: number },
  ): Promise<{ items: MaSessionEventView[]; nextAfterSeq: number | null }>;
}

/**
 * 托管 MA 会话分支（真实页语义）：固定水位后逐页拉齐；每项必经 toPublicMaEventRow
 * 白名单投影（过滤为空不影响游标推进），页游标以原始 nextAfterSeq 推进；
 * 拉齐后以 mapMaPublicRowsToDisplay 同款规则合并跨页工具结果。工具行只有名称、
 * 状态与状态派生摘要，原始输入输出从不进入冻结。
 * 水位同页后来事件：已达水位立即停止（排除）；seq 跳过水位（缺失水位行）→ hosted-short-read。
 */
export async function freezeHosted(
  source: HostedSessionSource,
  tenantId: string,
  sessionId: string,
): Promise<{ rows: FrozenRow[]; freezeLastSeq: number; pageCount: number }> {
  const freezeLastSeq = await source.getLastSeq(tenantId, sessionId);
  if (freezeLastSeq === null) throw new ShareNotFoundError();
  if (freezeLastSeq === 0) return { rows: [], freezeLastSeq: 0, pageCount: 0 };

  const pubRows: MaPublicEventRow[] = [];
  let afterSeq = 0;
  let lastRawSeq = 0;
  let pageCount = 0;
  for (;;) {
    const page = await source.listEvents(tenantId, sessionId, { afterSeq, limit: 500 });
    pageCount += 1;
    let reached = false;
    for (const item of page.items) {
      if (item.seq > freezeLastSeq) {
        if (lastRawSeq < freezeLastSeq) throw new FreezeIncompleteError("hosted-short-read");
        reached = true;
        break;
      }
      lastRawSeq = item.seq;
      const pub = toPublicMaEventRow(item);
      if (pub) pubRows.push(pub);
      if (lastRawSeq === freezeLastSeq) {
        reached = true;
        break;
      }
    }
    if (reached || lastRawSeq === freezeLastSeq) break;
    if (page.nextAfterSeq === null) {
      if (lastRawSeq < freezeLastSeq) throw new FreezeIncompleteError("hosted-short-read");
      break;
    }
    if (page.nextAfterSeq <= afterSeq) throw new FreezeIncompleteError("hosted-pagination-stalled");
    afterSeq = page.nextAfterSeq;
  }

  const rows = mapMaPublicRowsToDisplay(pubRows).map((r): FrozenRow => {
    if (r.kind === "tool") {
      return {
        kind: "tool",
        seq: r.seq,
        toolUseId: r.toolUseId,
        toolName: r.name,
        status: r.status,
        ...(r.resultSummary ? { resultSummary: r.resultSummary } : {}),
      };
    }
    if (r.kind === "status") return { kind: "status", seq: r.seq, text: r.text };
    return { kind: r.kind, refId: String(r.seq), text: r.text };
  });
  return { rows, freezeLastSeq, pageCount };
}

/* ---------------- 完整性摘要 ---------------- */

export function computeRowsDigest(rows: readonly FrozenRow[]): string {
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

export function computeManifestDigest(pins: readonly ArtifactPin[]): string {
  const sorted = [...pins].sort(
    (a, b) =>
      a.artifactId.localeCompare(b.artifactId) || a.version - b.version || a.sha256.localeCompare(b.sha256),
  );
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/* ---------------- 服务层端口 ---------------- */

export interface OrdinarySessionSource {
  readMessages(ctx: ChatHistoryContext, sessionId: string): Promise<ChatMessage[]>;
}

export interface ArtifactPinResolver {
  listExpectedArtifacts(
    ctx: ChatHistoryContext,
    source: { kind: ShareSourceKind; sessionId: string },
  ): Promise<Array<{ artifactId: string }>>;
  resolveArtifactPin(ctx: ChatHistoryContext, artifactId: string): Promise<ArtifactPin | null>;
}

export interface DerivedPreview {
  content: string;
  sourceSha256: string;
  derivedSha256: string;
}

export interface ArtifactPreviewSource {
  getDerivedPreview(pin: ArtifactPin): Promise<DerivedPreview | null>;
}

export interface OriginalArtifactReader {
  readOriginalBytes(
    ownerCtx: ChatHistoryContext,
    pin: ArtifactPin,
  ): Promise<string | Uint8Array | null>;
}

export interface SessionSharingServiceDeps {
  store: ShareStorePort;
  ordinarySource: OrdinarySessionSource;
  hostedSource: HostedSessionSource;
  pinResolver: ArtifactPinResolver;
  previewSource: ArtifactPreviewSource;
  originalReader: OriginalArtifactReader;
  /** 可选同租户校验（如 iam-core getAdminUser(tenantId, granteeId)）；提供且返回 false 时拒绝创建。 */
  validateGrantee?: (tenantId: string, granteeId: string) => Promise<boolean>;
  retentionDays?: number | string;
  /** 分享到期后审计留存天数（AGX_SHARE_AUDIT_RETENTION_DAYS，归一化后传入 store 清理）。 */
  auditRetentionDays?: number | string;
  now?: () => Date;
  createId?: () => string;
}

export type ShareReadDto = ShareRecord & { containsArtifacts: boolean; artifactCount: number };
export type ShareSummaryDto = Omit<ShareRecord, "frozenRows"> & {
  containsArtifacts: boolean;
  artifactCount: number;
};

export type PreviewResult =
  | {
      status: "ok";
      artifactId: string;
      version: number;
      sourceSha256: string;
      derivedSha256: string;
      content: string;
    }
  | { status: "preview-unavailable" | "preview-integrity-failed" | "artifact-unavailable"; artifactId: string };

export type DownloadResult =
  | { status: "ok"; artifactId: string; version: number; sha256: string; bytes: Uint8Array }
  | { status: "artifact-unavailable"; artifactId: string };

export interface SessionSharingService {
  createShare(
    ownerCtx: ChatHistoryContext,
    input: {
      sourceKind: ShareSourceKind;
      sourceSessionId: string;
      granteeId: string;
      allowDownload?: boolean;
    },
  ): Promise<ShareRecord>;
  listSharesForGrantee(ctx: ChatHistoryContext): Promise<ShareSummaryDto[]>;
  readShareForGrantee(ctx: ChatHistoryContext, shareId: string): Promise<ShareReadDto>;
  revokeShare(ownerCtx: ChatHistoryContext, shareId: string): Promise<{ shareId: string; revokedAt: string }>;
  previewArtifact(ctx: ChatHistoryContext, shareId: string, artifactId: string): Promise<PreviewResult>;
  downloadArtifact(ctx: ChatHistoryContext, shareId: string, artifactId: string): Promise<DownloadResult>;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export function createSessionSharingService(deps: SessionSharingServiceDeps): SessionSharingService {
  const nowFn = deps.now ?? (() => new Date());
  const newId = deps.createId ?? (() => ulid());
  const retentionDays = normalizeRetentionDays(deps.retentionDays);
  const auditRetentionDays = normalizeAuditRetentionDays(deps.auditRetentionDays);

  function assertAuthed(ctx: ChatHistoryContext): void {
    if (!ctx?.tenantId?.trim() || !ctx?.userId?.trim()) {
      throw new ShareAccessDeniedError("unauthorized");
    }
  }

  function makeAudit(
    ctx: ChatHistoryContext,
    shareId: string,
    type: ShareAuditEvent["type"],
    at: Date,
  ): ShareAuditEvent {
    return {
      id: newId(),
      tenantId: ctx.tenantId,
      shareId,
      type,
      actorUserId: ctx.userId,
      createdAt: at.toISOString(),
    };
  }

  async function resolvePins(
    ownerCtx: ChatHistoryContext,
    source: { kind: ShareSourceKind; sessionId: string },
  ): Promise<ArtifactPin[]> {
    const expected = await deps.pinResolver.listExpectedArtifacts(ownerCtx, source);
    const pins: ArtifactPin[] = [];
    const seen = new Set<string>();
    for (const { artifactId } of expected) {
      if (!artifactId || seen.has(artifactId)) continue;
      seen.add(artifactId);
      const pin = await deps.pinResolver.resolveArtifactPin(ownerCtx, artifactId);
      if (
        !pin ||
        pin.artifactId !== artifactId ||
        !Number.isInteger(pin.version) ||
        pin.version < 1 ||
        !SHA256_HEX_RE.test(pin.sha256) ||
        (pin.content !== undefined &&
          (typeof pin.content !== "string" || sha256Hex(pin.content) !== pin.sha256.toLowerCase()))
      ) {
        throw new FreezeIncompleteError("artifact-pin-missing");
      }
      pins.push({
        artifactId: pin.artifactId,
        version: pin.version,
        sha256: pin.sha256.toLowerCase(),
        ...(pin.content !== undefined ? { content: pin.content } : {}),
      });
    }
    return pins;
  }

  async function authorizeActiveShare(
    ctx: ChatHistoryContext,
    shareId: string,
  ): Promise<ShareRecord> {
    assertAuthed(ctx);
    const now = nowFn();
    const record = await deps.store.readShareForGrantee(ctx, shareId, now);
    if (
      !record ||
      record.tenantId !== ctx.tenantId ||
      record.granteeId !== ctx.userId ||
      record.revokedAt ||
      Date.parse(record.expiresAt) <= now.getTime()
    ) {
      throw new ShareNotFoundError();
    }
    return record;
  }

  function toSummary(record: ShareRecord): ShareSummaryDto {
    const { frozenRows: _rows, ...rest } = record;
    return {
      ...rest,
      containsArtifacts: record.artifactPins.length > 0,
      artifactCount: record.artifactPins.length,
    };
  }

  return {
    async createShare(ownerCtx, input) {
      assertAuthed(ownerCtx);
      const granteeId = input.granteeId?.trim() ?? "";
      if (!granteeId) throw new ShareValidationError("grantee required");
      if (granteeId === ownerCtx.userId) throw new ShareValidationError("self grant not allowed");
      if (deps.validateGrantee && !(await deps.validateGrantee(ownerCtx.tenantId, granteeId))) {
        throw new ShareValidationError("grantee not in tenant");
      }
      const sourceSessionId = input.sourceSessionId?.trim() ?? "";
      if (!sourceSessionId) throw new ShareValidationError("source session required");

      // 第一步：冻结正文（普通=一次全量读；托管=固定水位拉齐）
      let frozenRows: FrozenRow[];
      let toolSummarySource: ShareToolSummarySource;
      let freezeLastSeq: number | null;
      let pageCount: number;
      if (input.sourceKind === "hosted") {
        const hosted = await freezeHosted(deps.hostedSource, ownerCtx.tenantId, sourceSessionId);
        frozenRows = hosted.rows;
        freezeLastSeq = hosted.freezeLastSeq;
        pageCount = hosted.pageCount;
        toolSummarySource = "present";
      } else {
        const messages = await deps.ordinarySource.readMessages(ownerCtx, sourceSessionId);
        const frozen = freezeOrdinary(messages);
        frozenRows = frozen.rows;
        toolSummarySource = frozen.toolSummarySource;
        freezeLastSeq = null;
        pageCount = 1;
      }
      const pins = await resolvePins(ownerCtx, { kind: input.sourceKind, sessionId: sourceSessionId });
      const rowsDigest = computeRowsDigest(frozenRows);
      const manifestDigest = computeManifestDigest(pins);

      // 第二步：落库前同口径复核重读；任一不一致整次终止且不落库（不写半成品授权）
      if (input.sourceKind === "hosted") {
        const recheck = await freezeHosted(deps.hostedSource, ownerCtx.tenantId, sourceSessionId);
        if (recheck.freezeLastSeq !== freezeLastSeq || computeRowsDigest(recheck.rows) !== rowsDigest) {
          throw new FreezeIncompleteError("freeze-digest-mismatch");
        }
      } else {
        const messages2 = await deps.ordinarySource.readMessages(ownerCtx, sourceSessionId);
        if (computeRowsDigest(freezeOrdinary(messages2).rows) !== rowsDigest) {
          throw new FreezeIncompleteError("freeze-digest-mismatch");
        }
      }
      const pins2 = await resolvePins(ownerCtx, { kind: input.sourceKind, sessionId: sourceSessionId });
      if (computeManifestDigest(pins2) !== manifestDigest) {
        throw new FreezeIncompleteError("freeze-digest-mismatch");
      }

      const now = nowFn();
      const record: ShareRecord = {
        id: newId(),
        tenantId: ownerCtx.tenantId,
        ownerId: ownerCtx.userId,
        granteeId,
        sourceKind: input.sourceKind,
        sourceSessionId,
        allowDownload: input.allowDownload ?? false,
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + retentionDays * 24 * 3600 * 1000).toISOString(),
        revokedAt: null,
        frozenRows,
        artifactPins: pins,
        rowsDigest,
        manifestDigest,
        freezeLastSeq,
        toolSummarySource,
        pageCount,
      };
      await deps.store.createShare(record, makeAudit(ownerCtx, record.id, "created", now));
      return record;
    },

    async listSharesForGrantee(ctx) {
      assertAuthed(ctx);
      const now = nowFn();
      // 惰性清理：到期 + 审计留存期已过的分享先删审计再删分享行；旧 fake 未实现时跳过（不吞错冒充已清理）
      if (typeof deps.store.purgeExpiredShares === "function") {
        await deps.store.purgeExpiredShares(ctx, now, auditRetentionDays);
      }
      const records = await deps.store.listSharesForGrantee(ctx, now);
      return records.map(toSummary);
    },

    async readShareForGrantee(ctx, shareId) {
      const record = await authorizeActiveShare(ctx, shareId);
      await deps.store.appendShareAudit(makeAudit(ctx, record.id, "viewed", nowFn()));
      return {
        ...record,
        containsArtifacts: record.artifactPins.length > 0,
        artifactCount: record.artifactPins.length,
      };
    },

    async revokeShare(ownerCtx, shareId) {
      assertAuthed(ownerCtx);
      const now = nowFn();
      const ok = await deps.store.revokeShare(
        ownerCtx,
        shareId,
        now,
        makeAudit(ownerCtx, shareId, "revoked", now),
      );
      if (!ok) throw new ShareNotFoundError();
      return { shareId, revokedAt: now.toISOString() };
    },

    async previewArtifact(ctx, shareId, artifactId) {
      const record = await authorizeActiveShare(ctx, shareId);
      const pin = record.artifactPins.find((p) => p.artifactId === artifactId);
      if (!pin) return { status: "artifact-unavailable", artifactId };
      // 快照内容副本：派生体即钉子内容本身（文本抽取恒等），以双摘要复核后返回
      if (pin.content !== undefined) {
        const derivedSha256 = sha256Hex(pin.content);
        if (derivedSha256 !== pin.sha256) return { status: "preview-integrity-failed", artifactId };
        await deps.store.appendShareAudit(makeAudit(ctx, record.id, "previewed", nowFn()));
        return {
          status: "ok",
          artifactId,
          version: pin.version,
          sourceSha256: pin.sha256,
          derivedSha256,
          content: pin.content,
        };
      }
      const derived = await deps.previewSource.getDerivedPreview(pin);
      if (!derived) return { status: "preview-unavailable", artifactId };
      if (derived.sourceSha256 !== pin.sha256 || sha256Hex(derived.content) !== derived.derivedSha256) {
        return { status: "preview-integrity-failed", artifactId };
      }
      await deps.store.appendShareAudit(makeAudit(ctx, record.id, "previewed", nowFn()));
      return {
        status: "ok",
        artifactId,
        version: pin.version,
        sourceSha256: pin.sha256,
        derivedSha256: derived.derivedSha256,
        content: derived.content,
      };
    },

    async downloadArtifact(ctx, shareId, artifactId) {
      const record = await authorizeActiveShare(ctx, shareId);
      if (!record.allowDownload) {
        throw new ShareAccessDeniedError("download-not-allowed");
      }
      const pin = record.artifactPins.find((p) => p.artifactId === artifactId);
      if (!pin) return { status: "artifact-unavailable", artifactId };
      // 快照内容副本优先：直接用钉子内容验 SHA，不读实时原件（所有者改/删原件不影响钉住字节）
      let bytes: Uint8Array;
      if (pin.content !== undefined) {
        bytes = new TextEncoder().encode(pin.content);
      } else {
        const raw = await deps.originalReader.readOriginalBytes(
          { tenantId: record.tenantId, userId: record.ownerId },
          pin,
        );
        if (raw == null) return { status: "artifact-unavailable", artifactId };
        bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : raw;
      }
      if (sha256Hex(bytes) !== pin.sha256) return { status: "artifact-unavailable", artifactId };
      await deps.store.appendShareAudit(makeAudit(ctx, record.id, "downloaded", nowFn()));
      return { status: "ok", artifactId, version: pin.version, sha256: pin.sha256, bytes };
    },
  };
}
