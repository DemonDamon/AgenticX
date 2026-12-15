import { NextResponse } from "next/server";
import { requireAdminSession } from "../../../../../../../lib/admin-auth";
import {
  QuotaIncrementError,
  rejectQuotaIncrementRequest,
} from "../../../../../../../lib/quota-increment-service";

type RouteParams = { params: Promise<{ id: string }> };

/** ED-111: direct-department-admin rejection; quota config stays untouched. */
export async function POST(request: Request, { params }: RouteParams) {
  const guard = await requireAdminSession();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ code: "40001", message: "invalid json" }, { status: 400 });
  }
  try {
    const quotaRequest = await rejectQuotaIncrementRequest({
      tenantId: guard.session.tenantId,
      quotaRequestId: id,
      actorUserId: guard.session.userId,
      reason: String(body.reason ?? ""),
    });
    return NextResponse.json({ code: "00000", message: "ok", data: { request: quotaRequest } });
  } catch (err) {
    if (err instanceof QuotaIncrementError) {
      return NextResponse.json({ code: "40002", message: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "reject failed";
    return NextResponse.json({ code: "40002", message }, { status: 400 });
  }
}
