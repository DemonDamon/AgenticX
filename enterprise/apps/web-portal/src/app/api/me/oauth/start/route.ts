import { NextResponse } from "next/server";

import { getSessionFromCookies } from "../../../../../lib/session";
import { startUserOAuth } from "../../../../../lib/user-oauth";

export async function GET(request: Request) {
  const session = await getSessionFromCookies();
  if (!session) {
    return NextResponse.redirect(new URL("/auth", request.url));
  }
  const server = new URL(request.url).searchParams.get("server")?.trim() ?? "";
  if (!server) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  try {
    const started = await startUserOAuth({
      tenantId: session.tenantId,
      userId: session.userId,
      serverName: server,
    });
    return NextResponse.redirect(started.authorizeUrl, 302);
  } catch (error) {
    const code = error instanceof Error ? error.message : "oauth_start_failed";
    const status = code === "oauth_callback_unconfigured" ? 503 : code === "oauth_client_missing" ? 404 : 400;
    return NextResponse.json({ error: code }, { status });
  }
}
