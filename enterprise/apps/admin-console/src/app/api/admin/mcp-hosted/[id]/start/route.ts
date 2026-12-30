import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../../../lib/admin-auth";
import { runnerBaseUrl, runnerInternalToken, sanitizeHostedResponse } from "../../../../../../lib/mcp-hosted";

type Params = { params: Promise<{ id: string }> };

export async function POST(_request: Request, { params }: Params) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  const token = runnerInternalToken();
  if (!token) {
    return NextResponse.json({ code: "50000", message: "托管服务暂不可用" }, { status: 500 });
  }
  const { id } = await params;
  const res = await fetch(`${runnerBaseUrl()}/v1/instances/${id}/start`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    return NextResponse.json({ code: "40000", message: "启动失败" }, { status: 400 });
  }
  return NextResponse.json({ code: "00000", message: "ok", data: sanitizeHostedResponse(json) });
}
