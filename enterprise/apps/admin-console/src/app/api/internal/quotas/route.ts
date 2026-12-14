import { listTenantMaAgentQuotas } from "@agenticx/iam-core";
import { NextResponse } from "next/server";

import { buildConsumerQuotaSnapshot } from "../../../../lib/consumer-quota-snapshot";
import { gatewayInternalUnauthorized, isGatewayInternalAuthorized } from "../../../../lib/gateway-internal-auth";
import { quotaTimeZone, resolveTenantId } from "../../../../lib/metering-service";
import { getQuotaConfig } from "../../../../lib/token-quota-store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isGatewayInternalAuthorized(request)) return gatewayInternalUnauthorized();
  try {
    const quota = await getQuotaConfig();
    const tenantId = resolveTenantId();
    const maQuotas = await listTenantMaAgentQuotas(tenantId);
    const aggregatedAt = [quota.updatedAt ?? "", ...maQuotas.map((q) => q.updatedAt)].sort().at(-1) ?? "";
    const consumerV1 = buildConsumerQuotaSnapshot({
      tenantId,
      timeZone: quotaTimeZone(),
      aggregatedAt,
      agentLimits: quota.agentLimits,
      quotas: maQuotas,
    });
    const legacyQuota: Record<string, unknown> = { ...quota };
    delete legacyQuota.agentLimits;
    return NextResponse.json(
      { ...legacyQuota, consumerV1 },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return NextResponse.json(
      { error: "quotas_bundle_failed", message: e instanceof Error ? e.message : String(e) },
      { status: 500 }
    );
  }
}
