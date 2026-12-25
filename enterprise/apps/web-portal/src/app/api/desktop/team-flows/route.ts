import { NextResponse } from "next/server";
import { listTeamFlowShares, shareTeamFlow } from "../../../../lib/collab-room";
import { parseTeamFlowShare } from "../../../../lib/collab-room/team-flow-share";
import { resolveDesktopIdentity } from "../../../../lib/desktop-auth";
import { desktopRoomContext, desktopRoomErrorResponse, desktopRoomUnauthorized } from "../../../../lib/desktop-collab-room-http";

const MAX_BODY_BYTES = 96 * 1024;

async function readPreview(request: Request) {
  if (!request.body || Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let body = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
    return parseTeamFlowShare(JSON.parse(body + decoder.decode()));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function GET(request: Request) {
  const identity = await resolveDesktopIdentity(request);
  if (!identity) return desktopRoomUnauthorized();
  try {
    const shares = await listTeamFlowShares(desktopRoomContext(identity));
    return NextResponse.json(
      { code: "00000", message: "ok", data: { shares } },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return desktopRoomErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const identity = await resolveDesktopIdentity(request);
  if (!identity) return desktopRoomUnauthorized();
  const input = await readPreview(request);
  if (!input) {
    return NextResponse.json({ error: { code: "42201", message: "invalid flow preview" } }, { status: 422 });
  }
  try {
    const data = await shareTeamFlow(desktopRoomContext(identity), input);
    return NextResponse.json({ code: "00000", message: "ok", data });
  } catch (error) {
    return desktopRoomErrorResponse(error);
  }
}
