import { appendEvalDatasetItems, listEvalDatasetItems, type EvalItemInput } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../../../../lib/admin-auth";
import { parseEvalItems } from "../../../../../../../lib/ma/eval-dataset-parse";
import { assertKeys, evalErrorResponse, fail, ok, readAdminJson, requiredTenantId } from "../../../shared";

export const dynamic = "force-dynamic";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fromBodyItem(value: unknown): EvalItemInput {
  if (!isRecord(value) || typeof value.query !== "string") {
    throw Object.assign(new Error("第 1 条：缺少 query"), { name: "EvalValidationError" });
  }
  return {
    query: value.query,
    expectedAnswer: typeof value.expected_answer === "string" ? value.expected_answer : null,
    expectedToolTrace: Array.isArray(value.expected_tool_trace) ? value.expected_tool_trace.map(String) : null,
    tags: Array.isArray(value.tags) ? value.tags.map(String) : [],
    sourceSessionId: typeof value.source_session_id === "string" ? value.source_session_id : null,
  };
}

export async function GET(_request: Request, context: { params: Promise<{ datasetId: string }> }) {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  try {
    const { datasetId } = await context.params;
    const items = await listEvalDatasetItems(requiredTenantId(), datasetId);
    return ok({ items });
  } catch (error) {
    return evalErrorResponse(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ datasetId: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const { datasetId } = await context.params;
    const body = await readAdminJson(request);
    assertKeys(body, ["items", "format", "text"]);
    let inputs: EvalItemInput[] = [];
    if (typeof body.text === "string") {
      const format = body.format;
      if (format !== "json" && format !== "jsonl" && format !== "csv") {
        return fail(400, "不支持的文件格式");
      }
      const parsed = parseEvalItems(format, body.text);
      if (parsed.errors.length > 0) return fail(400, parsed.errors[0] ?? "解析失败", { errors: parsed.errors });
      inputs = parsed.items.map((item) => ({
        query: item.query,
        expectedAnswer: item.expected_answer,
        expectedToolTrace: item.expected_tool_trace,
        tags: item.tags,
      }));
    } else if (Array.isArray(body.items)) {
      inputs = body.items.map(fromBodyItem);
    } else {
      return fail(400, "请提供用例或文件内容");
    }
    const items = await appendEvalDatasetItems(requiredTenantId(), datasetId, inputs);
    return ok({ items });
  } catch (error) {
    return evalErrorResponse(error);
  }
}
