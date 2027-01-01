import { NextResponse } from "next/server";

import { listEnabledExternalIssuersInternal } from "../../../../lib/external-issuers-store";
import { gatewayInternalUnauthorized, isGatewayInternalAuthorized } from "../../../../lib/gateway-internal-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isGatewayInternalAuthorized(request)) return gatewayInternalUnauthorized();
  try {
    const rows = await listEnabledExternalIssuersInternal();
    return NextResponse.json(
      {
        issuers: rows.map((row) => ({
          issuer: row.issuer,
          jwks_url: row.jwksUrl,
          audience: row.audience,
          algorithms: row.algorithms,
          claims: row.claims,
        })),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      {
        error: "external_issuers_snapshot_failed",
        message: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
