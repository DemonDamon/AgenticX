import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../lib/admin-auth";
import { createExternalIssuer, listExternalIssuers } from "../../../lib/external-issuers-store";
import type { ExternalIssuerInput } from "../../../lib/external-issuers-shared";

export async function GET() {
  const guard = await requireAdminScope(["policy:read"]);
  if (!guard.ok) return guard.response;
  const issuers = await listExternalIssuers(guard.session.tenantId);
  return NextResponse.json({ code: "00000", message: "ok", data: { issuers } });
}

export async function POST(req: Request) {
  const guard = await requireAdminScope(["policy:create"]);
  if (!guard.ok) return guard.response;
  const body = (await req.json().catch(() => ({}))) as ExternalIssuerInput;
  try {
    const issuer = await createExternalIssuer(guard.session.tenantId, body);
    return NextResponse.json({ code: "00000", message: "ok", data: { issuer } });
  } catch (error) {
    return NextResponse.json(
      { code: "40000", message: error instanceof Error ? error.message : "保存失败" },
      { status: 400 },
    );
  }
}
