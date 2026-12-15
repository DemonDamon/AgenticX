import { NextResponse } from "next/server";
import {
  archiveMaSession,
  getMaSession,
  listMaWorkItems,
  setMaSessionFavorite,
  updateMaSessionTitle,
  type MaSessionDetail,
} from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../../lib/admin-auth";
import {
  ULID_RE,
  MaConsoleRequestError,
  loadAgentNames,
  loadUserBriefs,
  maSessionErrorResponse,
  sessionNotFoundResponse,
  toPublicDetail,
} from "../shared";

export const dynamic = "force-dynamic";

const RUNNING_ARCHIVE_MESSAGE = "会话运行中，无法归档";

export async function GET(_request: Request, context: { params: Promise<{ sessionId: string }> }) {
  const guard = await requireAdminScope(["audit:read:all"]);
  if (!guard.ok) return guard.response;
  try {
    const { sessionId } = await context.params;
    if (!ULID_RE.test(sessionId)) return sessionNotFoundResponse();
    const tenantId = guard.session.tenantId;
    const session = await getMaSession(tenantId, sessionId);
    if (!session) return sessionNotFoundResponse();
    const workItems = await listMaWorkItems(tenantId, sessionId);
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { session: await loadPublicDetail(tenantId, session), workItems },
    });
  } catch (error) {
    return maSessionErrorResponse(error);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ sessionId: string }> }) {
  const guard = await requireAdminScope(["audit:read:all"]);
  if (!guard.ok) return guard.response;
  try {
    const { sessionId } = await context.params;
    if (!ULID_RE.test(sessionId)) return sessionNotFoundResponse();
    const patch = await readPatch(request);
    const tenantId = guard.session.tenantId;
    const session =
      patch.kind === "title"
        ? await updateMaSessionTitle(tenantId, sessionId, patch.title)
        : await setMaSessionFavorite(tenantId, sessionId, patch.favorite);
    if (!session) return sessionNotFoundResponse();
    return NextResponse.json({ code: "00000", message: "ok", data: await loadPublicDetail(tenantId, session) });
  } catch (error) {
    return maSessionErrorResponse(error);
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ sessionId: string }> }) {
  const guard = await requireAdminScope(["audit:read:all"]);
  if (!guard.ok) return guard.response;
  try {
    const { sessionId } = await context.params;
    if (!ULID_RE.test(sessionId)) return sessionNotFoundResponse();
    const tenantId = guard.session.tenantId;
    const result = await archiveMaSession(tenantId, sessionId);
    switch (result.kind) {
      case "archived":
        return NextResponse.json({
          code: "00000",
          message: "ok",
          data: await loadPublicDetail(tenantId, result.session),
        });
      case "running":
        return NextResponse.json({ code: "40000", message: RUNNING_ARCHIVE_MESSAGE }, { status: 400 });
      case "missing":
        return sessionNotFoundResponse();
      default: {
        const _never: never = result.kind;
        throw new Error(`unexpected archive result: ${String(_never)}`);
      }
    }
  } catch (error) {
    return maSessionErrorResponse(error);
  }
}

async function loadPublicDetail(tenantId: string, session: MaSessionDetail) {
  const agents = await loadAgentNames(tenantId);
  const users = await loadUserBriefs(tenantId, session.createdByUserId ? [session.createdByUserId] : []);
  return toPublicDetail(session, agents, users);
}

async function readPatch(
  request: Request,
): Promise<{ kind: "title"; title: string } | { kind: "favorite"; favorite: boolean }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new MaConsoleRequestError("请提供标题或收藏标记");
  }
  if (!isRecord(body)) throw new MaConsoleRequestError("请提供标题或收藏标记");
  const keys = Object.keys(body);
  if (keys.length === 0) throw new MaConsoleRequestError("请提供标题或收藏标记");
  if (keys.some((key) => key !== "title" && key !== "favorite")) {
    throw new MaConsoleRequestError("请求包含不允许的字段");
  }
  if (keys.length !== 1) throw new MaConsoleRequestError("标题与收藏不能同时修改");
  if (keys[0] === "title") {
    if (typeof body.title !== "string") throw new MaConsoleRequestError("标题必须为字符串");
    const title = body.title.trim();
    if (title.length < 1) throw new MaConsoleRequestError("标题不能为空");
    if (title.length > 255) throw new MaConsoleRequestError("标题不能超过 255 个字符");
    return { kind: "title", title };
  }
  if (typeof body.favorite !== "boolean") throw new MaConsoleRequestError("收藏标记必须为布尔值");
  return { kind: "favorite", favorite: body.favorite };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
