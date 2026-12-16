import { groupCapabilityIdsByKind } from "@agenticx/config";
import { and, eq, inArray } from "drizzle-orm";

import { dialectCapabilityTables, type DialectQuery } from "../capability-tables";
import { buildEnterpriseSkillBlock, type SkillPromptSource } from "../enterprise-skill-prompt";

type SkillRow = {
  id: string;
  slug: string;
  displayName: string | null;
  description: string | null;
  scanVerdict: string | null;
};

/**
 * 解析智能体绑定的 skill: 能力为目录块（focusedId: null，不加载技能正文）。
 * 只读技能表（active + published），safe 过滤由 buildEnterpriseSkillBlock 的
 * selectableSkills 谓词收口；无命中返回 null，提示与未绑定时一致。
 */
export async function loadAgentSkillBlock(
  tenantId: string,
  capabilityIds: readonly string[],
): Promise<string | null> {
  const ids = groupCapabilityIdsByKind(capabilityIds).skill;
  if (ids.length === 0) return null;
  const tables = await dialectCapabilityTables();
  const query = tables.db as unknown as DialectQuery;
  const rows = (await query
    .select({
      id: tables.skills.id,
      slug: tables.skills.slug,
      displayName: tables.skills.displayName,
      description: tables.skills.description,
      scanVerdict: tables.skills.scanVerdict,
    })
    .from(tables.skills)
    .where(
      and(
        eq(tables.skills.tenantId, tenantId),
        eq(tables.skills.status, "active"),
        eq(tables.skills.shelfStatus, "published"),
        inArray(tables.skills.id, ids),
      ),
    )) as SkillRow[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const catalog: SkillPromptSource[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) {
      console.warn("room.agent.skill_missing", { id, tenantId });
      continue;
    }
    catalog.push({
      id: `skill:${row.id}`,
      displayName: row.displayName || row.slug,
      description: row.description ?? "",
      scanVerdict: (row.scanVerdict ?? null) as SkillPromptSource["scanVerdict"],
      status: "active",
      shelfStatus: "published",
      optedOut: false,
      body: null,
    });
  }
  return buildEnterpriseSkillBlock({ catalog, focusedId: null });
}
