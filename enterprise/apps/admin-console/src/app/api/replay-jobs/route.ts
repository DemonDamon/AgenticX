import { NextResponse } from "next/server";
import { ulid } from "ulid";
import { requireAdminScope } from "../../../lib/admin-auth";
import { queryAudit, buildAuditActor } from "../../../lib/audit-service";
import { replayAccessRules, replayRouting, type DraftVirtualModel } from "../../../lib/history-replay";
import { saveReplayJob } from "../../../lib/replay-jobs";
import type { AccessEvalRule } from "../../../lib/access-rules-eval";
import { listAccessRules } from "../../../lib/access-rules-store";

export async function POST(request: Request) {
  const guard = await requireAdminScope(["policy:read"]);
  if (!guard.ok) return guard.response;
  const body = (await request.json().catch(() => ({}))) as {
    kind?: string;
    draftAccessRules?: AccessEvalRule[];
    draftVirtualModels?: DraftVirtualModel[];
  };
  const actor = await buildAuditActor(guard.session, guard.scopes);
  const queried = await queryAudit(actor, { tenant_id: guard.session.tenantId, limit: 1000, offset: 0 });
  const events = queried.data?.items ?? [];
  const id = ulid();
  if (body.kind === "routing") {
    const result = replayRouting(events, body.draftVirtualModels ?? []);
    saveReplayJob(id, result);
    return NextResponse.json({ code: "00000", data: { id, result } });
  }
  const published = (await listAccessRules(guard.session.tenantId))
    .filter((row) => row.status === "published")
    .map((row) => ({
      id: row.id,
      tenantId: row.tenantId,
      subjectKind: row.subjectKind,
      subjectValue: row.subjectValue,
      agentChain: row.agentChain,
      resourceType: row.resourceType,
      resourceValue: row.resourceValue,
      effect: row.effect,
      priority: row.priority,
    }));
  const result = replayAccessRules(events, published, body.draftAccessRules ?? published, guard.session.tenantId);
  saveReplayJob(id, result);
  return NextResponse.json({ code: "00000", data: { id, result } });
}
