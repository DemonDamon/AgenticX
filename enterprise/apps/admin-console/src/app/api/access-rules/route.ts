import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../lib/admin-auth";
import { createAccessRule, listAccessRules } from "../../../lib/access-rules-store";
import type { AccessRuleInput } from "../../../lib/access-rules-shared";

export async function GET() {
  const guard = await requireAdminScope(["policy:read"]);
  if (!guard.ok) return guard.response;
  const rules = await listAccessRules(guard.session.tenantId);
  return NextResponse.json({ code: "00000", message: "ok", data: { rules } });
}

export async function POST(req: Request) {
  const guard = await requireAdminScope(["policy:create"]);
  if (!guard.ok) return guard.response;
  const body = (await req.json().catch(() => ({}))) as AccessRuleInput;
  try {
    const rule = await createAccessRule(guard.session.tenantId, guard.session.userId, body);
    return NextResponse.json({ code: "00000", message: "ok", data: { rule } });
  } catch (error) {
    return NextResponse.json(
      { code: "40000", message: error instanceof Error ? error.message : "保存失败" },
      { status: 400 },
    );
  }
}
