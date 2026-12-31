import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../../lib/admin-auth";
import { getMcpToolset, saveMcpToolset, setMcpToolsetStatus } from "../../../../../lib/mcp-toolsets-store";
import type { ToolsetSaveInput, ToolsetStatus } from "../../../../../lib/mcp-toolsets-shared";

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const toolset = await getMcpToolset(auth.session.tenantId, id);
  if (!toolset) return NextResponse.json({ code: "40400", message: "工具集不存在" }, { status: 404 });
  return NextResponse.json({ code: "00000", message: "ok", data: { toolset } });
}

export async function PUT(request: Request, { params }: Params) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const { id } = await params;
    const body = (await request.json()) as ToolsetSaveInput & { status?: ToolsetStatus };
    if (body.status && !body.items) {
      const toolset = await setMcpToolsetStatus(auth.session.tenantId, id, body.status);
      return NextResponse.json({ code: "00000", message: "ok", data: { toolset } });
    }
    const toolset = await saveMcpToolset(auth.session.tenantId, id, body);
    return NextResponse.json({ code: "00000", message: "ok", data: { toolset } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存失败";
    const status = message === "toolset not found" ? 404 : 400;
    return NextResponse.json({ code: status === 404 ? "40400" : "40000", message }, { status });
  }
}
