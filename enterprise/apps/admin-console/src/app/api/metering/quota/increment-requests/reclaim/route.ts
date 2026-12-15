import { NextResponse } from "next/server";
import { requireAdminScope } from "../../../../../../lib/admin-auth";
import { reclaimExpiredQuotaIncrements } from "../../../../../../lib/quota-increment-store";

/** ED-111 D4: manual/scheduled expiry reclaim (also runs inside plan rollover). */
export async function POST() {
  const guard = await requireAdminScope(["metering:manage"]);
  if (!guard.ok) return guard.response;
  try {
    const { expiredIds } = await reclaimExpiredQuotaIncrements(guard.session.tenantId);
    return NextResponse.json({ code: "00000", message: "ok", data: { expiredIds } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "reclaim failed";
    return NextResponse.json({ code: "50001", message }, { status: 500 });
  }
}
