import { NextResponse } from "next/server";
import { requireAdminSession } from "../../../../../../../lib/admin-auth";
import {
  approveQuotaIncrementRequest,
  QuotaIncrementError,
} from "../../../../../../../lib/quota-increment-service";

type RouteParams = { params: Promise<{ id: string }> };

/** ED-111: direct-department-admin approval (D2); effect via user plan mapping (D3). */
export async function POST(request: Request, { params }: RouteParams) {
  const guard = await requireAdminSession();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  try {
    const quotaRequest = await approveQuotaIncrementRequest({
      tenantId: guard.session.tenantId,
      quotaRequestId: id,
      actorUserId: guard.session.userId,
      note: body.note == null ? undefined : String(body.note),
    });
    return NextResponse.json({ code: "00000", message: "ok", data: { request: quotaRequest } });
  } catch (err) {
    if (err instanceof QuotaIncrementError) {
      return NextResponse.json({ code: "40002", message: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "approve failed";
    return NextResponse.json({ code: "40002", message }, { status: 400 });
  }
}
