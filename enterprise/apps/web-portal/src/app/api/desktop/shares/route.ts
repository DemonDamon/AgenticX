/**
 * ED-068 桌面分享接缝（快照物化路线）：桌面以设备 PAT 把本地会话冻结快照送至
 * 本端点，门户先物化为普通会话，再复用 ED-021 ordinary 冻结分享生成授权。
 * ED-131：可选随附会话工作区文本制品，先行整批校验后在冻结前落制品库
 * （以物化会话为键），pin 枚举据此生成钉子；无制品时 artifactPins 仍空集。
 * toolSummarySource 如实为 missing。cookie 分享链与存储层零改动。
 */
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { ulid } from "ulid";
import { appendChatMessages, createChatSession, softDeleteChatSession } from "../../../../lib/chat-history";
import { chatHistoryBadRequest, chatHistoryServerError } from "../../../../lib/chat-history-http";
import { MAX_MESSAGES_PER_WRITE, sanitizeInboundMessages } from "../../../../lib/chat-message-sanitize";
import { resolveDesktopIdentity, type DesktopIdentity } from "../../../../lib/desktop-auth";
import { desktopRoomUnauthorized } from "../../../../lib/desktop-collab-room-http";
import { parseDesktopShareArtifacts } from "../../../../lib/desktop-share-artifacts";
import { mapDesktopSnapshotMessages } from "../../../../lib/desktop-share-payload";
import {
  FreezeIncompleteError,
  ShareAccessDeniedError,
  ShareNotFoundError,
  ShareValidationError,
  createSessionSharingService,
} from "../../../../lib/chat-history/sharing";

export const dynamic = "force-dynamic";

/** 门户分享服务装配（重型存储依赖在鉴权后懒加载，避免未登录请求触碰 DB 客户端）。 */
async function loadSharingService(identity: DesktopIdentity) {
  const [{ resolveDatabaseConfig, getMaSession, listMaSessionEvents, getAdminUser }, pg, my, artifact] =
    await Promise.all([
      import("@agenticx/iam-core"),
      import("../../../../lib/chat-history/postgresql"),
      import("../../../../lib/chat-history/mysql"),
      import("../../../../lib/deep-research/artifact-store"),
    ]);
  const config = resolveDatabaseConfig();
  let store: (typeof pg)["postgresqlChatHistoryStore"] | (typeof my)["mysqlChatHistoryStore"];
  switch (config.dialect) {
    case "postgresql":
      store = pg.postgresqlChatHistoryStore;
      break;
    case "mysql":
      store = my.mysqlChatHistoryStore;
      break;
    default: {
      const exhaustive: never = config;
      throw new Error(`Unsupported database config: ${JSON.stringify(exhaustive)}`);
    }
  }
  const defaultArtifactStore = artifact.defaultArtifactStore;
  return createSessionSharingService({
    store,
    ordinarySource: {
      readMessages: (ctx, sessionId) => store.getChatSessionMessages(ctx, sessionId),
    },
    hostedSource: {
      async getLastSeq(tenantId, sessionId) {
        const detail = await getMaSession(tenantId, sessionId);
        if (!detail || detail.createdByUserId !== identity.userId) throw new ShareNotFoundError();
        return detail.lastSeq;
      },
      listEvents: (tenantId, sessionId, opts) => listMaSessionEvents(tenantId, sessionId, opts),
    },
    pinResolver: {
      async listExpectedArtifacts(ctx, source) {
        const artifacts = await defaultArtifactStore.listBySession(ctx.tenantId, ctx.userId, source.sessionId);
        return artifacts.map((a) => ({ artifactId: a.id }));
      },
      async resolveArtifactPin(ctx, artifactId) {
        const record = await defaultArtifactStore.get(ctx.tenantId, ctx.userId, artifactId);
        if (!record) return null;
        // 无版本化存储时钉子代次恒 1（ED-082 落地后由其版本字段取代）；完整 SHA256 + 内容副本进快照
        const sha256 = createHash("sha256").update(record.content).digest("hex");
        return { artifactId, version: 1, sha256, content: record.content };
      },
    },
    // 钉子内容副本由服务层优先预览；无副本的历史分享无派生体 → preview-unavailable（绝不回退原件字节）
    previewSource: {
      async getDerivedPreview() {
        return null;
      },
    },
    originalReader: {
      async readOriginalBytes(ownerCtx, pin) {
        const record = await defaultArtifactStore.get(ownerCtx.tenantId, ownerCtx.userId, pin.artifactId);
        return record?.content ?? null;
      },
    },
    validateGrantee: async (tenantId, granteeId) =>
      (await getAdminUser(tenantId, granteeId)) !== null,
    retentionDays: process.env.AGX_SHARE_RETENTION_DAYS,
    auditRetentionDays: process.env.AGX_SHARE_AUDIT_RETENTION_DAYS,
  });
}

