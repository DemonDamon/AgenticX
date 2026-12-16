import { applyOrganizationSync } from "@agenticx/iam-core";
import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../../../lib/admin-auth";
import { parseOrganizationSyncSnapshot } from "../snapshot";

// ED-088 (B2): organization sync apply — tenant-admin triggered manual
// execution of the preview-consistent diff plan. Writes mapping rows, a
// run record (operations + preimage for rollback) and an audit event.
// No scheduler and no live Feishu pull in this slice.
export async function POST(request: Request) {
  const auth = await requireAdminScope(["user:create"]);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: "40001", message: "invalid json" }, { status: 400 });
  }

  const parsed = parseOrganizationSyncSnapshot(body);
  if (!parsed.ok) {
    return NextResponse.json(parsed.responseBody, { status: 400 });
  }

  try {
    const result = await applyOrganizationSync(auth.session.tenantId, parsed.snapshot, {
      actor: {
        kind: "user",
        tenantId: auth.session.tenantId,
        userId: auth.session.userId,
        scopes: auth.scopes,
      },
      source: parsed.snapshot.source,
    });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: {
        runId: result.runId,
        summary: result.summary,
        conflicts: result.plan.conflicts,
      },
    });
  } catch (e) {
    return NextResponse.json(
      { code: "40000", message: e instanceof Error ? e.message : "organization sync apply failed" },
      { status: 400 },
    );
  }
}
