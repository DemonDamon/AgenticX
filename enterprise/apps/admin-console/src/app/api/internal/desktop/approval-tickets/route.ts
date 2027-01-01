import { NextResponse } from "next/server";

import { listDesktopApprovalTickets } from "../../../../../lib/approval-tickets-store";
import { requireDesktopApprovalActor } from "../../../../../lib/desktop-approval-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireDesktopApprovalActor(request);
  if (!guard.ok) return guard.response;
  try {
    const tickets = await listDesktopApprovalTickets(
      guard.actor.tenantId,
      guard.actor.userId,
      guard.actor.canApprove,
    );
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: {
        tickets,
        actor: { userId: guard.actor.userId, canApprove: guard.actor.canApprove },
      },
    });
  } catch (error) {
    return NextResponse.json(
      { code: "50002", message: error instanceof Error ? error.message : "读取失败" },
      { status: 500 },
    );
  }
}
