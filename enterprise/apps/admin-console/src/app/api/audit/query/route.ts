import { NextResponse } from "next/server";
import { buildAuditActor, queryAudit } from "../../../../lib/audit-service";
import { requireAdminSomeScope } from "../../../../lib/admin-auth";
import { parseOptionalAuditId } from "../../../../lib/audit-query-filters";

export async function POST(request: Request) {
  const guard = await requireAdminSomeScope(["audit:read", "audit:read:all", "audit:read:dept", "audit:manage"]);
  if (!guard.ok) {
    return guard.response;
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ code: "40001", message: "invalid json" }, { status: 400 });
  }

  const traceId = parseOptionalAuditId(body.trace_id, "trace_id");
  if (!traceId.ok) {
    return NextResponse.json({ code: "40001", message: traceId.message }, { status: 400 });
  }
  const sessionId = parseOptionalAuditId(body.session_id, "session_id");
  if (!sessionId.ok) {
    return NextResponse.json({ code: "40001", message: sessionId.message }, { status: 400 });
  }
  const taskId = parseOptionalAuditId(body.task_id, "task_id");
  if (!taskId.ok) {
    return NextResponse.json({ code: "40001", message: taskId.message }, { status: 400 });
  }

  try {
    const actor = await buildAuditActor(guard.session, guard.scopes);
    const result = await queryAudit(actor, {
      tenant_id: guard.session.tenantId,
      user_id: typeof body.user_id === "string" ? body.user_id : undefined,
      trace_id: traceId.value,
      session_id: sessionId.value,
      task_id: taskId.value,
      department_id: typeof body.department_id === "string" ? body.department_id : undefined,
      provider: typeof body.provider === "string" ? body.provider : undefined,
      model: typeof body.model === "string" ? body.model : undefined,
      policy_hit: typeof body.policy_hit === "string" ? body.policy_hit : undefined,
      event_type: typeof body.event_type === "string" ? body.event_type : undefined,
      cross_border: body.cross_border === true ? true : undefined,
      start: typeof body.start === "string" ? body.start : undefined,
      end: typeof body.end === "string" ? body.end : undefined,
      limit: typeof body.limit === "number" ? body.limit : 100,
      offset: typeof body.offset === "number" ? body.offset : 0,
    });
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { code: "50002", message, data: undefined },
      { status: 500 }
    );
  }
}
