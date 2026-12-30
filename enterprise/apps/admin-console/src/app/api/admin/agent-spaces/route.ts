import { NextResponse } from "next/server";
import { ensureDefaultAgentSpace, listAgentSpaces } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../lib/admin-auth";
import { requiredTenantId } from "../agents/shared";

export async function GET() {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  try {
    const tenantId = requiredTenantId();
    await ensureDefaultAgentSpace(tenantId);
    const spaces = await listAgentSpaces(tenantId);
    return NextResponse.json({ code: "00000", message: "ok", data: { spaces } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    return NextResponse.json({ code: "50000", message }, { status: 500 });
  }
}
