import { NextResponse } from "next/server";
import { requireAdminScope } from "../../../../lib/admin-auth";
import { getReplayJob } from "../../../../lib/replay-jobs";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireAdminScope(["policy:read"]);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const job = getReplayJob(id);
  if (!job) return NextResponse.json({ code: "40401", message: "任务不存在" }, { status: 404 });
  return NextResponse.json({ code: "00000", data: job });
}
