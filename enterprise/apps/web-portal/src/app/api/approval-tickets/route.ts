import { NextResponse } from "next/server";
import { getSessionAuthFromCookies } from "../../../lib/session";
import { listApprovalTickets } from "../../../lib/approval-tickets-store";

export async function GET() {
  const auth = await getSessionAuthFromCookies();
  if (!auth) {
    return NextResponse.json({ code: "40101", message: "unauthorized" }, { status: 401 });
  }
  const tickets = await listApprovalTickets(auth.session.tenantId);
  const visible = tickets.filter(
    (ticket) => ticket.requesterId === auth.session.userId || ticket.status === "pending",
  );
  return NextResponse.json({ code: "00000", message: "ok", data: { tickets: visible } });
}
