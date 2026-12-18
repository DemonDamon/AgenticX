import { describe, expect, it } from "vitest";
import { flowNodeStatus, toPaneGraphState } from "./flow-graph";
import type { FlowDefinition, FlowNodeRun, FlowRun } from "./flow-types";

const DRAFT: FlowDefinition = {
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

const RUN_BASE = {
  run_id: "r1",
  team_id: "t1",
  flow_id: "f1",
  flow_version: "1.1.0",
  definition: DRAFT,
  artifact_refs: [],
  returns: [],
  error: null,
  created_by: "local-owner",
  created_at: "2026-12-18T08:00:00+00:00",
  updated_at: "2026-12-18T08:00:01+00:00",
};

function nr(status: FlowNodeRun["status"], attempts = 1): FlowNodeRun {
  return {
    status,
    attempts,
    output_summary: null,
    started_at: "2026-12-18T08:00:00+00:00",
    ended_at: status === "running" ? null : "2026-12-18T08:00:01+00:00",
    decision: null,
  };
}

const runRunning: FlowRun = {
  ...RUN_BASE,
  status: "running",
  current_node_id: "collect",
  node_runs: { collect: nr("running") },
};

const runWaiting: FlowRun = {
  ...RUN_BASE,
  status: "waiting_human",
  current_node_id: "confirm",
  node_runs: { collect: nr("succeeded"), draft: nr("succeeded"), confirm: nr("running") },
};

describe("flow graph mapping", () => {
  it("mapsDefinitionToPaneGraphState", () => {
    const result = toPaneGraphState({ definition: DRAFT, run: null, selectedNodeId: "draft" });
    expect(Object.keys(result.nodes)).toEqual(["collect", "draft", "confirm", "artifact"]);
    expect(result.nodes.draft).toEqual({
      id: "draft",
      kind: "role_step",
      label: "起草 · role_step",
      status: "pending",
      view_role: "task",
      meta: { name: "起草" },
    });
    expect(result.nodes.collect.label).toBe("收集输入 · prompt");
    expect(result.edges.map((edge) => edge.id)).toEqual([
      "collect->draft",
      "draft->confirm",
      "confirm->artifact",
      "confirm->draft#return",
    ]);
    expect(result.edges.map((edge) => edge.label)).toEqual([undefined, undefined, undefined, "return"]);
    expect(result.edges.map((edge) => edge.kind)).toEqual(["depends", "depends", "artifact", "depends"]);
    expect(result.edges.map((edge) => [edge.source, edge.target])).toEqual(
      DRAFT.edges.map((edge) => [edge.source, edge.target]),
    );
    expect(result.runId).toBeNull();
    expect(result.projection).toBeNull();
    expect(result.selectedNodeIds).toEqual(["draft"]);
  });

  it("mapsRunNodeStatusToCanvasStatus", () => {
    expect(flowNodeStatus(null, "collect")).toBe("pending");
    expect(flowNodeStatus(runRunning, "collect")).toBe("running");
    expect(flowNodeStatus(runRunning, "draft")).toBe("pending");
    expect(["collect", "draft", "confirm", "artifact"].map((id) => flowNodeStatus(runWaiting, id))).toEqual([
      "done",
      "done",
      "blocked",
      "pending",
    ]);

    const mixed: FlowRun = {
      ...runRunning,
      node_runs: { a: nr("rejected"), b: nr("failed"), c: nr("cancelled"), d: nr("succeeded") },
    };
    expect(["a", "b", "c", "d"].map((id) => flowNodeStatus(mixed, id))).toEqual([
      "failed",
      "failed",
      "cancelled",
      "done",
    ]);
  });
});
