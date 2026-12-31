import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../lib/admin-auth";
import { deleteAccessRule, updateAccessRule } from "../../../../lib/access-rules-store";
import type { AccessRuleInput } from "../../../../lib/access-rules-shared";

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireAdminScope(["policy:update"]);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const body = (await req.json().catch(() => ({}))) as Partial<AccessRuleInput> & { status?: "draft" | "published" };
  try {
    const rule = await updateAccessRule(guard.session.tenantId, id, body);
    return NextResponse.json({ code: "00000", message: "ok", data: { rule } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "更新失败";
    const status = message === "rule not found" ? 404 : 400;
    return NextResponse.json({ code: status === 404 ? "40400" : "40000", message }, { status });
  }
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireAdminScope(["policy:update"]);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  await deleteAccessRule(guard.session.tenantId, id);
  return NextResponse.json({ code: "00000", message: "ok" });
}
