import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../../../lib/admin-auth";
import { getMcpServer } from "../../../../../../lib/mcp-servers-store";
import { getUserOauthClient, upsertUserOauthClient } from "../../../../../../lib/user-oauth-clients";

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const server = await getMcpServer(id);
  if (!server) {
    return NextResponse.json({ code: "40400", message: "not found" }, { status: 404 });
  }
  const client = await getUserOauthClient(auth.session.tenantId, id);
  return NextResponse.json({ code: "00000", message: "ok", data: client });
}

export async function PUT(request: Request, { params }: Params) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const server = await getMcpServer(id);
  if (!server) {
    return NextResponse.json({ code: "40400", message: "not found" }, { status: 404 });
  }
  const body = (await request.json()) as {
    authorizationEndpoint?: string;
    tokenEndpoint?: string;
    clientId?: string;
    clientSecret?: string;
    scopes?: string;
  };
  const authorizationEndpoint = body.authorizationEndpoint?.trim() ?? "";
  const tokenEndpoint = body.tokenEndpoint?.trim() ?? "";
  const clientId = body.clientId?.trim() ?? "";
  if (!authorizationEndpoint || !tokenEndpoint || !clientId) {
    return NextResponse.json({ code: "40000", message: "missing oauth client fields" }, { status: 400 });
  }
  await upsertUserOauthClient({
    tenantId: auth.session.tenantId,
    serverId: id,
    authorizationEndpoint,
    tokenEndpoint,
    clientId,
    clientSecret: body.clientSecret,
    scopes: body.scopes?.trim() ?? "",
  });
  const client = await getUserOauthClient(auth.session.tenantId, id);
  return NextResponse.json({ code: "00000", message: "ok", data: client });
}
