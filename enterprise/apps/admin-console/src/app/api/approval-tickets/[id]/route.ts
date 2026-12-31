import { NextResponse } from "next/server";
import { requireAdminScope } from "../../../../lib/admin-auth";
import { decideApprovalTicket } from "../../../../lib/approval-tickets-store";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireAdminScope(["policy:publish"]);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { decision?: string };
  if (body.decision !== "approve" && body.decision !== "reject") {
    return NextResponse.json({ code: "40001", message: "决定不合法" }, { status: 400 });
  }
  try {
    const ticket = await decideApprovalTicket(guard.session.tenantId, id, guard.session.userId, body.decision);
    return NextResponse.json({ code: "00000", message: "ok", data: { ticket } });
  } catch (error) {
    return NextResponse.json(
      { code: "40900", message: error instanceof Error ? error.message : "处理失败" },
      { status: 409 },
    );
  }
}
