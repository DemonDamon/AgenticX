import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@agenticx/core-api";
import { ulid } from "ulid";
import type { MaSessionEventView } from "@agenticx/iam-core";
import { SqlChatHistoryStore, type SqlClient, type SqlResult } from "./sql-store";
import type { ChatHistoryContext, ShareAuditEvent, ShareRecord } from "./types";
import {
  DEFAULT_SHARE_RETENTION_DAYS,
  FreezeIncompleteError,
  SHARE_PENDING_DECISIONS,
  ShareAccessDeniedError,
  ShareNotFoundError,
  ShareValidationError,
  computeManifestDigest,
  computeRowsDigest,
  createSessionSharingService,
  freezeHosted,
  freezeOrdinary,
  normalizeRetentionDays,
  projectVisibleAssistantText,
  type ArtifactPin,
  type ArtifactPinResolver,
  type ArtifactPreviewSource,
  type FrozenRow,
  type HostedSessionSource,
  type OrdinarySessionSource,
  type OriginalArtifactReader,
  type ShareStorePort,
} from "./sharing";

const TENANT = "tenant-a";
const OTHER_TENANT = "tenant-b";
const OWNER = "user-owner";
const GRANTEE = "user-grantee";
const THIRD = "user-third";
const ownerCtx: ChatHistoryContext = { tenantId: TENANT, userId: OWNER };
const granteeCtx: ChatHistoryContext = { tenantId: TENANT, userId: GRANTEE };
const thirdCtx: ChatHistoryContext = { tenantId: TENANT, userId: THIRD };
const T0 = new Date("2026-12-15T00:00:00.000Z");

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

let msgClock = 0;
function chatMsg(role: ChatMessage["role"], content: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  msgClock += 1;
  return {
    id: ulid(),
    session_id: "session-ordinary-1",
    tenant_id: TENANT,
    user_id: OWNER,
    role,
    content,
    created_at: new Date(T0.getTime() + msgClock * 1000).toISOString(),
    ...extra,
  };
}

/* ---------------- in-memory fake share store (mirrors SQL port semantics) ---------------- */

function makeFakeShareStore() {
  const shares = new Map<string, ShareRecord>();
  const audits: ShareAuditEvent[] = [];
  const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const active = (r: ShareRecord, now: Date) =>
    !r.revokedAt && Date.parse(r.expiresAt) > now.getTime();
  const port: ShareStorePort = {
    async createShare(record, audit) {
      shares.set(record.id, clone(record));
      audits.push(clone(audit));
    },
    async readShareForGrantee(ctx, shareId, now) {
      const r = shares.get(shareId);
      if (!r || r.tenantId !== ctx.tenantId || r.granteeId !== ctx.userId || !active(r, now)) {
        return null;
      }
      return clone(r);
    },
    async listSharesForGrantee(ctx, now) {
      return [...shares.values()]
        .filter((r) => r.tenantId === ctx.tenantId && r.granteeId === ctx.userId && active(r, now))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(clone);
    },
    async revokeShare(ctx, shareId, revokedAt, audit) {
      const r = shares.get(shareId);
      if (!r || r.tenantId !== ctx.tenantId || r.ownerId !== ctx.userId || r.revokedAt) return false;
      r.revokedAt = revokedAt.toISOString();
      audits.push(clone(audit));
      return true;
    },
    async appendShareAudit(event) {
      audits.push(clone(event));
    },
  };
  return { shares, audits, port };
}

/* ---------------- fake sources / seams ---------------- */

function makeOrdinarySource(initial: ChatMessage[], opts: { ownerId?: string } = {}) {
  let current = initial;
  let calls = 0;
  const source: OrdinarySessionSource = {
    async readMessages(ctx, sessionId) {
      calls += 1;
      if (opts.ownerId && ctx.userId !== opts.ownerId) throw new ShareNotFoundError();
      if (ctx.tenantId !== TENANT) throw new ShareNotFoundError();
      void sessionId;
      return JSON.parse(JSON.stringify(current)) as ChatMessage[];
    },
  };
  return {
    source,
    calls: () => calls,
    setMessages(next: ChatMessage[]) {
      current = next;
    },
  };
}

function maEvent(seq: number, type: string, event: Record<string, unknown>): MaSessionEventView {
  return {
    id: ulid(),
    sessionId: "ma-session-1",
    seq,
    threadId: null,
    type,
    createdAt: new Date(T0.getTime() + seq * 1000).toISOString(),
    processedAt: null,
    event,
  };
}

function textEvent(seq: number, type: "user.message" | "agent.message", text: string): MaSessionEventView {
  return maEvent(seq, type, { type, content: [{ type: "text", text }] });
}

function makeHostedSource(events: MaSessionEventView[], opts: { waterline: number; pageSize?: number }) {
  let waterline = opts.waterline;
  let calls = 0;
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const source: HostedSessionSource = {
    async getLastSeq() {
      return waterline;
    },
    async listEvents(_tenantId, _sessionId, { afterSeq, limit }) {
      calls += 1;
      const size = Math.min(opts.pageSize ?? limit, limit);
      const items = sorted.filter((e) => e.seq > afterSeq).slice(0, size);
      return {
        items,
        nextAfterSeq: items.length === size && items.length > 0 ? items[items.length - 1]!.seq : null,
      };
    },
  };
  return {
    source,
    calls: () => calls,
    setWaterline(next: number) {
      waterline = next;
    },
  };
}

function makePinResolver(expected: string[], pins: Map<string, ArtifactPin>): ArtifactPinResolver {
  return {
    async listExpectedArtifacts() {
      return expected.map((artifactId) => ({ artifactId }));
    },
    async resolveArtifactPin(_ctx, artifactId) {
      return pins.get(artifactId) ?? null;
    },
  };
}

