import { NextResponse } from "next/server";
import { buildAuditActor, queryAudit } from "../../../../lib/audit-service";
import { requireAdminScope } from "../../../../lib/admin-auth";
import { parseOptionalAuditId } from "../../../../lib/audit-query-filters";

export async function POST(request: Request) {
  const guard = await requireAdminScope(["audit:export"]);
  if (!guard.ok) {
    return guard.response;
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ code: "40001", message: "invalid json" }, { status: 400 });
  }
  const taskId = parseOptionalAuditId(body.task_id, "task_id");
  if (!taskId.ok) {
    return NextResponse.json({ code: "40001", message: taskId.message }, { status: 400 });
  }
  const actor = await buildAuditActor(guard.session, guard.scopes);
  const result = await queryAudit(actor, {
    tenant_id: guard.session.tenantId,
    task_id: taskId.value,
    limit: 1000,
    offset: 0,
  });
  const items = result.data?.items ?? [];
  const first = items[0];
  const last = items[items.length - 1];
  return NextResponse.json({
    format: "agx-audit-evidence-v1",
    exported_at: new Date().toISOString(),
    key_id: last?.key_id ?? first?.key_id ?? "",
    event_count: items.length,
    first_checksum: first?.checksum ?? "",
    last_checksum: last?.checksum ?? "",
    events: items,
    head: last
      ? {
          last_checksum: last.checksum,
          event_count: items.length,
          signed_at: new Date().toISOString(),
          key_id: last.key_id ?? "",
          signature: last.signature ?? "",
        }
      : undefined,
  });
}
