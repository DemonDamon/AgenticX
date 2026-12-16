import { NextResponse } from "next/server";
import { getSessionFromCookies, passwordChangeRequiredResponse } from "../../../../lib/session";
import {
  chatHistoryBadRequest,
  chatHistoryForbidden,
  chatHistoryNotFound,
  chatHistoryServerError,
  chatHistoryUnauthorized,
  toChatHistoryContext,
} from "../../../../lib/chat-history-http";
import { createChatSession, listChatSessions, listChatSessionsPage } from "../../../../lib/chat-history";
import {
  CollabRoomForbiddenError,
  CollabRoomNotFoundError,
  getProject,
} from "../../../../lib/collab-room";
import {
  decodeSessionListCursor,
  encodeSessionListCursor,
} from "../../../../lib/chat-history/session-list-cursor";

const DEFAULT_SESSION_PAGE_SIZE = 40;

/* ED-080: 带项目键时先过既有 collab 成员门（getProject）；未知错误向上抛由 handler 兜底。 */
async function requireProjectMembership(
  session: { tenantId: string; userId: string },
  projectId: string | null,
): Promise<NextResponse | null> {
  if (!projectId) return null;
  try {
    await getProject({ tenantId: session.tenantId, userId: session.userId }, projectId);
    return null;
  } catch (error) {
    if (error instanceof CollabRoomForbiddenError) return chatHistoryForbidden();
    if (error instanceof CollabRoomNotFoundError) return chatHistoryNotFound();
    throw error;
  }
}

export async function GET(request: Request) {
  const session = await getSessionFromCookies();
  if (!session) return chatHistoryUnauthorized();
  if (session.mustChangePassword) return passwordChangeRequiredResponse();
  const searchParams = new URL(request.url).searchParams;
  const rawLimit = searchParams.get("limit");
  const rawCursor = searchParams.get("cursor");
  const rawProjectId = searchParams.get("project_id");
  const projectId = rawProjectId ? rawProjectId : null;
  if (rawLimit !== null || rawCursor !== null) {
    if (rawLimit !== null && (!/^[1-9]\d*$/.test(rawLimit) || Number(rawLimit) > 100)) {
      return chatHistoryBadRequest("invalid history page limit");
    }
    const cursor = rawCursor === null ? null : decodeSessionListCursor(rawCursor);
    if (rawCursor !== null && cursor === null) {
      return chatHistoryBadRequest("invalid history page cursor");
    }
    if (projectId && projectId.length > 64) {
      return chatHistoryBadRequest("invalid project_id");
    }
    const limit = rawLimit === null ? DEFAULT_SESSION_PAGE_SIZE : Number(rawLimit);
    try {
      const gate = await requireProjectMembership(session, projectId);
      if (gate) return gate;
      const ctx = toChatHistoryContext(session);
      const page = await listChatSessionsPage(ctx, { limit, cursor, projectId });
      return NextResponse.json({
        code: "00000",
        message: "ok",
        data: {
          sessions: page.sessions,
          next_cursor: page.nextCursor ? encodeSessionListCursor(page.nextCursor) : null,
        },
      });
    } catch (error) {
      return chatHistoryServerError(error);
    }
  }
  if (projectId && projectId.length > 64) {
    return chatHistoryBadRequest("invalid project_id");
  }
  try {
    const gate = await requireProjectMembership(session, projectId);
    if (gate) return gate;
    const ctx = toChatHistoryContext(session);
    const sessions = await listChatSessions(ctx, { projectId });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { sessions },
    });
  } catch (error) {
    return chatHistoryServerError(error);
  }
}

export async function POST(request: Request) {
  const session = await getSessionFromCookies();
  if (!session) return chatHistoryUnauthorized();
  if (session.mustChangePassword) return passwordChangeRequiredResponse();
  let body: { title?: unknown; active_model?: unknown; project_id?: unknown };
  try {
    body = (await request.json()) as { title?: unknown; active_model?: unknown; project_id?: unknown };
  } catch {
    body = {};
  }
  const title = typeof body.title === "string" ? body.title : "New chat";
  const activeModel = typeof body.active_model === "string" ? body.active_model : undefined;
  const projectId =
    typeof body.project_id === "string" && body.project_id ? body.project_id : null;
  if (projectId && projectId.length > 64) {
    return chatHistoryBadRequest("invalid project_id");
  }
  try {
    const gate = await requireProjectMembership(session, projectId);
    if (gate) return gate;
    const ctx = toChatHistoryContext(session);
    const created = await createChatSession(ctx, { title, activeModel, projectId });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { session: created },
    });
  } catch (error) {
    return chatHistoryServerError(error);
  }
}
