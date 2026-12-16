import { previewOrganizationSync } from "@agenticx/iam-core";
import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../../../lib/admin-auth";
import { parseOrganizationSyncSnapshot } from "../snapshot";

// ED-088 (B2): organization sync preview — tenant-admin triggered,
// computes the diff plan only. Zero writes (store preview loads state
// and runs the pure diff; the apply endpoint is the only write surface).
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
    const plan = await previewOrganizationSync(auth.session.tenantId, parsed.snapshot);
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: {
        summary: plan.summary,
        operations: plan.operations,
        mappingWrites: plan.mappingWrites,
        conflicts: plan.conflicts,
      },
    });
  } catch (e) {
    return NextResponse.json(
      { code: "40000", message: e instanceof Error ? e.message : "organization sync preview failed" },
      { status: 400 },
    );
  }
}
