import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../../lib/admin-auth";
import { auditConsoleEvent } from "../../../../../lib/console-audit";
import { gatewayInternalBase } from "../../../../../lib/gateway-internal-base";
import { requireGatewayInternalToken } from "../../../../../lib/gateway-internal-token";

const ALLOWED_KINDS = new Set(["user", "dept", "tenant", "pat", "agent"]);

export async function POST(request: Request) {
  const guard = await requireAdminScope(["metering:manage"]);
  if (!guard.ok) return guard.response;
  let body: { subject_kind?: string; subject_id?: string };
  try {
    body = (await request.json()) as { subject_kind?: string; subject_id?: string };
  } catch {
    return NextResponse.json({ code: "40001", message: "请求格式不正确" }, { status: 400 });
  }
  const kind = body.subject_kind?.trim() ?? "";
  const subjectId = body.subject_id?.trim() ?? "";
  if (!ALLOWED_KINDS.has(kind) || !subjectId) {
    return NextResponse.json({ code: "40001", message: "请选择支持的主体并填写主体编号" }, { status: 400 });
  }
  await auditConsoleEvent(guard.session, "metering.quota_period_reset", kind, {
    subject_id: subjectId,
    tenant_id: guard.session.tenantId,
  }, subjectId);
  try {
    const token = requireGatewayInternalToken();
    const response = await fetch(`${gatewayInternalBase()}/internal/quota/reset`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        tenant_id: guard.session.tenantId,
        subject_kind: kind,
        subject_id: subjectId,
        actor_user_id: guard.session.userId,
      }),
    });
    const payload = (await response.json().catch(() => ({}))) as { error?: string; before?: unknown };
    if (!response.ok) {
      const message = payload.error === "unsupported_subject" ? "不支持的主体类型" : "重置当前周期用量失败";
      return NextResponse.json({ code: "50001", message }, { status: response.status === 400 ? 400 : 502 });
    }
    return NextResponse.json({ code: "00000", message: "ok", data: { before: payload.before ?? null } });
  } catch {
    return NextResponse.json({ code: "50001", message: "重置当前周期用量失败" }, { status: 502 });
  }
}
