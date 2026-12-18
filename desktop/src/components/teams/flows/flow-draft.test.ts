import { describe, expect, it } from "vitest";
import zhWorkspace from "../../../../locales/zh/workspace.json";
import type { TeamMember } from "../api";
import { buildDraftDefinition, matchDraftKeyword, selectDraftRoles } from "./flow-draft";
import { validateLocal } from "./flow-editor";

const memberA: TeamMember = {
  team_id: "t1",
  member_id: "m1",
  member_kind: "agent",
  avatar_id: "av-1",
  user_id: "",
  role_key: "dev",
  role_name: "开发",
  mentor_user_id: "local-owner",
  co_mentors: [],
  card_version: 2,
  card: { prompt: "v2", tools: ["a"], skills: [], brains: [] },
  card_history: [
    {
      version: 1,
      card: { prompt: "v1", tools: [], skills: [], brains: [] },
      updated_by: "local-owner",
      updated_at: "2026-12-18T08:00:00+00:00",
    },
    {
      version: 2,
      card: { prompt: "v2", tools: ["a"], skills: [], brains: [] },
      updated_by: "local-owner",
      updated_at: "2026-12-18T09:00:00+00:00",
    },
  ],
};

const reviewer: TeamMember = { ...memberA, member_id: "m2", role_key: "test-engineer", role_name: "测试" };

const texts = zhWorkspace.teams.flows.draft;

const DRAFT = {
  version: "1.1.0",
  nodes: [
    {
      id: "collect",
      type: "prompt",
      name: "收集输入",
      config: { instruction: "围绕目标收集必要的输入与上下文：写一份登录页面的测试用例" },
    },
    {
      id: "draft",
      type: "role_step",
      name: "起草",
      config: {
        agent_id: "m2",
        instruction: "以测试工程师的身份，按目标起草一份可评审的草稿：写一份登录页面的测试用例",
        output_contract: "一份可直接评审的草稿，区分事实、假设、风险与待确认项",
      },
    },
    {
      id: "confirm",
      type: "human_confirm",
      name: "人工确认",
      config: {
        approver: "local-owner",
        summary: "请确认草稿是否可以整理成产物。",
        allow_return: true,
        on_timeout: "wait",
      },
    },
    {
      id: "artifact",
      type: "artifact_out",
      name: "产物",
      config: {
        title_template: "草稿 {{date}}",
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

describe("flow draft", () => {
  it("selectsRolesByKeywordInCatalogueOrder", () => {
    expect(selectDraftRoles("写一份登录页面的测试用例")).toEqual([
      "tech-lead",
      "frontend-engineer",
      "test-engineer",
    ]);
    expect(selectDraftRoles("整理接口文档")).toEqual(["tech-lead", "backend-engineer", "tech-writer"]);
    expect(selectDraftRoles("做个东西")).toEqual(["tech-lead"]);

    expect(matchDraftKeyword("api", "call the api")).toBe(true);
    expect(matchDraftKeyword("api", "calling capitalize")).toBe(false);
    expect(matchDraftKeyword("页面", "登录页面")).toBe(true);
    expect(matchDraftKeyword("页面", "登录")).toBe(false);
  });

  it("buildsFourNodeDraftWithMatchedMemberAsDrafter", () => {
    const definition = buildDraftDefinition({
      goal: "写一份登录页面的测试用例",
      agentMembers: [memberA, reviewer],
      texts,
    });
    expect(definition).toEqual(DRAFT);
    expect(validateLocal(definition)).toEqual([]);
  });

  it("fallsBackToFirstMemberThenPromptNodeWithoutMembers", () => {
    const goal = "写一份登录页面的测试用例";

    const withFirstMember = buildDraftDefinition({ goal, agentMembers: [memberA], texts });
    const draftNode = withFirstMember.nodes.find((item) => item.id === "draft");
    expect(draftNode?.config.agent_id).toBe("m1");
    expect(draftNode?.config.instruction).toBe("以开发的身份，按目标起草一份可评审的草稿：写一份登录页面的测试用例");

    const unnamedMember = { ...memberA, role_name: " " };
    const withUnnamedMember = buildDraftDefinition({ goal, agentMembers: [unnamedMember], texts });
    expect(String(withUnnamedMember.nodes.find((item) => item.id === "draft")?.config.instruction)).toMatch(
      /^以团队成员的身份/,
    );

    const withoutMembers = buildDraftDefinition({ goal, agentMembers: [], texts });
    const promptDraft = withoutMembers.nodes.find((item) => item.id === "draft");
    expect(promptDraft?.type).toBe("prompt");
    expect(promptDraft?.config).toEqual({ instruction: "按目标起草一份可评审的草稿：写一份登录页面的测试用例" });
    expect(withoutMembers.nodes.filter((item) => item.id !== "draft")).toEqual(
      DRAFT.nodes.filter((item) => item.id !== "draft"),
    );
    expect(withoutMembers.edges).toEqual(DRAFT.edges);

    expect(() => buildDraftDefinition({ goal: "  ", agentMembers: [], texts })).toThrow(RangeError);
  });
});