function makeService(overrides: {
  storePort?: ShareStorePort;
  ordinary?: OrdinarySessionSource;
  hosted?: HostedSessionSource;
  pins?: ArtifactPinResolver;
  preview?: ArtifactPreviewSource;
  reader?: OriginalArtifactReader;
  validateGrantee?: (tenantId: string, granteeId: string) => Promise<boolean>;
  retentionDays?: number;
} = {}) {
  const nowRef = { now: new Date(T0) };
  const service = createSessionSharingService({
    store: overrides.storePort ?? makeFakeShareStore().port,
    ordinarySource:
      overrides.ordinary ??
      makeOrdinarySource([chatMsg("user", "问题"), chatMsg("assistant", "回答")]).source,
    hostedSource: overrides.hosted ?? makeHostedSource([], { waterline: 0 }).source,
    pinResolver: overrides.pins ?? makePinResolver([], new Map()),
    previewSource: overrides.preview ?? { async getDerivedPreview() { return null; } },
    originalReader: overrides.reader ?? { async readOriginalBytes() { return null; } },
    validateGrantee: overrides.validateGrantee,
    retentionDays: overrides.retentionDays,
    now: () => nowRef.now,
    createId: () => ulid(),
  });
  return { service, nowRef };
}

function expectNoForbiddenKeys(rows: FrozenRow[]) {
  const serialized = JSON.stringify(rows);
  for (const secret of [
    "SECRET_ARG",
    "SECRET_RES",
    "MODEL-SECRET",
    "TRACE-SECRET",
    "reasoning-secret",
    "RAW_TOOL_OUTPUT_SECRET",
    "SECRET_CMD",
    "REASONING_CODE_SECRET",
  ]) {
    expect(serialized).not.toContain(secret);
  }
  for (const row of rows) {
    expect(Object.keys(row)).not.toContain("reasoning");
    expect(Object.keys(row)).not.toContain("args_preview");
    expect(Object.keys(row)).not.toContain("result_preview");
    expect(Object.keys(row)).not.toContain("model");
    expect(Object.keys(row)).not.toContain("provider");
    expect(Object.keys(row)).not.toContain("trace_id");
  }
}

/* ---------------- FR-1: freeze projection (AC-1.1 / AC-1.2) ---------------- */