function shareErrorResponse(error: unknown) {
  if (
    error instanceof ShareNotFoundError ||
    (error instanceof Error && error.name === "ChatHistoryNotFoundError")
  ) {
    return NextResponse.json({ error: { code: "40401", message: "share not found" } }, { status: 404 });
  }
  if (error instanceof ShareAccessDeniedError) {
    return NextResponse.json({ error: { code: "40301", message: error.message } }, { status: 403 });
  }
  if (error instanceof ShareValidationError) {
    return NextResponse.json({ error: { code: "40001", message: error.message } }, { status: 400 });
  }
  if (error instanceof FreezeIncompleteError) {
    return NextResponse.json({ error: { code: "40901", message: error.message } }, { status: 409 });
  }
  return chatHistoryServerError(error);
}

/** 桌面所有者创建授权：PAT + scope 门 → 受授人同租户校验 → 快照物化 → ordinary 冻结分享。 */
export async function POST(request: Request) {
  const identity = await resolveDesktopIdentity(request);
  if (!identity) return desktopRoomUnauthorized();
  if (!identity.scopes.includes("desktop:managed")) {
    return NextResponse.json({ error: { code: "40301", message: "desktop PAT scope required" } }, { status: 403 });
  }
  const ctx = { tenantId: identity.tenantId, userId: identity.userId };
  let body: Record<string, unknown>;
  try {
    body = ((await request.json()) ?? {}) as Record<string, unknown>;
  } catch {
    return chatHistoryBadRequest("invalid json body");
  }
  // 1) 先校验便宜且可拒的入参（受授人同租户、映射与上限），任一失败不触碰存储建行
  const granteeId = typeof body.granteeId === "string" ? body.granteeId.trim() : "";
  if (!granteeId) return chatHistoryBadRequest("granteeId required");
  if (granteeId === identity.userId) return chatHistoryBadRequest("self grant not allowed");
  if (body.allowDownload !== undefined && typeof body.allowDownload !== "boolean") {
    return chatHistoryBadRequest("allowDownload must be boolean");
  }
  const { getAdminUser } = await import("@agenticx/iam-core");
  if ((await getAdminUser(identity.tenantId, granteeId)) === null) {
    return chatHistoryBadRequest("grantee not in tenant");
  }
  const desktopSourceSessionId =
    typeof body.desktopSourceSessionId === "string" && body.desktopSourceSessionId.trim()
      ? body.desktopSourceSessionId.trim().slice(0, 128)
      : null;
  const titleRaw = typeof body.title === "string" ? body.title.trim() : "";
  const portalTitle = `桌面分享源 · ${titleRaw || desktopSourceSessionId || "未命名会话"}`.slice(0, 200);

  // 快照映射先于建会话执行：校验失败时门户零建行。预生成 ULID 仅作映射占位，
  // sanitizeInboundMessages 写入时以物化会话 id 重盖 session_id。
  let mapped;
  try {
    mapped = mapDesktopSnapshotMessages(ctx, ulid(), body.messages, {});
  } catch (error) {
    return chatHistoryBadRequest(error instanceof Error ? error.message : "invalid messages");
  }
  // 制品同样先于物化整批校验（ED-131）：失败整批 400，门户零建行、零落库。
  let shareArtifacts;
  try {
    shareArtifacts = parseDesktopShareArtifacts(body.artifacts);
  } catch (error) {
    return chatHistoryBadRequest(error instanceof Error ? error.message : "invalid artifacts");
  }

  // 2) 物化：建门户普通会话 -> 按 100 分批清洗写入
  const created = await createChatSession(ctx, { title: portalTitle });
  try {
    for (let i = 0; i < mapped.length; i += MAX_MESSAGES_PER_WRITE) {
      const chunk = sanitizeInboundMessages(created.id, ctx.tenantId, ctx.userId, mapped.slice(i, i + MAX_MESSAGES_PER_WRITE));
      await appendChatMessages(ctx, created.id, chunk);
    }
    // 2b) 制品落库（ED-131）：以物化会话为键写入制品库，pinResolver 随后自然枚举。
    // 写入失败走既有 catch 软删回滚；制品行无删除 API，失败时可能残留孤儿行（仅存储浪费）。
    if (shareArtifacts.length > 0) {
      const { defaultArtifactStore } = await import("../../../../lib/deep-research/artifact-store");
      for (const artifact of shareArtifacts) {
        await defaultArtifactStore.write({
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          sessionId: created.id,
          runId: created.id,
          path: artifact.path,
          title: artifact.title,
          kind: "other",
          mimeType: artifact.mimeType,
          content: artifact.content,
        });
      }
    }
    // 3) 复用既有冻结创建（ordinary 全量读、双摘要复核、按物化会话枚举制品钉子）
    const service = await loadSharingService(identity);
    const record = await service.createShare(ctx, {
      sourceKind: "ordinary",
      sourceSessionId: created.id,
      granteeId,
      allowDownload: body.allowDownload === true,
    });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: {
        shareId: record.id,
        granteeId: record.granteeId,
        allowDownload: record.allowDownload,
        expiresAt: record.expiresAt,
        artifactCount: record.artifactPins.length,
        containsArtifacts: record.artifactPins.length > 0,
        toolSummarySource: record.toolSummarySource,
        sourceSessionId: record.sourceSessionId,
        desktopSourceSessionId,
      },
    });
  } catch (error) {
    // 物化已落库而创建失败：同口径软删物化会话避免幽灵行，再按既有映射出错误
    await softDeleteChatSession(ctx, created.id).catch(() => undefined);
    return shareErrorResponse(error);
  }
}
