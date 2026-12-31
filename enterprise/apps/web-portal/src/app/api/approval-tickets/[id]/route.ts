import { NextResponse } from "next/server";
import { getSessionAuthFromCookies } from "../../../../lib/session";
import { decideApprovalTicket } from "../../../../lib/approval-tickets-store";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await getSessionAuthFromCookies();
  if (!auth) {
    return NextResponse.json({ code: "40101", message: "unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { decision?: string };
  if (body.decision !== "approve" && body.decision !== "reject") {
    return NextResponse.json({ code: "40001", message: "决定不合法" }, { status: 400 });
  }
  try {
    const ticket = await decideApprovalTicket(auth.session.tenantId, id, auth.session.userId, body.decision);
    return NextResponse.json({ code: "00000", message: "ok", data: { ticket } });
  } catch (error) {
    return NextResponse.json(
      { code: "40900", message: error instanceof Error ? error.message : "处理失败" },
      { status: 409 },
    );
  }
}
