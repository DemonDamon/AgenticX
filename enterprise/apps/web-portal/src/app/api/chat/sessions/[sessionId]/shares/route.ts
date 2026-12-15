import { NextResponse } from "next/server";
import type { AuthContext } from "@agenticx/auth";
import { getSessionFromCookies } from "../../../../../../lib/session";
import {
  chatHistoryBadRequest,
  chatHistoryServerError,
  chatHistoryUnauthorized,
} from "../../../../../../lib/chat-history-http";
import {
  FreezeIncompleteError,
  ShareAccessDeniedError,
  ShareNotFoundError,
  ShareValidationError,
  createSessionSharingService,
} from "../../../../../../lib/chat-history/sharing";

export const dynamic = "force-dynamic";

type Params = Promise<{ sessionId: string }>;

/** 门户分享服务装配（重型存储依赖在鉴权后懒加载，避免未登录请求触碰 DB 客户端）。 */
async function loadSharingService(session: AuthContext) {
  const [{ resolveDatabaseConfig, getMaSession, listMaSessionEvents, getAdminUser }, pg, my, artifact] =
    await Promise.all([
      import("@agenticx/iam-core"),
      import("../../../../../../lib/chat-history/postgresql"),
      import("../../../../../../lib/chat-history/mysql"),
      import("../../../../../../lib/deep-research/artifact-store"),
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
        if (!detail || detail.createdByUserId !== session.userId) throw new ShareNotFoundError();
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
        // ED-082 版本/完整 SHA 字段落库前如实不可解析 → artifact-pin-missing（不自造身份）
        const fields = record as unknown as { version?: unknown; sha256?: unknown };
        if (typeof fields.version !== "number" || typeof fields.sha256 !== "string") return null;
        return { artifactId, version: fields.version, sha256: fields.sha256 };
      },
    },
    // ED-082 派生预览面未裁定：无派生体 → preview-unavailable（blocked 分项，绝不回退原件字节）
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

/** 所有者创建授权：校验会话归属、受授人同租户、写入冻结快照与钉子、记录审计。 */
export async function POST(request: Request, segmentData: { params: Params }) {
  const session = await getSessionFromCookies();
  if (!session) return chatHistoryUnauthorized();
  const { sessionId } = await segmentData.params;
  if (!sessionId?.trim()) return chatHistoryBadRequest("missing session id");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return chatHistoryBadRequest("invalid json body");
  }
  const input = (body ?? {}) as { granteeId?: unknown; allowDownload?: unknown; sourceKind?: unknown };
  if (typeof input.granteeId !== "string" || !input.granteeId.trim()) {
    return chatHistoryBadRequest("granteeId required");
  }
  if (input.allowDownload !== undefined && typeof input.allowDownload !== "boolean") {
    return chatHistoryBadRequest("allowDownload must be boolean");
  }
  const sourceKind = input.sourceKind === "hosted" ? "hosted" : "ordinary";

  try {
    const service = await loadSharingService(session);
    const record = await service.createShare(
      { tenantId: session.tenantId, userId: session.userId },
      {
        sourceKind,
        sourceSessionId: sessionId,
        granteeId: input.granteeId,
        allowDownload: input.allowDownload ?? false,
      },
    );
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
      },
    });
  } catch (error) {
    return shareErrorResponse(error);
  }
}
