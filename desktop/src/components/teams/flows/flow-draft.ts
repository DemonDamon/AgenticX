import type { FlowDefinition } from "./flow-types";

export const DRAFT_ROLE_KEYWORDS: ReadonlyArray<{ role_key: string; keywords: readonly string[] }> = [
  { role_key: "product-manager", keywords: ["产品", "需求", "prd", "用户故事", "原型"] },
  { role_key: "tech-lead", keywords: [] },
  { role_key: "frontend-engineer", keywords: ["前端", "页面", "界面", "ui", "交互", "组件", "小程序", "桌面端"] },
  { role_key: "backend-engineer", keywords: ["后端", "服务端", "接口", "api", "数据库", "微服务", "sdk", "插件"] },
  { role_key: "api-designer", keywords: ["接口定义", "openapi", "swagger", "契约", "协议", "graphql", "proto"] },
  { role_key: "test-engineer", keywords: ["测试", "质量", "用例", "回归", "缺陷", "bug", "验收"] },
  { role_key: "data-analyst", keywords: ["数据", "指标", "报表", "统计", "数仓", "etl", "看板", "dashboard"] },
  { role_key: "tech-writer", keywords: ["文档", "手册", "教程", "知识库", "faq", "wiki"] },
];

/** 与后端 assistant._match_keyword 相同：纯 ASCII 关键词按单词边界匹配，其余按子串匹配。 */
export function matchDraftKeyword(keyword: string, goalLower: string): boolean {
  if (/^[\x00-\x7F]*$/.test(keyword)) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(goalLower);
  }
  return goalLower.includes(keyword);
}

export function selectDraftRoles(goal: string): string[] {
  const goalLower = goal.toLowerCase();
  return DRAFT_ROLE_KEYWORDS.filter(
    (entry) => entry.role_key === "tech-lead" || entry.keywords.some((keyword) => matchDraftKeyword(keyword, goalLower)),
  ).map((entry) => entry.role_key);
}

export type DraftTexts = {
  collectName: string;
  collectInstruction: string;
  draftName: string;
  draftRoleInstruction: string;
  draftPromptInstruction: string;
  outputContract: string;
  confirmName: string;
  confirmSummary: string;
  artifactName: string;
  artifactTitle: string;
  defaultRoleName: string;
  roles: Record<string, string>;
};

function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
}

export function buildDraftDefinition(args: {
  goal: string;
  agentMembers: ReadonlyArray<{ member_id: string; role_key: string; role_name: string }>;
  texts: DraftTexts;
}): FlowDefinition {
  const goal = args.goal.trim();
  if (!goal) throw new RangeError("goal is required");

  // 按选出的岗位顺序找第一个 role_key 相符的 agent 成员；都没有时退回第一个成员。
  const roles = selectDraftRoles(goal);
  const matched = roles
    .map((role) => ({ role, member: args.agentMembers.find((member) => member.role_key === role) }))
    .find((entry) => entry.member);
  const drafter = matched?.member ?? args.agentMembers[0];
  const roleName = drafter
    ? matched
      ? args.texts.roles[matched.role] ?? ""
      : drafter.role_name.trim() || args.texts.defaultRoleName
    : "";

  const texts = args.texts;
  return {
    version: "1.1.0",
    nodes: [
      {
        id: "collect",
        type: "prompt",
        name: texts.collectName,
        config: { instruction: fill(texts.collectInstruction, { goal }) },
      },
      drafter
        ? {
            id: "draft",
            type: "role_step",
            name: texts.draftName,
            config: {
              agent_id: drafter.member_id,
              instruction: fill(texts.draftRoleInstruction, { role: roleName, goal }),
              output_contract: texts.outputContract,
            },
          }
        : {
            id: "draft",
            type: "prompt",
            name: texts.draftName,
            config: { instruction: fill(texts.draftPromptInstruction, { goal }) },
          },
      {
        id: "confirm",
        type: "human_confirm",
        name: texts.confirmName,
        config: {
          approver: "local-owner",
          summary: texts.confirmSummary,
          allow_return: true,
          on_timeout: "wait",
        },
      },
      {
        id: "artifact",
        type: "artifact_out",
        name: texts.artifactName,
        config: {
          title_template: texts.artifactTitle,
          path_template: "drafts/{{date}}/{{flow_id}}.md",
          source_node: "draft",
        },
      },
    ],
    edges: [
      { source: "collect", target: "draft" },
      { source: "draft", target: "confirm" },
      { source: "confirm", target: "artifact" },
      { source: "confirm", target: "draft", branch: "return" },
    ],
  };
}
