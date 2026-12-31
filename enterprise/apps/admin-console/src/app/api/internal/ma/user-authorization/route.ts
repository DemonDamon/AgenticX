import { NextResponse } from "next/server";
import { getAdminUser, getUserRolesDetail, resolveAssignmentKeysForUser } from "@agenticx/iam-core";

import { maError, maErrorFromException } from "../../../../../lib/ma/errors";
import { isMaInternalAuthorized, maInternalUnauthorized } from "../../../../../lib/ma/internal-auth";

export const dynamic = "force-dynamic";

function noStore(response: NextResponse): NextResponse {
  response.headers.set("cache-control", "no-store");
  return response;
}

/**
 * ED-132 主体子集收敛源：内部接口按 tenant/user 返回当前聚合 scopes，
 * 供 agent-runtime 在 on-behalf/调度时与调用方 scopes 求交集（fail-closed 语义在调用方）。
 */
export async function GET(request: Request) {
  if (!isMaInternalAuthorized(request)) return noStore(maInternalUnauthorized());
  try {
    const url = new URL(request.url);
    const tenantId = (url.searchParams.get("tenant_id") ?? "").trim();
    const userId = (url.searchParams.get("user_id") ?? "").trim();
    if (!tenantId || !userId) {
      return noStore(maError("invalid_request", "tenant_id and user_id are required"));
    }
    const user = await getAdminUser(tenantId, userId);
    if (!user) {
      return noStore(
        NextResponse.json(
          { error: { code: "user_not_found", message: "user not found" } },
          { status: 404 },
        ),
      );
    }
    const { scopes } = await getUserRolesDetail(tenantId, userId);
    // AGW-02: 同一接口附带分配键（与门户列表同一解析函数），供运行时校验 Agent 可见范围。
    const assignmentKeys = await resolveAssignmentKeysForUser(tenantId, userId, user.email, user.deptId);
    return noStore(
      NextResponse.json({
        tenant_id: tenantId,
        user_id: userId,
        scopes,
        assignment_keys: assignmentKeys,
      }),
    );
  } catch (error) {
    return noStore(maErrorFromException(error));
  }
}
