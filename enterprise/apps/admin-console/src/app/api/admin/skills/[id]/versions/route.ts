import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../../../lib/admin-auth";
import { listSkillVersions } from "../../../../../../lib/skill-versions-store";

/** ED-091（层 R）：版本历史列表。只读，不触发任何版本写入。 */
export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminScope(["provider:read"]);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  try {
    const versions = await listSkillVersions(id);
    return NextResponse.json({ code: "00000", message: "ok", data: { skillId: id, versions } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed to load skill versions";
    if (message === "skill not found") {
      return NextResponse.json({ code: "40400", message }, { status: 404 });
    }
    return NextResponse.json({ code: "50000", message }, { status: 500 });
  }
}
