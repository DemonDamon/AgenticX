import { deleteEvalDataset, listEvalDatasets, updateEvalDataset } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../../../lib/admin-auth";
import { assertKeys, evalErrorResponse, ok, readAdminJson, requiredTenantId } from "../../shared";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ datasetId: string }> }) {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  try {
    const { datasetId } = await context.params;
    const datasets = await listEvalDatasets(requiredTenantId());
    const dataset = datasets.find((item) => item.id === datasetId);
    if (!dataset) return evalErrorResponse(Object.assign(new Error("评测集不存在"), { name: "EvalDatasetNotFoundError" }));
    return ok({ dataset });
  } catch (error) {
    return evalErrorResponse(error);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ datasetId: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const { datasetId } = await context.params;
    const body = await readAdminJson(request);
    assertKeys(body, ["name", "description"]);
    const dataset = await updateEvalDataset(requiredTenantId(), datasetId, {
      ...(body.name === undefined ? {} : { name: String(body.name) }),
      ...(body.description === undefined ? {} : { description: body.description == null ? null : String(body.description) }),
    });
    return ok({ dataset });
  } catch (error) {
    return evalErrorResponse(error);
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ datasetId: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const { datasetId } = await context.params;
    await deleteEvalDataset(requiredTenantId(), datasetId);
    return ok({ deleted: true });
  } catch (error) {
    return evalErrorResponse(error);
  }
}
