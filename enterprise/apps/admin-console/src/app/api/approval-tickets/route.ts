import { NextResponse } from "next/server";
import { requireAdminScope } from "../../../lib/admin-auth";
import { listApprovalTickets } from "../../../lib/approval-tickets-store";

export async function GET() {
  const guard = await requireAdminScope(["policy:read"]);
  if (!guard.ok) return guard.response;
  try {
    const tickets = await listApprovalTickets(guard.session.tenantId);
    return NextResponse.json({ code: "00000", message: "ok", data: { tickets } });
  } catch (error) {
    return NextResponse.json(
      { code: "50002", message: error instanceof Error ? error.message : "读取失败" },
      { status: 500 },
    );
  }
}
