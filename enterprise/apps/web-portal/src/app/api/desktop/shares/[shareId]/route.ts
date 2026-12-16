/**
 * ED-068 桌面分享撤销：桌面所有者以设备 PAT 撤销既有授权，复用 ED-021
 * revokeShare 与错误映射（非所有者或不存在统一 404）。不新增读/list 桌面端点。
 */
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { chatHistoryBadRequest, chatHistoryServerError } from "../../../../../lib/chat-history-http";
import { resolveDesktopIdentity, type DesktopIdentity } from "../../../../../lib/desktop-auth";
import { desktopRoomUnauthorized } from "../../../../../lib/desktop-collab-room-http";
import {
  FreezeIncompleteError,
  ShareAccessDeniedError,
  ShareNotFoundError,
  ShareValidationError,
  createSessionSharingService,
} from "../../../../../lib/chat-history/sharing";

export const dynamic = "force-dynamic";

type Params = Promise<{ shareId: string }>;

/** 门户分享服务装配（重型存储依赖在鉴权后懒加载，避免未登录请求触碰 DB 客户端）。 */
async function loadSharingService(identity: DesktopIdentity) {
  const [{ resolveDatabaseConfig, getMaSession, listMaSessionEvents, getAdminUser }, pg, my, artifact] =
    await Promise.all([
      import("@agenticx/iam-core"),
      import("../../../../../lib/chat-history/postgresql"),
      import("../../../../../lib/chat-history/mysql"),
      import("../../../../../lib/deep-research/artifact-store"),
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

/** 所有者撤销：写撤销时间与审计，后续一切读路径拒绝；已下载副本不在回收范围（回执明示）。 */
export async function DELETE(request: Request, segmentData: { params: Params }) {
  const identity = await resolveDesktopIdentity(request);
  if (!identity) return desktopRoomUnauthorized();
  if (!identity.scopes.includes("desktop:managed")) {
    return NextResponse.json({ error: { code: "40301", message: "desktop PAT scope required" } }, { status: 403 });
  }
  const { shareId } = await segmentData.params;
  if (!shareId?.trim()) return chatHistoryBadRequest("missing share id");
  try {
    const service = await loadSharingService(identity);
    const revoked = await service.revokeShare(
      { tenantId: identity.tenantId, userId: identity.userId },
      shareId,
    );
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { ...revoked, downloadedCopiesReclaimable: false },
    });
  } catch (error) {
    return shareErrorResponse(error);
  }
}
