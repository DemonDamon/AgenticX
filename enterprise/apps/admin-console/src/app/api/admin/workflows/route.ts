import { NextResponse } from "next/server";
import { requireAdminScope } from "../../../../lib/admin-auth";
import { createWorkflow, listWorkflows } from "../../../../lib/workflows-store";

const MIGRATE_HINT = "请先执行 pnpm --filter @agenticx/db-schema db:migrate";

function isMissingWorkflowsTable(message: string): boolean {
  return /enterprise_workflows|relation\s+"?[A-Za-z0-9_]+"?\s+does\s+not\s+exist/i.test(message);
}

export async function GET() {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  try {
    const workflows = await listWorkflows();
    return NextResponse.json({ code: "00000", message: "ok", data: { workflows } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed to load workflows";
    return NextResponse.json(
      { code: "50000", message: isMissingWorkflowsTable(message) ? MIGRATE_HINT : message },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as {
      slug?: string;
      displayName?: string;
      description?: string;
      definition?: unknown;
      status?: "active" | "disabled";
    };
    if (!body.slug?.trim()) {
      return NextResponse.json({ code: "40000", message: "slug required" }, { status: 400 });
    }
    const workflow = await createWorkflow({
      slug: body.slug.trim(),
      displayName: body.displayName,
      description: body.description,
      definition: body.definition,
      status: body.status,
    });
    return NextResponse.json({ code: "00000", message: "ok", data: { workflow } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "create failed";
    if (isMissingWorkflowsTable(message)) {
      return NextResponse.json({ code: "50000", message: MIGRATE_HINT }, { status: 500 });
    }
    return NextResponse.json({ code: "40000", message }, { status: 400 });
  }
}
