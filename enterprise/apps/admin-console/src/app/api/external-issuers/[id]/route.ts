import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../lib/admin-auth";
import { deleteExternalIssuer, updateExternalIssuer } from "../../../../lib/external-issuers-store";
import type { ExternalIssuerInput } from "../../../../lib/external-issuers-shared";

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireAdminScope(["policy:update"]);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const body = (await req.json().catch(() => ({}))) as Partial<ExternalIssuerInput>;
  try {
    const issuer = await updateExternalIssuer(guard.session.tenantId, id, body);
    return NextResponse.json({ code: "00000", message: "ok", data: { issuer } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "更新失败";
    const status = message === "记录不存在" ? 404 : 400;
    return NextResponse.json({ code: status === 404 ? "40400" : "40000", message }, { status });
  }
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireAdminScope(["policy:update"]);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  await deleteExternalIssuer(guard.session.tenantId, id);
  return NextResponse.json({ code: "00000", message: "ok" });
}
