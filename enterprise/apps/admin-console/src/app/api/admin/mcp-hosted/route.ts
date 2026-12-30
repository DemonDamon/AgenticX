import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../lib/admin-auth";
import { createMcpServer } from "../../../../lib/mcp-servers-store";
import {
  hostedGatewayUrl,
  runnerBaseUrl,
  runnerInternalToken,
  sanitizeHostedResponse,
} from "../../../../lib/mcp-hosted";

export async function POST(request: Request) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as {
      name?: string;
      image?: string;
      launchText?: string;
    };
    const name = body.name?.trim() ?? "";
    if (!name) {
      return NextResponse.json({ code: "40000", message: "请填写名称" }, { status: 400 });
    }
    const token = runnerInternalToken();
    if (!token) {
      return NextResponse.json({ code: "50000", message: "托管服务暂不可用" }, { status: 500 });
    }
    const payload: Record<string, unknown> = { name };
    if (body.launchText?.trim()) {
      payload.launch = JSON.parse(body.launchText) as unknown;
    } else if (body.image?.trim()) {
      payload.image = body.image.trim();
    } else {
      return NextResponse.json({ code: "40000", message: "请填写镜像地址或启动配置" }, { status: 400 });
    }
    const deployed = await fetch(`${runnerBaseUrl()}/v1/instances`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const deployedJson = (await deployed.json()) as Record<string, unknown>;
    if (!deployed.ok) {
      return NextResponse.json({ code: "40000", message: "部署被拒绝" }, { status: 400 });
    }
    const view = sanitizeHostedResponse(deployedJson);
    await fetch(`${runnerBaseUrl()}/v1/instances/${view.id}/start`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    const server = await createMcpServer({
      name,
      displayName: name,
      backendType: "remote-mcp",
      transport: "streamable-http",
      backendConfig: {
        url: hostedGatewayUrl(view.id),
        transport: "streamable-http",
        auth_mode: "internal",
      },
    });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { server: { id: server.id, name: server.name }, hosted: { ...view, status: "running" } },
    });
  } catch {
    return NextResponse.json({ code: "40000", message: "创建失败" }, { status: 400 });
  }
}
