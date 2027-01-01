import { NextResponse } from "next/server";

import { getSessionFromCookies } from "../../../../../lib/session";
import { completeUserOAuth } from "../../../../../lib/user-oauth";

export async function GET(request: Request) {
  const session = await getSessionFromCookies();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const url = new URL(request.url);
  const code = url.searchParams.get("code")?.trim() ?? "";
  const state = url.searchParams.get("state")?.trim() ?? "";
  if (!code || !state) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  try {
    await completeUserOAuth({
      tenantId: session.tenantId,
      userId: session.userId,
      code,
      state,
    });
    return NextResponse.redirect(new URL("/workspace/authorizations?authorized=1", request.url), 302);
  } catch (error) {
    const message = error instanceof Error ? error.message : "oauth_callback_failed";
    const status = message === "oauth_state_invalid" ? 400 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
