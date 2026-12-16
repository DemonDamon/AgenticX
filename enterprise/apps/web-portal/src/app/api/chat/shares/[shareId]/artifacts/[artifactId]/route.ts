import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import type { AuthContext } from "@agenticx/auth";
import { getSessionFromCookies } from "../../../../../../../lib/session";
import {
  chatHistoryBadRequest,
  chatHistoryServerError,
  chatHistoryUnauthorized,
} from "../../../../../../../lib/chat-history-http";
import {
  FreezeIncompleteError,
  ShareAccessDeniedError,
  ShareNotFoundError,
  ShareValidationError,
  createSessionSharingService,
} from "../../../../../../../lib/chat-history/sharing";

export const dynamic = "force-dynamic";

type Params = Promise<{ shareId: string; artifactId: string }>;

/** 门户分享服务装配（重型存储依赖在鉴权后懒加载，避免未登录请求触碰 DB 客户端）。 */
async function loadSharingService(session: AuthContext) {
  const [{ resolveDatabaseConfig, getMaSession, listMaSessionEvents, getAdminUser }, pg, my, artifact] =
    await Promise.all([
      import("@agenticx/iam-core"),
      import("../../../../../../../lib/chat-history/postgresql"),
      import("../../../../../../../lib/chat-history/mysql"),
      import("../../../../../../../lib/deep-research/artifact-store"),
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
        // 无版本化存储时钉子代次恒 1（ED-082 落地后由其版本字段取代）；完整 SHA256 + 内容副本进快照
        const sha256 = createHash("sha256").update(record.content).digest("hex");
        return { artifactId, version: 1, sha256, content: record.content };
      },
    },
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

/**
 * 受授人产物读路径：两模式先验授权与钉子。
 * 预览只返回绑定钉子版本的派生展示内容（绝不返回原件字节）；原件字节只有下载模式
 * 且 allowDownload 为真时返回。钉子缺失/版本已删明确不可用，绝不取最新版。
 */
export async function GET(request: Request, segmentData: { params: Params }) {
  const session = await getSessionFromCookies();
  if (!session) return chatHistoryUnauthorized();
  const { shareId, artifactId } = await segmentData.params;
  if (!shareId?.trim() || !artifactId?.trim()) return chatHistoryBadRequest("missing share or artifact id");
  const mode = new URL(request.url).searchParams.get("mode") ?? "preview";
  if (mode !== "preview" && mode !== "download") {
    return chatHistoryBadRequest("mode must be preview or download");
  }
  const ctx = { tenantId: session.tenantId, userId: session.userId };
  try {
    const service = await loadSharingService(session);
    if (mode === "download") {
      const result = await service.downloadArtifact(ctx, shareId, artifactId);
      if (result.status !== "ok") {
        return NextResponse.json(
          { error: { code: "40402", message: "artifact-unavailable" } },
          { status: 404 },
        );
      }
      return new NextResponse(result.bytes as unknown as BodyInit, {
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": `attachment; filename="${artifactId}-v${result.version}.bin"`,
          "x-artifact-sha256": result.sha256,
        },
      });
    }
    const result = await service.previewArtifact(ctx, shareId, artifactId);
    if (result.status === "preview-integrity-failed") {
      return NextResponse.json(
        { error: { code: "40902", message: "preview-integrity-failed" } },
        { status: 409 },
      );
    }
    if (result.status !== "ok") {
      return NextResponse.json({ error: { code: "40402", message: result.status } }, { status: 404 });
    }
    return NextResponse.json({ code: "00000", message: "ok", data: { preview: result } });
  } catch (error) {
    return shareErrorResponse(error);
  }
}
