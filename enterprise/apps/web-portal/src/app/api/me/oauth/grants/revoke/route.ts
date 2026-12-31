import { NextResponse } from "next/server";

import { getSessionFromCookies } from "../../../../../../lib/session";
import { revokeUserGrant } from "../../../../../../lib/user-oauth-store";

export async function POST(request: Request) {
  const session = await getSessionFromCookies();
  if (!session) {
    return NextResponse.json({ error: { code: "40101", message: "unauthorized" } }, { status: 401 });
  }
  const body = (await request.json()) as { server?: string };
  const server = body.server?.trim() ?? "";
  if (!server) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  await revokeUserGrant(session.tenantId, session.userId, server);
  return NextResponse.json({ code: "00000", message: "ok" });
}
