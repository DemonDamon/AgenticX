import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../lib/admin-auth";
import { listMcpToolsets, listToolsetSourceCandidates, saveMcpToolset } from "../../../../lib/mcp-toolsets-store";
import type { ToolsetSaveInput } from "../../../../lib/mcp-toolsets-shared";

export async function GET(request: Request) {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  try {
    const url = new URL(request.url);
    if (url.searchParams.get("candidates") === "1") {
      const candidates = await listToolsetSourceCandidates(auth.session.tenantId);
      return NextResponse.json({ code: "00000", message: "ok", data: { candidates } });
    }
    const toolsets = await listMcpToolsets(auth.session.tenantId);
    return NextResponse.json({ code: "00000", message: "ok", data: { toolsets } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "加载工具集失败";
    return NextResponse.json({ code: "50000", message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as ToolsetSaveInput;
    const toolset = await saveMcpToolset(auth.session.tenantId, null, body);
    return NextResponse.json({ code: "00000", message: "ok", data: { toolset } });
  } catch (error) {
    return NextResponse.json(
      { code: "40000", message: error instanceof Error ? error.message : "保存失败" },
      { status: 400 },
    );
  }
}
