import { describe, expect, it } from "vitest";
import {
  addEdge,
  addNode,
  emptyNodeForm,
  flowEdgeKey,
  formToEdge,
  formToNode,
  nextNodeId,
  nodeToForm,
  removeEdge,
  removeNode,
  updateNode,
  validateLocal,
  type NodeFormState,
} from "./flow-editor";
import type { FlowDefinition, FlowEdge, FlowNode } from "./flow-types";

function node(id: string): FlowNode {
  return { id, type: "prompt", config: { instruction: "做点事" } };
}

const STARTER: FlowDefinition = {
  version: "1.1.0",
  nodes: [{ id: "start", type: "prompt", config: { instruction: "描述这一步要做什么" } }],
  edges: [],
};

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

function form(type: NodeFormState["type"], patch: Partial<NodeFormState>): NodeFormState {
  return { ...emptyNodeForm(type), ...patch };
}

describe("flow editor", () => {
  it("formToNodeBuildsConfigPerType", () => {
    const promptNode = formToNode(form("prompt", { instruction: "做点事" }));
    expect(promptNode.config).toEqual({ instruction: "做点事" });
    expect(promptNode).not.toHaveProperty("name");

    expect(
      formToNode(
        form("role_step", {
          agentId: "m1",
          instruction: "审一遍",
          inputRefs: " a, b ,, ",
          outputContract: "",
        }),
      ).config,
    ).toEqual({ agent_id: "m1", instruction: "审一遍", input_refs: ["a", "b"] });

    expect(
      formToNode(form("human_confirm", { summary: "", allowReturn: false, onTimeout: "fail" })).config,
    ).toEqual({ approver: "local-owner", allow_return: false, on_timeout: "fail" });

    expect(
      formToNode(
        form("condition", {
          predicate: 'last.output contains "ready"',
          trueTarget: "write",
          falseTarget: "collect",
        }),
      ).config,
    ).toEqual({
      predicate: 'last.output contains "ready"',
      true_target: "write",
      false_target: "collect",
    });

    expect(
      formToNode(
        form("artifact_out", {
          titleTemplate: "报告",
          pathTemplate: "reports/{{run_id}}.md",
          sourceNode: "write",
        }),
      ).config,
    ).toEqual({ title_template: "报告", path_template: "reports/{{run_id}}.md", source_node: "write" });

    expect(formToNode(form("prompt", { name: "   ", instruction: "做点事" }))).not.toHaveProperty("name");

    for (const draftNode of DRAFT.nodes) {
      expect(formToNode(nodeToForm(draftNode))).toEqual(draftNode);
    }
  });

  it("editorOperationsAddUpdateRemoveNodesAndEdges", () => {
    expect(nextNodeId(STARTER)).toBe("node_1");
    const twoNodes = addNode(STARTER, node("node_1"));
    expect(twoNodes.nodes.map((item) => item.id)).toEqual(["start", "node_1"]);

    const updated = updateNode(twoNodes, "start", {
      id: "start",
      type: "prompt",
      config: { instruction: "新指令" },
    });
    expect(updated.nodes[0].config.instruction).toBe("新指令");
    expect(updated.nodes[1]).toEqual(twoNodes.nodes[1]);
    expect(STARTER.nodes[0].config.instruction).toBe("描述这一步要做什么");

    expect(flowEdgeKey({ source: "a", target: "b" })).toBe("a->b");
    expect(flowEdgeKey({ source: "a", target: "b", branch: "return" })).toBe("a->b#return");

    expect(formToEdge({ source: "a", target: "b", branch: "" })).toEqual({ source: "a", target: "b" });
    expect(formToEdge({ source: "a", target: "b", branch: "true" })).toEqual({
      source: "a",
      target: "b",
      branch: "true",
    });

    const withEdge = addEdge(STARTER, { source: "start", target: "node_1" });
    expect(withEdge.edges).toHaveLength(1);
    expect(removeEdge(withEdge, "start->node_1").edges).toHaveLength(0);

    const withoutDraft = removeNode(DRAFT, "draft");
    expect(withoutDraft.nodes.map((item) => item.id)).toEqual(["collect", "confirm", "artifact"]);
    expect(withoutDraft.edges).toEqual([{ source: "confirm", target: "artifact" }]);
  });

  it("validateLocalReportsThreeChecks", () => {
    expect(validateLocal({ version: "1.1.0", nodes: [], edges: [] })).toEqual([{ key: "emptyNodes", count: 0 }]);

    const disconnected: FlowDefinition = {
      version: "1.1.0",
      nodes: [node("a"), node("b")],
      edges: [],
    };
    expect(validateLocal(disconnected)).toEqual([{ key: "entryCount", count: 2 }]);

    const cycle: FlowDefinition = {
      version: "1.1.0",
      nodes: [node("a"), node("b")],
      edges: [
        { source: "a", target: "b" },
        { source: "b", target: "a" },
      ],
    };
    expect(validateLocal(cycle)).toEqual([{ key: "entryCount", count: 0 }]);

    const dangling: FlowDefinition = { ...STARTER, edges: [{ source: "ghost", target: "start" }] };
    expect(validateLocal(dangling)).toEqual([
      { key: "entryCount", count: 0 },
      { key: "danglingEdge", count: 1 },
    ]);

    expect(validateLocal(STARTER)).toEqual([]);
    expect(validateLocal(DRAFT)).toEqual([]);
  });

  it("countsOnlyForwardEdgesAsIncomingWhenFindingEntry", () => {
    const confirmNode: FlowNode = {
      id: "confirm",
      type: "human_confirm",
      config: { approver: "local-owner" },
    };
    // 起点 → 人工确认 → 结束，人工确认带一条退回边回到起点：后端校验通过，本地不应拦住。
    const returnToEntry: FlowDefinition = {
      version: "1.1.0",
      nodes: [node("start"), confirmNode, node("end")],
      edges: [
        { source: "start", target: "confirm" },
        { source: "confirm", target: "end" },
        { source: "confirm", target: "start", branch: "return" },
      ],
    };
    expect(validateLocal(returnToEntry)).toEqual([]);

    // 假分支边指回起点，同样不算作起点的入边。
    const conditionNode: FlowNode = {
      id: "check",
      type: "condition",
      config: { predicate: 'last.output contains "ready"', true_target: "a", false_target: "start" },
    };
    const falseToEntry: FlowDefinition = {
      version: "1.1.0",
      nodes: [node("start"), conditionNode, node("a")],
      edges: [
        { source: "start", target: "check" },
        { source: "check", target: "a", branch: "true" },
        { source: "check", target: "start", branch: "false" },
      ],
    };
    expect(validateLocal(falseToEntry)).toEqual([]);

    // 假分支边指向的旁支节点没有前进入边：与后端一致，能沿任意边到达全部候选的起点才是入口。
    const sideCondition: FlowNode = { ...conditionNode, config: { ...conditionNode.config, false_target: "b" } };
    const falseToSideNode: FlowDefinition = {
      version: "1.1.0",
      nodes: [node("start"), sideCondition, node("a"), node("b")],
      edges: [
        { source: "start", target: "check" },
        { source: "check", target: "a", branch: "true" },
        { source: "check", target: "b", branch: "false" },
      ],
    };
    expect(validateLocal(falseToSideNode)).toEqual([]);

    // 退回边不会掩盖真正断开的节点：起点仍是 2 个。
    const returnPlusIsolated: FlowDefinition = {
      version: "1.1.0",
      nodes: [node("a"), node("b"), node("c")],
      edges: [
        { source: "a", target: "b" },
        { source: "b", target: "a", branch: "return" },
      ],
    };
    expect(validateLocal(returnPlusIsolated)).toEqual([{ key: "entryCount", count: 2 }]);
  });

  it("addEdgeKeepsOneCopyOfTheSameEdge", () => {
    const twoNodes: FlowDefinition = { version: "1.1.0", nodes: [node("a"), node("b")], edges: [] };
    const returnEdge: FlowEdge = { source: "a", target: "b", branch: "return" };
    expect(addEdge(addEdge(twoNodes, returnEdge), returnEdge).edges).toEqual([returnEdge]);

    // branch 不同算作另一条边。
    const defaultEdge: FlowEdge = { source: "a", target: "b" };
    expect(addEdge(addEdge(twoNodes, returnEdge), defaultEdge).edges).toEqual([returnEdge, defaultEdge]);
    expect(addEdge(addEdge(twoNodes, defaultEdge), defaultEdge).edges).toEqual([defaultEdge]);
  });
});
