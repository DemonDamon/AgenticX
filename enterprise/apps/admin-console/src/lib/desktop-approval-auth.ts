import { getAdminUser, hasEveryScope, touchPatLastUsed, verifyPat } from "@agenticx/iam-core";
import { NextResponse } from "next/server";

import { gatewayInternalUnauthorized, isGatewayInternalAuthorized } from "./gateway-internal-auth";

export type DesktopApprovalActor = {
  tenantId: string;
  userId: string;
  canApprove: boolean;
};

function unauthorized(): NextResponse {
  return NextResponse.json({ code: "40101", message: "unauthorized" }, { status: 401 });
}

function forbidden(message: string, status = 403): NextResponse {
  return NextResponse.json({ code: status === 403 ? "40300" : "40301", message }, { status });
}

export async function requireDesktopApprovalActor(
  request: Request,
): Promise<{ ok: true; actor: DesktopApprovalActor } | { ok: false; response: NextResponse }> {
  if (!isGatewayInternalAuthorized(request)) {
    return { ok: false, response: gatewayInternalUnauthorized() };
  }
  const pat = (request.headers.get("x-agx-pat") ?? "").trim();
  if (!pat.startsWith("agx-pat-")) {
    return { ok: false, response: unauthorized() };
  }
  const verified = await verifyPat(pat);
  if (!verified) {
    return { ok: false, response: unauthorized() };
  }
  const scopes = Array.isArray(verified.scopes) ? verified.scopes.map(String) : [];
  if (!scopes.includes("desktop:managed")) {
    return {
      ok: false,
      response: NextResponse.json({ code: "40301", message: "desktop:managed required" }, { status: 403 }),
    };
  }
  const user = await getAdminUser(verified.tenantId, verified.userId);
  if (!user || user.status !== "active") {
    return { ok: false, response: forbidden("forbidden") };
  }
  void Promise.resolve(touchPatLastUsed(verified.id)).catch(() => {});
  return {
    ok: true,
    actor: {
      tenantId: verified.tenantId,
      userId: verified.userId,
      canApprove: hasEveryScope(user.scopes, ["policy:publish"]),
    },
  };
}
