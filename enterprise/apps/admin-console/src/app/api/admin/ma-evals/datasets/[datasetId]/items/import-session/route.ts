import { appendEvalDatasetItems, getMaSession, listMaSessionEvents } from "@agenticx/iam-core";

import { requireAdminScope } from "../../../../../../../../lib/admin-auth";
import { assertKeys, evalErrorResponse, fail, ok, readAdminJson, requiredTenantId, textOf } from "../../../../shared";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ datasetId: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const { datasetId } = await context.params;
    const body = await readAdminJson(request);
    assertKeys(body, ["session_id", "use_answer_as_expected"]);
    const sessionId = typeof body.session_id === "string" ? body.session_id.trim() : "";
    if (!sessionId) return fail(400, "请填写会话");
    const tenantId = requiredTenantId();
    const session = await getMaSession(tenantId, sessionId);
    if (!session) return fail(404, "会话不存在");
    const events = [];
    let afterSeq = 0;
    for (;;) {
      const page = await listMaSessionEvents(tenantId, sessionId, { afterSeq, limit: 500 });
      events.push(...page.items);
      if (page.nextAfterSeq == null || page.items.length === 0) break;
      afterSeq = page.nextAfterSeq;
    }
    const user = events.find((item) => item.type === "user.message");
    const query = user ? textOf(user.event) : "";
    if (!query) return fail(400, "该会话没有用户消息");
    let expectedAnswer: string | null = null;
    if (body.use_answer_as_expected === true) {
      const answers = events.filter((item) => item.type === "agent.message" && item.threadId == null);
      const last = answers[answers.length - 1];
      expectedAnswer = last ? textOf(last.event) : null;
    }
    const items = await appendEvalDatasetItems(tenantId, datasetId, [
      { query, expectedAnswer, sourceSessionId: session.id },
    ]);
    return ok({ items });
  } catch (error) {
    return evalErrorResponse(error);
  }
}
