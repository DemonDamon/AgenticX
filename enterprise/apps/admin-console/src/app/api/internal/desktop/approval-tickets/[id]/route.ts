import { NextResponse } from "next/server";

import { decideApprovalTicket } from "../../../../../../lib/approval-tickets-store";
import { requireDesktopApprovalActor } from "../../../../../../lib/desktop-approval-auth";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireDesktopApprovalActor(request);
  if (!guard.ok) return guard.response;
  if (!guard.actor.canApprove) {
    return NextResponse.json({ code: "40300", message: "forbidden" }, { status: 403 });
  }
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { decision?: string };
  if (body.decision !== "approve" && body.decision !== "reject") {
    return NextResponse.json({ code: "40001", message: "决定不合法" }, { status: 400 });
  }
  try {
    const ticket = await decideApprovalTicket(guard.actor.tenantId, id, guard.actor.userId, body.decision);
    return NextResponse.json({ code: "00000", message: "ok", data: { ticket } });
  } catch (error) {
    return NextResponse.json(
      { code: "40900", message: error instanceof Error ? error.message : "处理失败" },
      { status: 409 },
    );
  }
}
