import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../lib/admin-auth";
import { publishAccessRules } from "../../../../lib/access-rules-store";

export async function POST(req: Request) {
  const guard = await requireAdminScope(["policy:publish"]);
  if (!guard.ok) return guard.response;
  const body = (await req.json().catch(() => ({}))) as { ids?: unknown };
  const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string" && id.trim() !== "") : [];
  const rules = await publishAccessRules(guard.session.tenantId, ids);
  return NextResponse.json({ code: "00000", message: "ok", data: { rules } });
}
