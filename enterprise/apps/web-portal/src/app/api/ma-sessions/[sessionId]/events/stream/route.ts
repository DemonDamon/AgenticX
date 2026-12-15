import { NextResponse } from "next/server";
import { getMaSession, type MaSessionEventView } from "@agenticx/iam-core";
import { getSessionFromCookies } from "../../../../../../lib/session";
import {
  chatHistoryBadRequest,
  chatHistoryNotFound,
  chatHistoryUnauthorized,
} from "../../../../../../lib/chat-history-http";
import {
  resolveMaRuntimeConfig,
  streamMaEvents,
  type MaWireEvent,
} from "../../../../../../lib/collab-room/ma-runtime-client";
import { toPublicMaEventRow } from "../../../../../../lib/ma-public-dto";

export const dynamic = "force-dynamic";

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

type Params = Promise<{ sessionId: string }>;

function toEventView(wire: MaWireEvent): MaSessionEventView {
  return {
    id: wire.id,
    sessionId: "",
    seq: wire.seq,
    threadId: null,
    type: wire.type,
    createdAt: typeof wire.created_at === "string" ? wire.created_at : "",
    processedAt: null,
    event: wire,
  };
}

export async function GET(request: Request, segmentData: { params: Params }) {
  const session = await getSessionFromCookies();
  if (!session || !session.tenantId?.trim() || !session.userId?.trim()) {
    return chatHistoryUnauthorized();
  }
  const { sessionId } = await segmentData.params;
  if (!sessionId || !ULID_RE.test(sessionId)) return chatHistoryNotFound();

  const afterRaw = new URL(request.url).searchParams.get("after_seq");
  if (afterRaw !== null && !/^\d+$/.test(afterRaw)) {
    return chatHistoryBadRequest("invalid after_seq");
  }
  const afterSeq = afterRaw === null ? 0 : Number(afterRaw);

  const detail = await getMaSession(session.tenantId, sessionId);
  if (!detail || detail.createdByUserId !== session.userId) return chatHistoryNotFound();

  const config = resolveMaRuntimeConfig();
  if (!config) {
    return NextResponse.json(
      { error: { code: "50001", message: "托管运行时未启用" } },
      { status: 500 },
    );
  }

  const upstream = new AbortController();
  const onRequestAbort = () => upstream.abort();
  if (request.signal.aborted) upstream.abort();
  else request.signal.addEventListener("abort", onRequestAbort, { once: true });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const wire of streamMaEvents(
          config,
          sessionId,
          { afterSeq, signal: upstream.signal },
          fetch,
        )) {
          if (upstream.signal.aborted) break;
          const row = toPublicMaEventRow(toEventView(wire));
          if (!row) continue;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(row)}\n\n`));
        }
        controller.close();
      } catch (error) {
        if (!upstream.signal.aborted) {
          try {
            controller.error(error);
          } catch {
            // Stream already closed/errored.
          }
        }
      }
    },
    cancel() {
      upstream.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
