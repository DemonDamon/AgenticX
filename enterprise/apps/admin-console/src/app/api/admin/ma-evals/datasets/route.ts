import { createEvalDataset, listEvalDatasets } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../../lib/admin-auth";
import { assertKeys, evalErrorResponse, ok, readAdminJson, requiredTenantId } from "../shared";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  try {
    const datasets = await listEvalDatasets(requiredTenantId());
    return ok({ datasets });
  } catch (error) {
    return evalErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const body = await readAdminJson(request);
    assertKeys(body, ["name", "description"]);
    const dataset = await createEvalDataset(
      requiredTenantId(),
      { name: String(body.name ?? ""), description: body.description == null ? null : String(body.description) },
      auth.session.userId,
    );
    return ok({ dataset });
  } catch (error) {
    return evalErrorResponse(error);
  }
}
