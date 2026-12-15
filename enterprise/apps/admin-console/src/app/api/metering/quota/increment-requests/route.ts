import { NextResponse } from "next/server";
import { requireAdminSession } from "../../../../../lib/admin-auth";
import {
  QuotaIncrementError,
  submitQuotaIncrementRequest,
} from "../../../../../lib/quota-increment-service";
import { listQuotaIncrementRequests } from "../../../../../lib/quota-increment-store";

/** ED-111: caller's own quota increment requests (self-service, user scope). */
export async function GET() {
  const guard = await requireAdminSession();
  if (!guard.ok) return guard.response;
  const requests = await listQuotaIncrementRequests({
    tenantId: guard.session.tenantId,
    requesterUserId: guard.session.userId,
  });
  return NextResponse.json({ code: "00000", message: "ok", data: { requests } });
}

/**
 * Submit a temporary increment for the caller only (D1). Any requester
 * identity in the body is ignored; the session user is the applicant and
 * the scope is always the applicant themself.
 */
export async function POST(request: Request) {
  const guard = await requireAdminSession();
  if (!guard.ok) return guard.response;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ code: "40001", message: "invalid json" }, { status: 400 });
  }
  try {
    const { quotaRequest, approvalRequestId } = await submitQuotaIncrementRequest({
      tenantId: guard.session.tenantId,
      requesterUserId: guard.session.userId,
      incrementTokens: Number(body.incrementTokens ?? body.increment_tokens ?? 0),
      expiresAt: new Date(String(body.expiresAt ?? body.expires_at ?? "")),
      reason: body.reason == null ? null : String(body.reason),
    });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { request: quotaRequest, approvalRequestId },
    });
  } catch (err) {
    if (err instanceof QuotaIncrementError) {
      return NextResponse.json({ code: "40002", message: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "submit failed";
    return NextResponse.json({ code: "40002", message }, { status: 400 });
  }
}
