import { NextResponse } from "next/server";
import { listMaSessions } from "@agenticx/iam-core";
import { getSessionFromCookies } from "../../../lib/session";
import {
  chatHistoryBadRequest,
  chatHistoryServerError,
  chatHistoryUnauthorized,
} from "../../../lib/chat-history-http";
import { toPublicMaSession } from "../../../lib/ma-public-dto";

export const dynamic = "force-dynamic";

function parseLimit(raw: string | null): number | undefined | null {
  if (raw === null) return undefined;
  if (!/^\d+$/.test(raw)) return null;
  const limit = Number(raw);
  return limit >= 1 && limit <= 200 ? limit : null;
}

export async function GET(request: Request) {
  const session = await getSessionFromCookies();
  if (!session || !session.tenantId?.trim() || !session.userId?.trim()) {
    return chatHistoryUnauthorized();
  }
  const search = new URL(request.url).searchParams;
  const limit = parseLimit(search.get("limit"));
  if (limit === null) return chatHistoryBadRequest("invalid limit");
  const beforeId = search.get("before_id")?.trim() || undefined;
  try {
    const page = await listMaSessions(session.tenantId, {
      userId: session.userId,
      ...(beforeId ? { beforeId } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { items: page.items.map(toPublicMaSession), nextBeforeId: page.nextBeforeId },
    });
  } catch (error) {
    return chatHistoryServerError(error);
  }
}
