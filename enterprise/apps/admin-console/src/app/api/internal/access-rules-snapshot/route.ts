import { NextResponse } from "next/server";

import { listPublishedAccessRules } from "../../../../lib/access-rules-store";
import { gatewayInternalUnauthorized, isGatewayInternalAuthorized } from "../../../../lib/gateway-internal-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isGatewayInternalAuthorized(request)) return gatewayInternalUnauthorized();
  try {
    const rows = await listPublishedAccessRules();
    const version = rows
      .map((row) => row.updatedAt)
      .filter(Boolean)
      .sort()
      .at(-1) ?? "";
    return NextResponse.json(
      {
        version,
        rules: rows.map((row) => ({
          id: row.id,
          tenantId: row.tenantId,
          subjectKind: row.subjectKind,
          subjectValue: row.subjectValue,
          agentChain: row.agentChain,
          resourceType: row.resourceType,
          resourceValue: row.resourceValue,
          effect: row.effect,
          allowSelfApprove: Boolean((row as { allowSelfApprove?: boolean }).allowSelfApprove),
          priority: row.priority,
        })),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: "access_rules_snapshot_failed", message: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
