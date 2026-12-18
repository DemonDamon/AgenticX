import { NextResponse } from "next/server";
import { listAuthzEpochs } from "@agenticx/iam-core";
import { gatewayInternalUnauthorized, isGatewayInternalAuthorized } from "../../../../lib/gateway-internal-auth";

export const dynamic = "force-dynamic";

/** ED-132 授权版本快照：网关按用户 azv 强校验在途 Bearer（仅 azv>0 行）。 */
export async function GET(request: Request) {
  if (!isGatewayInternalAuthorized(request)) return gatewayInternalUnauthorized();
  try {
    const snapshot = await listAuthzEpochs();
    return NextResponse.json(snapshot, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return NextResponse.json(
      { error: "authz_epochs_snapshot_failed", message: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