describe("ED-021 session artifact sharing", () => {
  it("freeze strips reasoning and tool params", () => {
    const messages = [
      chatMsg("user", "帮我查电池寿命"),
      chatMsg("assistant", "<think>reasoning-secret internal</think>可见回答第一段", {
        reasoning: "reasoning-secret field",
        model: "MODEL-SECRET",
        provider: "provider-x",
        trace_id: "TRACE-SECRET",
        tool_calls: [
          {
            id: ulid(),
            tool_name: "web_search",
            status: "success",
            args_preview: "SECRET_ARG query",
            result_preview: "SECRET_RES snippet",
          },
        ],
      }),
      chatMsg("tool", "RAW_TOOL_OUTPUT_SECRET", {}),
      chatMsg("system", "system prompt secret"),
    ];
    const { rows, toolSummarySource } = freezeOrdinary(messages);
    expect(toolSummarySource).toBe("present");
    expect(rows.map((r) => r.kind)).toEqual(["user", "assistant", "tool"]);
    const assistant = rows[1]!;
    expect(assistant.kind).toBe("assistant");
    if (assistant.kind === "assistant") expect(assistant.text).toBe("可见回答第一段");
    const tool = rows[2]!;
    expect(tool.kind).toBe("tool");
    if (tool.kind === "tool") {
      expect(tool.toolName).toBe("web_search");
      expect(tool.status).toBe("success");
      expect(Object.keys(tool).sort()).toEqual(["kind", "status", "toolName", "toolUseId"]);
    }
    expectNoForbiddenKeys(rows);
  });

  it("visible projection never imports reasoning", () => {
    // 多段 think 全部剔除，段间可见正文保留
    expect(projectVisibleAssistantText("A<think>r1-secret</think>B<think>r2-secret</think>C")).toEqual({
      text: "ABC",
      omittedReasoningTail: false,
    });
    // 未闭合 think：自起始整段截断并标记，其后文本不入快照
    const unclosed = projectVisibleAssistantText("Hello <think>reasoning-secret tail");
    expect(unclosed.omittedReasoningTail).toBe(true);
    expect(unclosed.text).toBe("Hello");
    // 代码围栏未闭合 + 推理段含补全代码：禁止用推理补文
    const fence = projectVisibleAssistantText(
      "```ts\nconst x = 1;\n<think>```ts\nconst REASONING_CODE_SECRET = 2;\n```</think>done",
    );
    expect(fence.text).toContain("const x = 1;");
    expect(fence.text).toContain("done");
    expect(fence.text).not.toContain("REASONING_CODE_SECRET");
    const fenceUnclosed = projectVisibleAssistantText(
      "```ts\nconst x = 1;\n<think>```ts\nconst REASONING_CODE_SECRET = 2;",
    );
    expect(fenceUnclosed.omittedReasoningTail).toBe(true);
    expect(fenceUnclosed.text).not.toContain("REASONING_CODE_SECRET");
    // 泄漏工具标记整段剥离
    const leaked = projectVisibleAssistantText(
      'Answer <tool_call>{"name":"shell","arguments":{"cmd":"SECRET_CMD"}}</tool_call> end',
    );
    expect(leaked.text).not.toContain("SECRET_CMD");
    expect(leaked.text).toContain("Answer");
    // 冻结对象白名单键集合
    const { rows } = freezeOrdinary([
      chatMsg("assistant", "visible", {
        reasoning: "reasoning-secret",
        tool_calls: [{ id: "t1", tool_name: "calc", status: "success", args_preview: "SECRET_ARG" }],
      }),
    ]);
    for (const row of rows) {
      if (row.kind === "tool") {
        expect(Object.keys(row).sort()).toEqual(["kind", "status", "toolName", "toolUseId"]);
      } else {
        expect(Object.keys(row).sort()).toEqual(["createdAt", "kind", "refId", "text"]);
      }
    }
    expectNoForbiddenKeys(rows);
  });

  /* ---------------- FR-1: hosted freeze (AC-1.4 / AC-1.6 / AC-1.8) ---------------- */

  it("hosted freeze drains pages to fixed lastSeq and chains transcript map", async () => {
    const events = [
      textEvent(1, "user.message", "Q1"),
      maEvent(2, "agent.tool_use", { type: "agent.tool_use", id: "tu1", name: "search" }),
      maEvent(3, "session.status_running", { type: "session.status_running" }),
      textEvent(4, "agent.message", "A1"),
      maEvent(5, "agent.tool_result", {
        type: "agent.tool_result",
        tool_use_id: "tu1",
        is_error: false,
        content: [{ type: "text", text: "RAW_TOOL_OUTPUT_SECRET" }],
      }),
      maEvent(6, "system.ping", { type: "system.ping" }),
      maEvent(7, "agent.custom_tool_use", { type: "agent.custom_tool_use", id: "tu2", name: "calc" }),
      textEvent(8, "agent.message", "A2"),
      textEvent(9, "agent.message", "LATE_AFTER_WATERLINE"),
    ];
    const hosted = makeHostedSource(events, { waterline: 8, pageSize: 3 });
    const result = await freezeHosted(hosted.source, TENANT, "ma-session-1");
    expect(result.freezeLastSeq).toBe(8);
    expect(result.pageCount).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(result.rows)).not.toContain("LATE_AFTER_WATERLINE");
    expectNoForbiddenKeys(result.rows);
    expect(result.rows.map((r) => r.kind)).toEqual(["user", "tool", "status", "assistant", "tool", "assistant"]);
    const merged = result.rows[1]!;
    expect(merged.kind === "tool" && merged.toolName === "search" && merged.status === "done").toBe(true);
    if (merged.kind === "tool") expect(merged.resultSummary).toBe("状态：完成");
    const running = result.rows[4]!;
    expect(running.kind === "tool" && running.toolName === "calc" && running.status === "running").toBe(true);
  });

  it("hosted paging uses real cursor semantics", async () => {
    // 整页过滤后为空仍按原始 nextAfterSeq 推进并拉齐（pageSize=1 逐条）
    const sparse = makeHostedSource(
      [textEvent(1, "user.message", "Q"), maEvent(2, "system.ping", { type: "system.ping" }), textEvent(3, "agent.message", "A")],
      { waterline: 3, pageSize: 1 },
    );
    const drained = await freezeHosted(sparse.source, TENANT, "ma-session-1");
    expect(drained.rows.map((r) => r.kind)).toEqual(["user", "assistant"]);
    // 末页 nextAfterSeq=null 且末 seq 等于水位 → 成功；小于水位 → 短读
    const exact = makeHostedSource([textEvent(1, "user.message", "Q"), textEvent(2, "agent.message", "A")], { waterline: 2 });
    await expect(freezeHosted(exact.source, TENANT, "ma-session-1")).resolves.toMatchObject({ freezeLastSeq: 2 });
    const short = makeHostedSource([textEvent(1, "user.message", "Q")], { waterline: 5 });
    await expect(freezeHosted(short.source, TENANT, "ma-session-1")).rejects.toMatchObject({
      code: "hosted-short-read",
    });
    // 无进展 → 终止
    const stalled: HostedSessionSource = {
      async getLastSeq() {
        return 5;
      },
      async listEvents() {
        return { items: [textEvent(1, "user.message", "Q")], nextAfterSeq: 0 };
      },
    };
    await expect(freezeHosted(stalled, TENANT, "ma-session-1")).rejects.toMatchObject({
      code: "hosted-pagination-stalled",
    });
    // 水位 0 → 不发列表请求
    const zero = makeHostedSource([textEvent(1, "user.message", "Q")], { waterline: 0 });
    const empty = await freezeHosted(zero.source, TENANT, "ma-session-1");
    expect(empty.rows).toEqual([]);
    expect(zero.calls()).toBe(0);
  });

  it("hosted freeze stops at the exact boundary", async () => {
    const events: MaSessionEventView[] = [];
    for (let seq = 1; seq <= 501; seq += 1) {
      events.push(
        seq === 500
          ? maEvent(500, "system.ping", { type: "system.ping" })
          : textEvent(seq, seq % 2 === 1 ? "user.message" : "agent.message", `m${seq}`),
      );
    }
    const hosted = makeHostedSource(events, { waterline: 500 });
    const result = await freezeHosted(hosted.source, TENANT, "ma-session-1");
    expect(hosted.calls()).toBe(1);
    expect(JSON.stringify(result.rows)).not.toContain("m501");
    expect(result.freezeLastSeq).toBe(500);

    const gapped = makeHostedSource(
      [...events.filter((e) => e.seq !== 500 && e.seq !== 501), textEvent(501, "user.message", "m501")],
      { waterline: 500 },
    );
    await expect(freezeHosted(gapped.source, TENANT, "ma-session-1")).rejects.toMatchObject({
      code: "hosted-short-read",
    });
  });

  /* ---------------- FR-1/FR-2/FR-3/FR-4/FR-6 service lifecycle ---------------- */

  it("incomplete freeze aborts without partial grant", async () => {
    // 托管短读终止且不落库
    {
      const fake = makeFakeShareStore();
      const hosted = makeHostedSource([textEvent(1, "user.message", "Q")], { waterline: 9 });
      const { service } = makeService({ storePort: fake.port, hosted: hosted.source });
      await expect(
        service.createShare(ownerCtx, { sourceKind: "hosted", sourceSessionId: "ma-1", granteeId: GRANTEE }),
      ).rejects.toMatchObject({ code: "hosted-short-read" });
      expect(fake.shares.size).toBe(0);
    }
    // 普通来源拉齐期间整表替换（二次读摘要不一致）终止且不落库
    {
      const fake = makeFakeShareStore();
      const a = chatMsg("user", "原问题");
      const b1 = chatMsg("assistant", "原回答");
      const b2 = chatMsg("assistant", "被替换回答");
      b2.id = b1.id;
      const ordinary = makeOrdinarySource([a, b1]);
      const baseRead = ordinary.source.readMessages.bind(ordinary.source);
      let reads = 0;
      ordinary.source.readMessages = async (ctx, id) => {
        reads += 1;
        if (reads === 2) ordinary.setMessages([a, b2]);
        return baseRead(ctx, id);
      };
      const { service } = makeService({ storePort: fake.port, ordinary: ordinary.source });
      await expect(
        service.createShare(ownerCtx, { sourceKind: "ordinary", sourceSessionId: "s-1", granteeId: GRANTEE }),
      ).rejects.toBeInstanceOf(FreezeIncompleteError);
      expect(fake.shares.size).toBe(0);
    }
    // 应有产物钉子无法解析 → 整次终止
    {
      const fake = makeFakeShareStore();
      const { service } = makeService({
        storePort: fake.port,
        pins: makePinResolver(["art-1"], new Map()),
      });
      await expect(
        service.createShare(ownerCtx, { sourceKind: "ordinary", sourceSessionId: "s-1", granteeId: GRANTEE }),
      ).rejects.toMatchObject({ code: "artifact-pin-missing" });
      expect(fake.shares.size).toBe(0);
    }
    // 普通来源工具行无源是 blocked 分项标记，对话冻结照常
    {
      const fake = makeFakeShareStore();
      const { service } = makeService({ storePort: fake.port });
      const record = await service.createShare(ownerCtx, {
        sourceKind: "ordinary",
        sourceSessionId: "s-1",
        granteeId: GRANTEE,
      });
      expect(record.toolSummarySource).toBe("missing");
      expect(record.frozenRows.some((r) => r.kind === "tool")).toBe(false);
      expect(fake.shares.size).toBe(1);
    }
  });

  it("ordered digest catches in-window content and version swaps", async () => {
    // 中间同 id 内容变更（条数与末条不变）→ 复核不一致终止
    {
      const fake = makeFakeShareStore();
      const m1 = chatMsg("user", "q1");
      const m2 = chatMsg("assistant", "a2-original");
      const m3 = chatMsg("assistant", "a3");
      const m2Changed = { ...m2, content: "a2-tampered" };
      const ordinary = makeOrdinarySource([m1, m2, m3]);
      const baseRead = ordinary.source.readMessages.bind(ordinary.source);
      let reads = 0;
      ordinary.source.readMessages = async (ctx, id) => {
        reads += 1;
        if (reads === 2) ordinary.setMessages([m1, m2Changed, m3]);
        return baseRead(ctx, id);
      };
      const { service } = makeService({ storePort: fake.port, ordinary: ordinary.source });
      await expect(
        service.createShare(ownerCtx, { sourceKind: "ordinary", sourceSessionId: "s-1", granteeId: GRANTEE }),
      ).rejects.toMatchObject({ code: "freeze-digest-mismatch" });
      expect(fake.shares.size).toBe(0);
    }
    // 窗口内产物换版 → 清单摘要复核不一致终止
    {
      const fake = makeFakeShareStore();
      const pinV1: ArtifactPin = { artifactId: "art-1", version: 1, sha256: sha256Hex("v1-bytes") };
      const pinV2: ArtifactPin = { artifactId: "art-1", version: 2, sha256: sha256Hex("v2-bytes") };
      let resolveCalls = 0;
      const pins: ArtifactPinResolver = {
        async listExpectedArtifacts() {
          return [{ artifactId: "art-1" }];
        },
        async resolveArtifactPin() {
          resolveCalls += 1;
          return resolveCalls === 1 ? pinV1 : pinV2;
        },
      };
      const { service } = makeService({ storePort: fake.port, pins });
      await expect(
        service.createShare(ownerCtx, { sourceKind: "ordinary", sourceSessionId: "s-1", granteeId: GRANTEE }),
      ).rejects.toMatchObject({ code: "freeze-digest-mismatch" });
      expect(fake.shares.size).toBe(0);
    }
    // 成功冻结的落库摘要可按规范序列化重算
    {
      const fake = makeFakeShareStore();
      const pin: ArtifactPin = { artifactId: "art-9", version: 3, sha256: sha256Hex("bytes-9") };
      const { service } = makeService({
        storePort: fake.port,
        pins: makePinResolver(["art-9"], new Map([["art-9", pin]])),
      });
      const record = await service.createShare(ownerCtx, {
        sourceKind: "ordinary",
        sourceSessionId: "s-1",
        granteeId: GRANTEE,
      });
      expect(record.rowsDigest).toBe(computeRowsDigest(record.frozenRows));
      expect(record.manifestDigest).toBe(computeManifestDigest(record.artifactPins));
    }
  });

  it("grantee must be the record holder", async () => {
    const fake = makeFakeShareStore();
    const { service } = makeService({ storePort: fake.port });
    await expect(
      service.createShare(ownerCtx, { sourceKind: "ordinary", sourceSessionId: "s-1", granteeId: OWNER }),
    ).rejects.toBeInstanceOf(ShareValidationError);
    const { service: strictService } = makeService({
      storePort: makeFakeShareStore().port,
      validateGrantee: async () => false,
    });
    await expect(
      strictService.createShare(ownerCtx, { sourceKind: "ordinary", sourceSessionId: "s-1", granteeId: GRANTEE }),
    ).rejects.toBeInstanceOf(ShareValidationError);

    const record = await service.createShare(ownerCtx, {
      sourceKind: "ordinary",
      sourceSessionId: "s-1",
      granteeId: GRANTEE,
    });
    await expect(service.readShareForGrantee(thirdCtx, record.id)).rejects.toBeInstanceOf(ShareNotFoundError);
    await expect(
      service.readShareForGrantee({ tenantId: OTHER_TENANT, userId: GRANTEE }, record.id),
    ).rejects.toBeInstanceOf(ShareNotFoundError);
    await expect(service.listSharesForGrantee(thirdCtx)).resolves.toEqual([]);
    await expect(service.readShareForGrantee(granteeCtx, record.id)).resolves.toMatchObject({ id: record.id });
  });

  it("artifact pin version and download gate", async () => {
    const pin: ArtifactPin = { artifactId: "art-1", version: 1, sha256: sha256Hex("v1-original-bytes") };
    const versioned = new Map<string, string>([["art-1@1", "v1-original-bytes"]]);
    const reader: OriginalArtifactReader = {
      async readOriginalBytes(_ctx, p) {
        return versioned.get(`${p.artifactId}@${p.version}`) ?? null;
      },
    };
    const preview: ArtifactPreviewSource = {
      async getDerivedPreview(p) {
        const original = versioned.get(`${p.artifactId}@${p.version}`);
        if (original == null) return null;
        const content = `derived-of:${original}`;
        return { content, sourceSha256: p.sha256, derivedSha256: sha256Hex(content) };
      },
    };
    const pins = () => makePinResolver(["art-1"], new Map([["art-1", pin]]));

    const fakeA = makeFakeShareStore();
    const { service: gated } = makeService({ storePort: fakeA.port, pins: pins(), reader, preview });
    const closed = await gated.createShare(ownerCtx, {
      sourceKind: "ordinary",
      sourceSessionId: "s-1",
      granteeId: GRANTEE,
      allowDownload: false,
    });
    await expect(gated.downloadArtifact(granteeCtx, closed.id, "art-1")).rejects.toBeInstanceOf(
      ShareAccessDeniedError,
    );

    const fakeB = makeFakeShareStore();
    const { service } = makeService({ storePort: fakeB.port, pins: pins(), reader, preview });
    const record = await service.createShare(ownerCtx, {
      sourceKind: "ordinary",
      sourceSessionId: "s-1",
      granteeId: GRANTEE,
      allowDownload: true,
    });
    const downloaded = await service.downloadArtifact(granteeCtx, record.id, "art-1");
    expect(downloaded.status).toBe("ok");
    if (downloaded.status === "ok") {
      expect(new TextDecoder().decode(downloaded.bytes)).toBe("v1-original-bytes");
      expect(downloaded.sha256).toBe(pin.sha256);
      expect(downloaded.version).toBe(1);
    }
    // ED-020 产生新版本并删除旧版：旧分享预览/下载均不可用，绝不返回新版字节
    versioned.delete("art-1@1");
    versioned.set("art-1@2", "v2-original-bytes");
    const afterDelete = await service.downloadArtifact(granteeCtx, record.id, "art-1");
    expect(afterDelete.status).toBe("artifact-unavailable");
    expect(JSON.stringify(afterDelete)).not.toContain("v2-original-bytes");
    const previewAfter = await service.previewArtifact(granteeCtx, record.id, "art-1");
    // 删版后无派生体可用（display 面按钉子版本取数，取不到即 preview-unavailable，绝不回退原件/新版）
    expect(previewAfter.status).toBe("preview-unavailable");
  });

  it("preview returns derived content not original bytes", async () => {
    const pin: ArtifactPin = { artifactId: "art-1", version: 1, sha256: sha256Hex("ORIGINAL-BYTES-MARKER") };
    const derivedContent = "派生文本抽取内容";
    const goodPreview: ArtifactPreviewSource = {
      async getDerivedPreview() {
        return {
          content: derivedContent,
          sourceSha256: pin.sha256,
          derivedSha256: sha256Hex(derivedContent),
        };
      },
    };
    const fake = makeFakeShareStore();
    const { service } = makeService({
      storePort: fake.port,
      pins: makePinResolver(["art-1"], new Map([["art-1", pin]])),
      preview: goodPreview,
    });
    const record = await service.createShare(ownerCtx, {
      sourceKind: "ordinary",
      sourceSessionId: "s-1",
      granteeId: GRANTEE,
    });
    const result = await service.previewArtifact(granteeCtx, record.id, "art-1");
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.content).toBe(derivedContent);
      expect(result.sourceSha256).toBe(pin.sha256);
      expect(result.derivedSha256).toBe(sha256Hex(derivedContent));
      expect(result.derivedSha256).not.toBe(pin.sha256);
    }
    expect(JSON.stringify(result)).not.toContain("ORIGINAL-BYTES-MARKER");
    expect(Object.keys(result)).not.toContain("url");
    expect(Object.keys(result)).not.toContain("redirect");

    // 篡改派生体摘要 → 核对失败
    const tampered: ArtifactPreviewSource = {
      async getDerivedPreview() {
        return { content: derivedContent, sourceSha256: pin.sha256, derivedSha256: sha256Hex("tampered") };
      },
    };
    const { service: tamperedService } = makeService({
      storePort: fake.port,
      pins: makePinResolver(["art-1"], new Map([["art-1", pin]])),
      preview: tampered,
    });
    const tamperedResult = await tamperedService.previewArtifact(granteeCtx, record.id, "art-1");
    expect(tamperedResult.status).toBe("preview-integrity-failed");

    // 无派生体 → preview-unavailable，且不回退原件
    const { service: missingService } = makeService({
      storePort: fake.port,
      preview: { async getDerivedPreview() { return null; } },
    });
    const missing = await missingService.previewArtifact(granteeCtx, record.id, "art-1");
    expect(missing.status).toBe("preview-unavailable");
    expect(JSON.stringify(missing)).not.toContain("ORIGINAL-BYTES-MARKER");
  });

  it("revoke blocks subsequent reads", async () => {
    const pin: ArtifactPin = { artifactId: "art-1", version: 1, sha256: sha256Hex("bytes-v1") };
    const fake = makeFakeShareStore();
    const { service } = makeService({
      storePort: fake.port,
      pins: makePinResolver(["art-1"], new Map([["art-1", pin]])),
      reader: { async readOriginalBytes() { return "bytes-v1"; } },
      preview: {
        async getDerivedPreview(p) {
          return { content: "derived", sourceSha256: p.sha256, derivedSha256: sha256Hex("derived") };
        },
      },
    });
    const record = await service.createShare(ownerCtx, {
      sourceKind: "ordinary",
      sourceSessionId: "s-1",
      granteeId: GRANTEE,
      allowDownload: true,
    });
    await expect(service.listSharesForGrantee(granteeCtx)).resolves.toHaveLength(1);
    await expect(service.readShareForGrantee(granteeCtx, record.id)).resolves.toMatchObject({ id: record.id });
    await expect(service.previewArtifact(granteeCtx, record.id, "art-1")).resolves.toMatchObject({ status: "ok" });
    await expect(service.downloadArtifact(granteeCtx, record.id, "art-1")).resolves.toMatchObject({ status: "ok" });

    await service.revokeShare(ownerCtx, record.id);
    await expect(service.listSharesForGrantee(granteeCtx)).resolves.toEqual([]);
    await expect(service.readShareForGrantee(granteeCtx, record.id)).rejects.toBeInstanceOf(ShareNotFoundError);
    await expect(service.previewArtifact(granteeCtx, record.id, "art-1")).rejects.toBeInstanceOf(ShareNotFoundError);
    await expect(service.downloadArtifact(granteeCtx, record.id, "art-1")).rejects.toBeInstanceOf(ShareNotFoundError);
    expect(fake.audits.map((a) => a.type)).toContain("revoked");
  });

  it("conversation only share labelled", async () => {
    const fake = makeFakeShareStore();
    const { service } = makeService({ storePort: fake.port });
    const record = await service.createShare(ownerCtx, {
      sourceKind: "ordinary",
      sourceSessionId: "s-1",
      granteeId: GRANTEE,
    });
    expect(record.artifactPins).toEqual([]);
    const dto = await service.readShareForGrantee(granteeCtx, record.id);
    expect(dto.containsArtifacts).toBe(false);
    expect(dto.artifactCount).toBe(0);
    const listed = await service.listSharesForGrantee(granteeCtx);
    expect(listed[0]).toMatchObject({ containsArtifacts: false, artifactCount: 0 });
    expect(listed[0]).not.toHaveProperty("frozenRows");
  });

  it("retention defaults to 90 days and follows tenant policy override", async () => {
    expect(DEFAULT_SHARE_RETENTION_DAYS).toBe(90);
    expect(normalizeRetentionDays(undefined)).toBe(90);
    expect(normalizeRetentionDays(30)).toBe(30);
    expect(normalizeRetentionDays(0)).toBe(90);
    expect(normalizeRetentionDays(-5)).toBe(90);
    const fake = makeFakeShareStore();
    const { service, nowRef } = makeService({ storePort: fake.port, retentionDays: 45 });
    const record = await service.createShare(ownerCtx, {
      sourceKind: "ordinary",
      sourceSessionId: "s-1",
      granteeId: GRANTEE,
    });
    expect(record.expiresAt).not.toBeNull();
    expect(Date.parse(record.expiresAt) - Date.parse(record.createdAt)).toBe(45 * 24 * 3600 * 1000);
    nowRef.now = new Date(Date.parse(record.expiresAt) + 1000);
    await expect(service.readShareForGrantee(granteeCtx, record.id)).rejects.toBeInstanceOf(ShareNotFoundError);
    await expect(service.listSharesForGrantee(granteeCtx)).resolves.toEqual([]);
  });

  it("audit events and undecided items segmented", async () => {
    const pin: ArtifactPin = { artifactId: "art-1", version: 1, sha256: sha256Hex("bytes-v1") };
    const fake = makeFakeShareStore();
    const { service } = makeService({
      storePort: fake.port,
      pins: makePinResolver(["art-1"], new Map([["art-1", pin]])),
      reader: { async readOriginalBytes() { return "bytes-v1"; } },
      preview: {
        async getDerivedPreview(p) {
          return { content: "derived", sourceSha256: p.sha256, derivedSha256: sha256Hex("derived") };
        },
      },
    });
    const record = await service.createShare(ownerCtx, {
      sourceKind: "ordinary",
      sourceSessionId: "s-1",
      granteeId: GRANTEE,
      allowDownload: true,
    });
    await service.readShareForGrantee(granteeCtx, record.id);
    await service.previewArtifact(granteeCtx, record.id, "art-1");
    await service.downloadArtifact(granteeCtx, record.id, "art-1");
    await service.revokeShare(ownerCtx, record.id);
    const byType = new Map(fake.audits.map((a) => [a.type, a]));
    for (const type of ["created", "viewed", "previewed", "downloaded", "revoked"] as const) {
      expect(byType.has(type), type).toBe(true);
    }
    expect(byType.get("created")?.actorUserId).toBe(OWNER);
    expect(byType.get("viewed")?.actorUserId).toBe(GRANTEE);
    expect(byType.get("revoked")?.actorUserId).toBe(OWNER);
    // ACL 审计只存标识/能力/时间，不存正文副本
    expect(JSON.stringify(fake.audits)).not.toContain("回答");
    // 待决项分段报告：未裁定不冒充通过
    expect(SHARE_PENDING_DECISIONS).toContain("T1-audit-retention");
    expect(SHARE_PENDING_DECISIONS).toContain("T2-delete-semantics");
    expect(SHARE_PENDING_DECISIONS).toContain("T4-reshare-form");
    expect(SHARE_PENDING_DECISIONS).toContain("T5-download-granularity");
  });

  it("share entry points require auth and real grant", async () => {
    const fake = makeFakeShareStore();
    const { service } = makeService({ storePort: fake.port });
    await expect(
      service.createShare(
        { tenantId: "", userId: "" },
        { sourceKind: "ordinary", sourceSessionId: "s-1", granteeId: GRANTEE },
      ),
    ).rejects.toBeInstanceOf(ShareAccessDeniedError);
    const record = await service.createShare(ownerCtx, {
      sourceKind: "ordinary",
      sourceSessionId: "s-1",
      granteeId: GRANTEE,
    });
    expect(fake.shares.has(record.id)).toBe(true);
    expect(fake.audits.some((a) => a.type === "created")).toBe(true);

    const machiSource = readFileSync(new URL("../../components/MachiChatView.tsx", import.meta.url), "utf8");
    expect(machiSource).not.toContain("?share=");
    expect(machiSource).toContain("/shares");

    vi.resetModules();
    vi.doMock("../session", () => ({ getSessionFromCookies: async () => null }));
    try {
      const route = await import("../../app/api/chat/sessions/[sessionId]/shares/route");
      const res = await route.POST(
        new Request("http://localhost/api/chat/sessions/x/shares", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ granteeId: GRANTEE }),
        }),
        { params: Promise.resolve({ sessionId: "01J00000000000000000000009" }) },
      );
      expect(res.status).toBe(401);
    } finally {
      vi.doUnmock("../session");
      vi.resetModules();
    }
  });
});

