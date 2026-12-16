import { NextResponse } from "next/server";
import { presetRequiredForAction } from "@agenticx/config";
import { getAdminUser } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../../../lib/admin-auth";
import {
  ApprovalWorkflowError,
  getTenantApprovalSettings,
  submitShelfPublishApprovalRequest,
} from "../../../../../../lib/ecp-approval-store";

export async function POST(_request: Request, context: { params: Promise<{ agentId: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  const { agentId } = await context.params;
  const tenantId = auth.session.tenantId;
  try {
    const settings = await getTenantApprovalSettings(tenantId);
    const presetSlug = presetRequiredForAction(
      { agentPublishPresetSlug: settings.agentPublishPresetSlug },
      "shelf_publish",
      "agent",
    );
    let contextJson: Record<string, unknown> | undefined;
    if (presetSlug === "dept_admin_only") {
      // 部门只能来自服务端身份，不采信请求体（本端点不读 body）。
      const requester = await getAdminUser(tenantId, auth.session.userId);
      if (!requester?.deptId) {
        throw new ApprovalWorkflowError(
          "requester has no department; agent publish approval requires a direct department",
        );
      }
      contextJson = { deptId: requester.deptId };
    }
    const item = await submitShelfPublishApprovalRequest({
      tenantId,
      resourceType: "agent",
      resourceId: agentId,
      requesterUserId: auth.session.userId,
      requesterEmail: auth.session.email,
      contextJson,
    });
    return NextResponse.json({ code: "00000", message: "ok", data: { item } });
  } catch (error) {
    if (error instanceof ApprovalWorkflowError) {
      return NextResponse.json({ code: "40000", message: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : "submit failed";
    return NextResponse.json({ code: "40000", message }, { status: 400 });
  }
}
