import { NextResponse } from "next/server";
import { requireAdminScope } from "../../../../../lib/admin-auth";
import { getWorkflow, updateWorkflow } from "../../../../../lib/workflows-store";

const MIGRATE_HINT = "请先执行 pnpm --filter @agenticx/db-schema db:migrate";

function isMissingWorkflowsTable(message: string): boolean {
  return /enterprise_workflows|relation\s+"?[A-Za-z0-9_]+"?\s+does\s+not\s+exist/i.test(message);
}

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  try {
    const { id } = await context.params;
    const workflow = await getWorkflow(id);
    if (!workflow) {
      return NextResponse.json({ code: "40400", message: "工作流不存在" }, { status: 404 });
    }
    return NextResponse.json({ code: "00000", message: "ok", data: { workflow } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed to load workflow";
    return NextResponse.json(
      { code: "50000", message: isMissingWorkflowsTable(message) ? MIGRATE_HINT : message },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const workflow = await updateWorkflow(id, {
      displayName: typeof body.displayName === "string" ? body.displayName : undefined,
      description: typeof body.description === "string" ? body.description : undefined,
      definition: body.definition,
      status: body.status === "active" || body.status === "disabled" ? body.status : undefined,
    });
    return NextResponse.json({ code: "00000", message: "ok", data: { workflow } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "update failed";
    if (message === "workflow not found") {
      return NextResponse.json({ code: "40400", message: "工作流不存在" }, { status: 404 });
    }
    if (isMissingWorkflowsTable(message)) {
      return NextResponse.json({ code: "50000", message: MIGRATE_HINT }, { status: 500 });
    }
    return NextResponse.json({ code: "40000", message }, { status: 400 });
  }
}