/* ---------------- store-backed: frozen snapshot vs replaceAll (AC-1.1 / AC-1.3 / AC-2.1) ---------------- */

type Row = Record<string, unknown>;

function createFakeSqlClient(): SqlClient & { sessions: Map<string, Row>; messages: Map<string, Row> } {
  const sessions = new Map<string, Row>();
  const messages = new Map<string, Row>();
  const shares = new Map<string, Row>();
  const snapshots = new Map<string, Row>();
  const shareAudits: Row[] = [];

  const client: SqlClient & { sessions: Map<string, Row>; messages: Map<string, Row> } = {
    sessions,
    messages,
    async query(statement: string, params: unknown[] = []): Promise<SqlResult> {
      const sql = statement.replace(/\s+/g, " ").trim().toLowerCase();
      void shares;
      void snapshots;
      void shareAudits;

      if (sql.includes("from chat_sessions s") && sql.includes("where s.tenant_id")) {
        const [tenant, user] = params;
        const rows = [...sessions.values()].filter(
          (r) => r.tenant_id === tenant && r.user_id === user && r.deleted_at == null && Number(r.message_count ?? 0) > 0,
        );
        return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
      }
      if (sql.startsWith("select * from chat_sessions")) {
        const [id, tenant, user] = params;
        const row = sessions.get(String(id));
        if (row && row.tenant_id === tenant && row.user_id === user && row.deleted_at == null) {
          return { rows: [{ ...row }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("to_regclass('chat_message_feedback')")) {
        return { rows: [{ present: false }], rowCount: 1 };
      }
      if (sql.includes("from information_schema.tables")) {
        return { rows: [{ present: 0 }], rowCount: 1 };
      }
      if (sql.startsWith("select id, metadata from chat_messages")) {
        const [session, tenant, user] = params;
        const rows = [...messages.values()]
          .filter((r) => r.session_id === session && r.tenant_id === tenant && r.user_id === user)
          .map((r) => ({ id: r.id, metadata: r.metadata }));
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith("select * from chat_messages where session_id")) {
        const [session, tenant, user] = params;
        const rows = [...messages.values()]
          .filter((r) => r.session_id === session && r.tenant_id === tenant && r.user_id === user)
          .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
        return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
      }
      if (sql.startsWith("select * from chat_messages")) {
        const row = messages.get(String(params[0]));
        return row ? { rows: [{ ...row }], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (sql.startsWith("insert into chat_messages")) {
        for (let i = 0; i + 10 < params.length; i += 11) {
          messages.set(String(params[i]), {
            id: params[i],
            session_id: params[i + 1],
            tenant_id: params[i + 2],
            user_id: params[i + 3],
            role: params[i + 4],
            content: params[i + 5],
            model: params[i + 6],
            status: params[i + 7],
            metadata: params[i + 8],
            created_at: params[i + 9],
            updated_at: params[i + 10],
          });
        }
        return { rows: [], rowCount: params.length / 11 };
      }
      if (sql.startsWith("delete from chat_messages")) {
        const [session, tenant, user] = params;
        let removed = 0;
        for (const [id, row] of [...messages.entries()]) {
          if (row.session_id === session && row.tenant_id === tenant && row.user_id === user) {
            messages.delete(id);
            removed += 1;
          }
        }
        return { rows: [], rowCount: removed };
      }
      if (sql.includes("count(*)")) {
        const [session, tenant, user] = params;
        const rows = [...messages.values()].filter(
          (r) => r.session_id === session && r.tenant_id === tenant && r.user_id === user,
        );
        const last = rows.reduce<unknown>((acc, r) => (acc == null || String(r.created_at) > String(acc) ? r.created_at : acc), null);
        return { rows: [{ message_count: rows.length, last_message_at: last }], rowCount: 1 };
      }
      if (sql.startsWith("update chat_sessions")) {
        const row = sessions.get(String(params[4]));
        if (!row) return { rows: [], rowCount: 0 };
        row.title = params[0];
        row.message_count = params[1];
        row.last_message_at = params[2];
        row.updated_at = params[3];
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("insert into chat_session_shares")) {
        shares.set(String(params[0]), {
          id: params[0],
          tenant_id: params[1],
          owner_id: params[2],
          grantee_id: params[3],
          source_kind: params[4],
          source_session_id: params[5],
          allow_download: params[6],
          created_at: params[7],
          expires_at: params[8],
          revoked_at: params[9],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("insert into chat_session_share_snapshots")) {
        snapshots.set(String(params[0]), {
          share_id: params[0],
          frozen_rows: params[1],
          artifact_pins: params[2],
          rows_digest: params[3],
          manifest_digest: params[4],
          freeze_last_seq: params[5],
          tool_summary_source: params[6],
          page_count: params[7],
          created_at: params[8],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("insert into chat_session_share_audit_events")) {
        shareAudits.push({
          id: params[0],
          tenant_id: params[1],
          share_id: params[2],
          event_type: params[3],
          actor_user_id: params[4],
          created_at: params[5],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("from chat_session_shares") && sql.startsWith("select")) {
        const byId = sql.includes("where id =");
        const rows = [...shares.values()].filter((r) => {
          if (byId) {
            return r.id === params[0] && r.tenant_id === params[1] && r.grantee_id === params[2];
          }
          return r.tenant_id === params[0] && r.grantee_id === params[1];
        });
        return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
      }
      if (sql.startsWith("select") && sql.includes("from chat_session_share_snapshots")) {
        const snap = snapshots.get(String(params[0]));
        return snap ? { rows: [{ ...snap }], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (sql.startsWith("update chat_session_shares")) {
        const row = shares.get(String(params[1]));
        if (!row || row.tenant_id !== params[2] || row.owner_id !== params[3] || row.revoked_at != null) {
          return { rows: [], rowCount: 0 };
        }
        row.revoked_at = params[0];
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`unhandled sql in fake client: ${statement}`);
    },
    async transaction(callback) {
      return callback(client);
    },
    close() {},
  };
  return client;
}

const STORE_TENANT = "01J00000000000000000000001";
const STORE_OWNER = "01J00000000000000000000002";
const STORE_GRANTEE = "01J00000000000000000000003";

describe.each(["postgresql", "mysql"] as const)("store-backed ordinary freeze (%s)", (dialect) => {
  const ctx = { tenantId: STORE_TENANT, userId: STORE_OWNER };
  const granteeCtx = { tenantId: STORE_TENANT, userId: STORE_GRANTEE };

  function seedStore() {
    const client = createFakeSqlClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const sessionId = ulid();
    const now = new Date(T0);
    client.sessions.set(sessionId, {
      id: sessionId,
      tenant_id: STORE_TENANT,
      user_id: STORE_OWNER,
      title: "电池讨论",
      active_model: null,
      message_count: 0,
      last_message_at: null,
      deleted_at: null,
      created_at: now,
      updated_at: now,
    });
    return { client, store, sessionId };
  }

  function seedMessage(sessionId: string, role: ChatMessage["role"], content: string, offsetSec: number): ChatMessage {
    return {
      id: ulid(),
      session_id: sessionId,
      tenant_id: STORE_TENANT,
      user_id: STORE_OWNER,
      role,
      content,
      created_at: new Date(T0.getTime() + offsetSec * 1000).toISOString(),
    };
  }

  it("frozen snapshot survives replaceAll", async () => {
    const { store, sessionId } = seedStore();
    const q = seedMessage(sessionId, "user", "比较电池寿命", 1);
    const a = seedMessage(sessionId, "assistant", "原回答正文", 2);
    await store.appendChatMessages(ctx, sessionId, [q, a]);

    const { service } = makeService({
      storePort: store,
      ordinary: { async readMessages(c, id) { return store.getChatSessionMessages(c, id); } },
    });
    const record = await service.createShare(ctx, {
      sourceKind: "ordinary",
      sourceSessionId: sessionId,
      granteeId: STORE_GRANTEE,
    });

    const rewritten = seedMessage(sessionId, "assistant", "替换后的回答", 2);
    rewritten.id = a.id;
    rewritten.created_at = a.created_at;
    await store.replaceAllChatSessionMessages(ctx, sessionId, [{ ...q }, rewritten]);

    const dto = await service.readShareForGrantee(granteeCtx, record.id);
    const assistantRow = dto.frozenRows.find((r) => r.kind === "assistant");
    expect(assistantRow?.kind === "assistant" && assistantRow.text).toBe("原回答正文");
    // 所有者本人历史不变：仍能看到原会话（替换后正文），分享读取走独立冻结副本
    const owned = await store.listChatSessions(ctx);
    expect(owned.map((s) => s.id)).toContain(sessionId);
    await expect(store.getChatSessionMessages(granteeCtx, sessionId)).rejects.toThrow();
  });

  it("ordinary source tool summaries absent not invented", async () => {
    const { store, sessionId } = seedStore();
    const q = seedMessage(sessionId, "user", "问题", 1);
    const a = seedMessage(sessionId, "assistant", "<think>内部推理被投影剔除</think>可见正文", 2);
    await store.appendChatMessages(ctx, sessionId, [q, a]);
    const roundTripped = await store.getChatSessionMessages(ctx, sessionId);
    expect(roundTripped.find((m) => m.role === "assistant")?.tool_calls).toBeUndefined();
    const frozen = freezeOrdinary(roundTripped);
    expect(frozen.toolSummarySource).toBe("missing");
    expect(frozen.rows.some((r) => r.kind === "tool")).toBe(false);
    const assistantRow = frozen.rows.find((r) => r.kind === "assistant");
    expect(assistantRow?.kind === "assistant" && assistantRow.text).toBe("可见正文");
  });

  it("grantee view is read only and owner history unchanged", async () => {
    const { store, sessionId } = seedStore();
    const q = seedMessage(sessionId, "user", "问题", 1);
    const a = seedMessage(sessionId, "assistant", "回答", 2);
    await store.appendChatMessages(ctx, sessionId, [q, a]);
    const before = await store.listChatSessions(ctx);

    const { service } = makeService({
      storePort: store,
      ordinary: { async readMessages(c, id) { return store.getChatSessionMessages(c, id); } },
    });
    const record = await service.createShare(ctx, {
      sourceKind: "ordinary",
      sourceSessionId: sessionId,
      granteeId: STORE_GRANTEE,
    });
    const dto = await service.readShareForGrantee(granteeCtx, record.id);
    expect(dto.frozenRows.length).toBeGreaterThan(0);
    // 只读 DTO 无写回调面：纯 JSON 数据，无函数值
    expect(Object.values(dto).some((v) => typeof v === "function")).toBe(false);
    const after = await store.listChatSessions(ctx);
    expect(after.map((s) => s.id)).toEqual(before.map((s) => s.id));
    // 受授人：本人历史列表为空（分享不混入），直读原会话被拒
    await expect(store.listChatSessions(granteeCtx)).resolves.toEqual([]);
    await expect(store.getChatSessionMessages(granteeCtx, sessionId)).rejects.toThrow();
  });
});
