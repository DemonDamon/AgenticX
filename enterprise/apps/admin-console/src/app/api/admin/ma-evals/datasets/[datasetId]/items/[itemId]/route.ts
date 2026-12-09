import { deleteEvalDatasetItem, updateEvalDatasetItem } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../../../../../lib/admin-auth";
import { assertKeys, evalErrorResponse, ok, readAdminJson, requiredTenantId } from "../../../../shared";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ datasetId: string; itemId: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const { datasetId, itemId } = await context.params;
    const body = await readAdminJson(request);
    assertKeys(body, ["query", "expected_answer", "expected_tool_trace", "tags"]);
    const item = await updateEvalDatasetItem(requiredTenantId(), datasetId, itemId, {
      ...(body.query === undefined ? {} : { query: String(body.query) }),
      ...(body.expected_answer === undefined
        ? {}
        : { expectedAnswer: body.expected_answer == null ? null : String(body.expected_answer) }),
      ...(body.expected_tool_trace === undefined
        ? {}
        : { expectedToolTrace: Array.isArray(body.expected_tool_trace) ? body.expected_tool_trace.map(String) : null }),
      ...(body.tags === undefined ? {} : { tags: Array.isArray(body.tags) ? body.tags.map(String) : [] }),
    });
    return ok({ item });
  } catch (error) {
    return evalErrorResponse(error);
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ datasetId: string; itemId: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const { datasetId, itemId } = await context.params;
    await deleteEvalDatasetItem(requiredTenantId(), datasetId, itemId);
    return ok({ deleted: true });
  } catch (error) {
    return evalErrorResponse(error);
  }
}
