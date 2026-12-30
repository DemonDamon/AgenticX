import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../../../lib/admin-auth";
import { runnerBaseUrl, runnerInternalToken, sanitizeHostedResponse } from "../../../../../../lib/mcp-hosted";

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  const token = runnerInternalToken();
  if (!token) {
    return NextResponse.json({ code: "50000", message: "托管服务暂不可用" }, { status: 500 });
  }
  const { id } = await params;
  const res = await fetch(`${runnerBaseUrl()}/v1/instances/${id}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    return NextResponse.json({ code: "40400", message: "未找到托管实例" }, { status: 404 });
  }
  return NextResponse.json({ code: "00000", message: "ok", data: sanitizeHostedResponse(json) });
}
