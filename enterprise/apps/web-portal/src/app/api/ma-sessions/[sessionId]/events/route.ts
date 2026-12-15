import { NextResponse } from "next/server";
import { getMaSession, listMaSessionEvents } from "@agenticx/iam-core";
import { getSessionFromCookies } from "../../../../../lib/session";
import {
  chatHistoryBadRequest,
  chatHistoryNotFound,
  chatHistoryServerError,
  chatHistoryUnauthorized,
} from "../../../../../lib/chat-history-http";
import { toPublicMaEventRow, type MaPublicEventRow } from "../../../../../lib/ma-public-dto";

export const dynamic = "force-dynamic";

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

type Params = Promise<{ sessionId: string }>;

function parseAfterSeq(raw: string | null): number | null {
  if (raw === null) return 0;
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

function parseLimit(raw: string | null): number | null {
  if (raw === null) return 500;
  if (!/^\d+$/.test(raw)) return null;
  const limit = Number(raw);
  return limit >= 1 && limit <= 500 ? limit : null;
}

export async function GET(request: Request, segmentData: { params: Params }) {
  const session = await getSessionFromCookies();
  if (!session || !session.tenantId?.trim() || !session.userId?.trim()) {
    return chatHistoryUnauthorized();
  }
  const { sessionId } = await segmentData.params;
  if (!sessionId || !ULID_RE.test(sessionId)) return chatHistoryNotFound();
  const search = new URL(request.url).searchParams;
  const afterSeq = parseAfterSeq(search.get("after_seq"));
  const limit = parseLimit(search.get("limit"));
  if (afterSeq === null || limit === null) {
    return chatHistoryBadRequest("invalid paging parameters");
  }
  try {
    const detail = await getMaSession(session.tenantId, sessionId);
    if (!detail || detail.createdByUserId !== session.userId) return chatHistoryNotFound();
    const page = await listMaSessionEvents(session.tenantId, sessionId, { afterSeq, limit });
    const items = page.items
      .map(toPublicMaEventRow)
      .filter((row): row is MaPublicEventRow => row !== null);
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { items, nextAfterSeq: page.nextAfterSeq },
    });
  } catch (error) {
    return chatHistoryServerError(error);
  }
}
