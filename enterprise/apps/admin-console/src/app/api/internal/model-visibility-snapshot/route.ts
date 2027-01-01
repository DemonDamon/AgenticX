import { listAdminUsers, listDepartmentAncestorIds, listDepartmentsFlat } from "@agenticx/iam-core";
import { NextResponse } from "next/server";

import { gatewayInternalUnauthorized, isGatewayInternalAuthorized } from "../../../../lib/gateway-internal-auth";
import { resolveTenantId } from "../../../../lib/metering-service";
import { listAllEnabledModelIds } from "../../../../lib/model-providers-store";
import { buildModelVisibilitySnapshot } from "../../../../lib/model-visibility-snapshot";
import { listAllAssignments } from "../../../../lib/user-models-store";
import { listVirtualModelsInternal } from "../../../../lib/virtual-models-store";

export const dynamic = "force-dynamic";

async function listAllTenantUsers(tenantId: string) {
  const users: Array<{ id: string; email: string; deptId: string | null }> = [];
  let offset = 0;
  const limit = 200;
  for (;;) {
    const page = await listAdminUsers(tenantId, { limit, offset });
    for (const item of page.items) {
      users.push({ id: item.id, email: item.email, deptId: item.deptId });
    }
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) break;
  }
  return users;
}

export async function GET(request: Request) {
  if (!isGatewayInternalAuthorized(request)) return gatewayInternalUnauthorized();
  try {
    const url = new URL(request.url);
    const tenantId = url.searchParams.get("tenant_id")?.trim() || resolveTenantId();
    const [allEnabledIds, userVisibleMap, departments, users, virtualModels] = await Promise.all([
      listAllEnabledModelIds(),
      listAllAssignments(),
      listDepartmentsFlat(tenantId),
      listAllTenantUsers(tenantId),
      listVirtualModelsInternal(),
    ]);
    const ancestorChainByDept: Record<string, string[]> = {};
    for (const dept of departments) {
      ancestorChainByDept[dept.id] = await listDepartmentAncestorIds(tenantId, dept.id);
    }
    const snapshot = buildModelVisibilitySnapshot({
      tenantId,
      allEnabledIds,
      userVisibleMap,
      departments: departments.map((dept) => ({ id: dept.id })),
      users,
      ancestorChainByDept,
      virtualModels: virtualModels.map((vm) => ({
        name: vm.name,
        enabled: vm.enabled,
        targets: vm.targets.map((target) => ({ model: target.model })),
      })),
    });
    return NextResponse.json(snapshot, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { error: "model_visibility_snapshot_failed", message: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
