import { NextResponse } from "next/server";

import { getSessionFromCookies } from "../../../../../lib/session";
import { listUserGrants } from "../../../../../lib/user-oauth-store";

export async function GET() {
  const session = await getSessionFromCookies();
  if (!session) {
    return NextResponse.json({ error: { code: "40101", message: "unauthorized" } }, { status: 401 });
  }
  const grants = await listUserGrants(session.tenantId, session.userId);
  return NextResponse.json({ code: "00000", message: "ok", data: { grants } });
}
