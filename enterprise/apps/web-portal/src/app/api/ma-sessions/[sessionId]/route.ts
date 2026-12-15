import { NextResponse } from "next/server";
import { getMaSession } from "@agenticx/iam-core";
import { getSessionFromCookies } from "../../../../lib/session";
import {
  chatHistoryNotFound,
  chatHistoryServerError,
  chatHistoryUnauthorized,
} from "../../../../lib/chat-history-http";
import { toPublicMaSession } from "../../../../lib/ma-public-dto";

export const dynamic = "force-dynamic";

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

type Params = Promise<{ sessionId: string }>;

export async function GET(_request: Request, segmentData: { params: Params }) {
  const session = await getSessionFromCookies();
  if (!session || !session.tenantId?.trim() || !session.userId?.trim()) {
    return chatHistoryUnauthorized();
  }
  const { sessionId } = await segmentData.params;
  if (!sessionId || !ULID_RE.test(sessionId)) return chatHistoryNotFound();
  try {
    const detail = await getMaSession(session.tenantId, sessionId);
    if (!detail || detail.createdByUserId !== session.userId) return chatHistoryNotFound();
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { session: toPublicMaSession(detail) },
    });
  } catch (error) {
    return chatHistoryServerError(error);
  }
}
