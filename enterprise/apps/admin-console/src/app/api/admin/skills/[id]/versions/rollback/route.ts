import { NextResponse } from "next/server";

import { requireAdminScope } from "../../../../../../../lib/admin-auth";
import {
  rollbackSkillVersion,
  SkillVersionConflictError,
  SkillVersionError,
  SkillVersionPlatformCopyBlockedError,
} from "../../../../../../../lib/skill-versions-store";

/**
 * ED-091（层 R）：版本回退 = 指针切换（D3）。资格/扫描门与乐观校验在
 * 存储层经层 P 判定；审批重走未裁决（D4），本路由不虚构审批流程。
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;

  let body: { targetVersion?: unknown; expectedCurrentVersion?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ code: "40000", message: "invalid JSON body" }, { status: 400 });
  }
  if (typeof body.targetVersion !== "string" || body.targetVersion.trim() === "") {
    return NextResponse.json({ code: "40000", message: "targetVersion required" }, { status: 400 });
  }
  const expectedCurrentVersion =
    typeof body.expectedCurrentVersion === "string" && body.expectedCurrentVersion.trim() !== ""
      ? body.expectedCurrentVersion.trim()
      : undefined;

  try {
    const result = await rollbackSkillVersion(id, {
      targetVersion: body.targetVersion.trim(),
      expectedCurrentVersion,
    });
    return NextResponse.json({ code: "00000", message: "ok", data: result });
  } catch (error) {
    if (error instanceof SkillVersionPlatformCopyBlockedError) {
      return NextResponse.json({ code: "40300", message: error.message }, { status: 403 });
    }
    if (error instanceof SkillVersionConflictError) {
      return NextResponse.json(
        {
          code: "40900",
          message: error.message,
          data: {
            currentVersion: error.currentVersion ?? null,
            expectedVersion: error.expectedVersion ?? null,
          },
        },
        { status: 409 },
      );
    }
    if (error instanceof SkillVersionError) {
      return NextResponse.json({ code: "40000", message: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : "skill version rollback failed";
    if (message === "skill not found") {
      return NextResponse.json({ code: "40400", message }, { status: 404 });
    }
    return NextResponse.json({ code: "40000", message }, { status: 400 });
  }
}
