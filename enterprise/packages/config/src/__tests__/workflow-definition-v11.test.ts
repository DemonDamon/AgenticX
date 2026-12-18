import { describe, expect, it } from "vitest";

import {
  WORKFLOW_INSTRUCTION_MAX,
  WORKFLOW_NODE_MAX,
  validateWorkflowDefinition,
} from "../workflow-definition";

function prompt(id: string, instruction = "做点事", extra: Record<string, unknown> = {}) {
  return { id, type: "prompt", config: { instruction }, ...extra };
}

function roleStep(id: string, config: Record<string, unknown> = {}) {
  return { id, type: "role_step", config: { agent_id: "reviewer", instruction: "审一遍", ...config } };
}

function humanConfirm(id: string, config: Record<string, unknown> = {}) {
  return { id, type: "human_confirm", config: { approver: "mentor", ...config } };
}

function condition(id: string, trueTarget: string, falseTarget: string) {
  return {
    id,
    type: "condition",
    config: { predicate: "ok", true_target: trueTarget, false_target: falseTarget },
  };
}

function artifactOut(id: string, sourceNode: string) {
  return {
    id,
    type: "artifact_out",
    config: { title_template: "报告", path_template: "reports/out.md", source_node: sourceNode },
  };
}

function edge(source: string, target: string, branch?: "true" | "false" | "return") {
  return branch === undefined ? { source, target } : { source, target, branch };
}

function v11(nodes: unknown[], edges: unknown[] = []) {
  return { version: "1.1.0", nodes, edges };
}

function errorsOf(input: unknown): string {
  const result = validateWorkflowDefinition(input);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected failure");
  return result.errors.join(";");
}

function definitionOf(input: unknown) {
  const result = validateWorkflowDefinition(input);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("expected ok");
  expect(result.definition.version).toBe("1.1.0");
  if (result.definition.version !== "1.1.0") throw new Error("expected v1.1.0");
  return result.definition;
}

/** AC-1.1 的合法 v1.1 流程：prompt -> condition -> role_step -> human_confirm -> artifact_out。 */
function reportFlowNodes(): unknown[] {
  return [
    prompt("collect"),
    condition("check", "write", "collect"),
    roleStep("write"),
    humanConfirm("gate"),
    artifactOut("save", "write"),
  ];
}

function reportFlowEdges(): unknown[] {
  return [
    edge("collect", "check"),
    edge("check", "write", "true"),
    edge("check", "collect", "false"),
    edge("write", "gate"),
    edge("gate", "save"),
    edge("gate", "write", "return"),
  ];
}

describe("validateWorkflowDefinition (v1.1.0)", () => {
  it("rejects every version except 1.0.0 and 1.1.0", () => {
    const flow = { version: "1.1.0", nodes: reportFlowNodes(), edges: reportFlowEdges() };
    expect(validateWorkflowDefinition(flow).ok).toBe(true);
    for (const version of ["2.0.0", "1.1", "1.0", "1.1.0 ", 1, null, undefined]) {
      expect(errorsOf({ ...flow, version }), String(version)).toContain("工作流定义版本不合法");
    }
  });

  it("rejects a branch-bearing edge under version 1.0.0", () => {
    for (const branch of ["true", "false", "return"] as const) {
      expect(
        validateWorkflowDefinition({
          version: "1.0.0",
          nodes: [prompt("a"), prompt("b")],
          edges: [{ source: "a", target: "b", branch }],
        }),
      ).toEqual({ ok: false, errors: ["边 a -> b 不支持 branch"] });
    }
  });

  it("rejects wrong node counts, malformed ids and duplicate ids under 1.1.0", () => {
    expect(errorsOf(v11([]))).toContain("工作流节点数量须为 1 至 20 个，实际 0 个");
    const chain = (count: number) => {
      const nodes = Array.from({ length: count }, (_, i) => prompt(`step_${i}`));
      const edges = nodes.slice(0, -1).map((node, i) => edge(node.id, nodes[i + 1]!.id));
      return v11(nodes, edges);
    };
    expect(errorsOf(chain(WORKFLOW_NODE_MAX + 1))).toContain(
      `工作流节点数量须为 1 至 ${WORKFLOW_NODE_MAX} 个，实际 ${WORKFLOW_NODE_MAX + 1} 个`,
    );
    expect(validateWorkflowDefinition(chain(WORKFLOW_NODE_MAX)).ok).toBe(true);
    for (const badId of ["Collect", "1abc", "", "a b", "-abc"]) {
      const label = badId || "#0";
      expect(errorsOf(v11([prompt(badId)])), badId).toContain(`节点 ${label} 的 id 不合法`);
    }
    expect(errorsOf(v11([humanConfirm("a"), humanConfirm("a")]))).toContain("节点 id 重复：a");
    expect(errorsOf({ version: "1.1.0", nodes: "x" })).toContain("工作流节点须为数组");
  });

  it("rejects node types outside the five v1.1 types", () => {
    for (const type of ["tool", "agent", "human_approval", "approve"]) {
      expect(errorsOf(v11([{ id: "a", type, config: {} }])), type).toContain(
        `节点 a 的类型 ${type} 不被支持`,
      );
    }
  });

  it("validates prompt and role_step config field by field", () => {
    expect(errorsOf(v11([{ id: "a", type: "prompt" }]))).toContain("节点 a 的 config 须为对象");
    expect(errorsOf(v11([{ id: "a", type: "prompt", config: {} }]))).toContain("节点 a 的指令须为字符串");
    expect(errorsOf(v11([prompt("a", "   ")]))).toContain("节点 a 的指令长度须为 1 至 4000 字，实际 0 字");
    expect(validateWorkflowDefinition(v11([prompt("a", "x".repeat(WORKFLOW_INSTRUCTION_MAX))])).ok).toBe(
      true,
    );
    expect(errorsOf(v11([roleStep("a", { agent_id: undefined })]))).toContain("节点 a 的 agent_id 须为字符串");
    expect(errorsOf(v11([roleStep("a", { agent_id: "  " })]))).toContain(
      "节点 a 的 agent_id 长度须为 1 至 64 字，实际 0 字",
    );
    expect(
      errorsOf(v11([roleStep("a", { instruction: "x".repeat(WORKFLOW_INSTRUCTION_MAX + 1) })])),
    ).toContain("节点 a 的指令长度须为 1 至 4000 字，实际 4001 字");
    expect(errorsOf(v11([roleStep("a", { input_refs: "b" })]))).toContain("节点 a 的 input_refs 须为数组");
    expect(errorsOf(v11([roleStep("a", { input_refs: ["Ghost"] })]))).toContain(
      "节点 a 的 input_refs[0] 须为合法的节点 id",
    );
    expect(errorsOf(v11([prompt("b"), roleStep("a", { input_refs: ["b", "b"] })]))).toContain(
      "节点 a 的 input_refs 重复引用：b",
    );
    expect(errorsOf(v11([roleStep("a", { output_contract: " " })]))).toContain(
      "节点 a 的 output_contract 长度须为 1 至 2000 字，实际 0 字",
    );
    expect(errorsOf(v11([prompt("a", "做点事", { name: 42 })]))).toContain(
      "节点 a 的名称须为不超过 64 字的字符串",
    );
    expect(errorsOf(v11([prompt("a", "做点事", { name: "n".repeat(65) })]))).toContain(
      "节点 a 的名称须为不超过 64 字的字符串",
    );
  });

  it("validates human_confirm config and fills allow_return and on_timeout defaults", () => {
    expect(errorsOf(v11([humanConfirm("gate", { approver: undefined })]))).toContain(
      "节点 gate 的 approver 须为字符串",
    );
    expect(errorsOf(v11([humanConfirm("gate", { approver: "" })]))).toContain(
      "节点 gate 的 approver 长度须为 1 至 64 字，实际 0 字",
    );
    expect(errorsOf(v11([humanConfirm("gate", { allow_return: "true" })]))).toContain(
      "节点 gate 的 allow_return 须为布尔值",
    );
    expect(errorsOf(v11([humanConfirm("gate", { on_timeout: "approve" })]))).toContain(
      "节点 gate 的 on_timeout 取值 approve 不被支持",
    );
    expect(errorsOf(v11([humanConfirm("gate", { summary: "s".repeat(2001) })]))).toContain(
      "节点 gate 的 summary 长度须为 1 至 2000 字，实际 2001 字",
    );
    const defaulted = definitionOf(v11([humanConfirm("gate")]));
    expect(defaulted.nodes[0]?.config).toEqual({ approver: "mentor", allow_return: true, on_timeout: "wait" });
    const explicit = definitionOf(v11([humanConfirm("gate", { allow_return: false, on_timeout: "fail" })]));
    expect(explicit.nodes[0]?.config).toEqual({ approver: "mentor", allow_return: false, on_timeout: "fail" });
  });

  it("validates condition config", () => {
    expect(
      errorsOf(v11([{ id: "c", type: "condition", config: { true_target: "y", false_target: "z" } }])),
    ).toContain("节点 c 的 predicate 须为字符串");
    expect(errorsOf(v11([condition("c", "Y", "z")]))).toContain("节点 c 的 true_target 须为合法的节点 id");
  });

  it("validates artifact_out config including path_template safety", () => {
    const artifactWith = (config: Record<string, unknown>) => ({ id: "save", type: "artifact_out", config });
    expect(errorsOf(v11([artifactWith({ path_template: "out.md", source_node: "write" })]))).toContain(
      "节点 save 的 title_template 须为字符串",
    );
    expect(errorsOf(v11([artifactWith({ title_template: "报告", source_node: "write" })]))).toContain(
      "节点 save 的 path_template 须为字符串",
    );
    for (const path_template of [
      "/abs/out.md",
      "reports//out.md",
      "reports/./out.md",
      "reports/../out.md",
      "reports\\out.md",
      ".",
    ]) {
      expect(
        errorsOf(v11([artifactWith({ title_template: "报告", path_template, source_node: "write" })])),
        path_template,
      ).toContain(
        '节点 save 的 path_template 只能是相对路径，路径段不得为空、"." 或 ".."，不得含反斜杠',
      );
    }
  });

  it("rejects malformed edges under 1.1.0", () => {
    const base = [prompt("a"), prompt("b")];
    expect(errorsOf({ version: "1.1.0", nodes: base, edges: "x" })).toContain("工作流边须为数组");
    expect(errorsOf(v11(base, [null]))).toContain("工作流边[0]须为对象");
    expect(errorsOf(v11(base, [{ source: "a", target: "b", condition: "result_equals" }]))).toContain(
      "边 a -> b 不支持 condition",
    );
    expect(errorsOf(v11(base, [{ source: "a", target: "b", branch: "maybe" }]))).toContain(
      "边 a -> b 的 branch 取值 maybe 不被支持",
    );
    expect(errorsOf(v11(base, [edge("a", "ghost")]))).toContain("边 a -> ghost 指向未声明的节点");
    expect(errorsOf(v11(base, [edge("a", "a")]))).toContain("边 a -> a 不允许自边");
    expect(errorsOf(v11(base, [edge("a", "b"), edge("a", "b")]))).toContain("边 a -> b 重复");
    expect(
      validateWorkflowDefinition(
        v11(
          [prompt("s"), humanConfirm("g"), prompt("a")],
          [edge("s", "g"), edge("g", "a"), edge("g", "a", "return")],
        ),
      ).ok,
    ).toBe(true);
  });

  it("keeps linear nodes to one branchless out-edge", () => {
    for (const source of [prompt("a"), roleStep("a"), artifactOut("a", "b")]) {
      expect(errorsOf(v11([source, prompt("b"), prompt("c")], [edge("a", "b"), edge("a", "c")]))).toContain(
        "节点 a 最多只能有一条出边，实际 2 条",
      );
    }
  });

  it("rejects a branch field on out-edges of prompt role_step and artifact_out nodes", () => {
    for (const source of [prompt("a"), roleStep("a"), artifactOut("a", "b")]) {
      for (const branch of ["true", "false", "return"] as const) {
        expect(errorsOf(v11([source, humanConfirm("b")], [edge("a", "b", branch)]))).toContain(
          "边 a -> b 不允许带 branch",
        );
      }
    }
  });

  it("requires condition nodes to have exactly one true edge and one false edge matching their targets", () => {
    const nodes = [condition("c", "x", "y"), prompt("x"), prompt("y")];
    expect(errorsOf(v11(nodes, [edge("c", "x", "true")]))).toContain(
      "节点 c 须恰有一条 branch 为 true 的出边和一条 branch 为 false 的出边，实际 true 1 条、false 0 条",
    );
    expect(errorsOf(v11(nodes, [edge("c", "x")]))).toContain("边 c -> x 的 branch 须为 true 或 false");
    expect(errorsOf(v11(nodes, [edge("c", "y", "return")]))).toContain("边 c -> y 的 branch 须为 true 或 false");
    const swapped = [condition("c", "y", "x"), prompt("x"), prompt("y")];
    expect(errorsOf(v11(swapped, [edge("c", "x", "true"), edge("c", "x", "false")]))).toContain(
      "节点 c 的 branch 为 true 的出边指向 x，与 true_target y 不一致",
    );
    expect(errorsOf(v11(swapped, [edge("c", "y", "true"), edge("c", "y", "false")]))).toContain(
      "节点 c 的 branch 为 false 的出边指向 y，与 false_target x 不一致",
    );
  });

  it("limits human_confirm nodes to one default edge and one return edge", () => {
    const nodes = [humanConfirm("g"), prompt("b"), prompt("c")];
    expect(errorsOf(v11(nodes, [edge("g", "b"), edge("g", "c")]))).toContain(
      "节点 g 最多只能有一条默认出边，实际 2 条",
    );
    expect(errorsOf(v11(nodes, [edge("g", "b", "return"), edge("g", "c", "return")]))).toContain(
      "节点 g 最多只能有一条退回边，实际 2 条",
    );
    expect(errorsOf(v11(nodes, [edge("g", "b", "true")]))).toContain("边 g -> b 的 branch 须为 return");
    expect(
      errorsOf(v11([humanConfirm("g", { allow_return: false }), prompt("b")], [edge("g", "b", "return")])),
    ).toContain("节点 g 配置了 allow_return=false，不允许退回边");
    expect(
      errorsOf(v11([humanConfirm("g", { on_timeout: "return" }), prompt("b")], [edge("g", "b")])),
    ).toContain("节点 g 配置了 on_timeout=return，必须有一条 branch 为 return 的退回边");
    expect(validateWorkflowDefinition(v11([humanConfirm("g")])).ok).toBe(true);
    expect(validateWorkflowDefinition(v11([humanConfirm("g"), prompt("b")], [edge("g", "b", "return")])).ok).toBe(
      true,
    );
  });

  it("requires input_refs source_node true_target and false_target to reference declared nodes", () => {
    expect(errorsOf(v11([roleStep("r", { input_refs: ["ghost"] })]))).toContain(
      "节点 r 的 input_refs 引用了未声明的节点：ghost",
    );
    expect(errorsOf(v11([artifactOut("s", "ghost")]))).toContain(
      "节点 s 的 source_node 引用了未声明的节点：ghost",
    );
    expect(errorsOf(v11([condition("c", "ghost", "z")]))).toContain(
      "节点 c 的 true_target 引用了未声明的节点：ghost",
    );
    expect(errorsOf(v11([roleStep("r", { input_refs: ["r"] })]))).toContain(
      "节点 r 的 input_refs 不得引用节点自身：r",
    );
    expect(errorsOf(v11([artifactOut("s", "s")]))).toContain("节点 s 的 source_node 不得引用节点自身：s");
    expect(errorsOf(v11([condition("c", "y", "c")]))).toContain("节点 c 的 false_target 不得引用节点自身：c");
  });

  it("requires exactly one entry and full reachability under 1.1.0", () => {
    expect(errorsOf(v11([prompt("a"), prompt("b")]))).toContain("工作流须恰有一个入口节点，实际 2 个");
    expect(errorsOf(v11([prompt("a"), prompt("b"), prompt("c")], [edge("a", "b")]))).toContain(
      "工作流须恰有一个入口节点，实际 2 个",
    );
    expect(
      errorsOf(
        v11([humanConfirm("g"), humanConfirm("h")], [edge("g", "h", "return"), edge("h", "g", "return")]),
      ),
    ).toContain("工作流须恰有一个入口节点，实际 2 个");
    expect(errorsOf(v11([prompt("a"), prompt("x"), prompt("y")], [edge("x", "y"), edge("y", "x")]))).toContain(
      "工作流有 2 个节点从入口不可达：x、y",
    );
    expect(
      validateWorkflowDefinition(
        v11([prompt("a"), humanConfirm("g")], [edge("a", "g"), edge("g", "a", "return")]),
      ).ok,
    ).toBe(true);
    expect(
      validateWorkflowDefinition(
        v11(
          [prompt("a"), condition("c", "b", "a"), prompt("b")],
          [edge("a", "c"), edge("c", "b", "true"), edge("c", "a", "false")],
        ),
      ).ok,
    ).toBe(true);
    const diamond = definitionOf(
      v11(
        [condition("q", "b", "c"), prompt("b"), prompt("c"), prompt("t")],
        [edge("q", "b", "true"), edge("q", "c", "false"), edge("b", "t"), edge("c", "t")],
      ),
    );
    expect(diamond.nodes.map((node) => node.id)).toEqual(["q", "b", "t", "c"]);
    expect(
      validateWorkflowDefinition(
        v11(
          [prompt("draft"), humanConfirm("gate"), prompt("fix")],
          [edge("draft", "gate"), edge("gate", "fix", "return"), edge("fix", "gate")],
        ),
      ).ok,
    ).toBe(true);
  });

  it("rejects cycles made only of forward edges", () => {
    expect(errorsOf(v11([prompt("a"), prompt("b"), prompt("c")], [edge("a", "b"), edge("b", "c"), edge("c", "b")]))).toContain(
      "工作流存在只由默认边或 branch 为 true 的边闭合的环路：b -> c -> b",
    );
    expect(
      errorsOf(
        v11(
          [prompt("s"), prompt("a"), humanConfirm("g")],
          [edge("s", "a"), edge("a", "g"), edge("g", "a")],
        ),
      ),
    ).toContain("工作流存在只由默认边或 branch 为 true 的边闭合的环路：a -> g -> a");
    expect(errorsOf(v11([prompt("a"), prompt("b")], [edge("a", "b"), edge("b", "a")]))).toContain(
      "工作流须恰有一个入口节点，实际 0 个",
    );
    expect(validateWorkflowDefinition(v11(reportFlowNodes(), reportFlowEdges())).ok).toBe(true);
  });

  it("accepts a v1.1 graph and normalizes defaults and order", () => {
    const definition = definitionOf({
      version: "1.1.0",
      nodes: [
        artifactOut("save", "write"),
        humanConfirm("gate", { summary: " 请确认 " }),
        roleStep("write", { instruction: " 撰写 ", input_refs: ["collect"], output_contract: "markdown" }),
        condition("check", "write", "collect"),
        prompt("collect", " 收集资料 ", { name: "收集" }),
      ],
      edges: [
        edge("gate", "write", "return"),
        edge("check", "collect", "false"),
        edge("write", "gate"),
        edge("gate", "save"),
        edge("check", "write", "true"),
        edge("collect", "check"),
      ],
    });
    expect(definition).toEqual({
      version: "1.1.0",
      nodes: [
        { id: "collect", type: "prompt", name: "收集", config: { instruction: "收集资料" } },
        { id: "check", type: "condition", config: { predicate: "ok", true_target: "write", false_target: "collect" } },
        {
          id: "write",
          type: "role_step",
          config: { agent_id: "reviewer", instruction: "撰写", input_refs: ["collect"], output_contract: "markdown" },
        },
        {
          id: "gate",
          type: "human_confirm",
          config: { approver: "mentor", summary: "请确认", allow_return: true, on_timeout: "wait" },
        },
        {
          id: "save",
          type: "artifact_out",
          config: { title_template: "报告", path_template: "reports/out.md", source_node: "write" },
        },
      ],
      edges: [
        { source: "collect", target: "check" },
        { source: "check", target: "write", branch: "true" },
        { source: "check", target: "collect", branch: "false" },
        { source: "write", target: "gate" },
        { source: "gate", target: "save" },
        { source: "gate", target: "write", branch: "return" },
      ],
    });
  });

  it("normalizes node and edge order deterministically regardless of input order", () => {
    const first = validateWorkflowDefinition(v11(reportFlowNodes(), reportFlowEdges()));
    const second = validateWorkflowDefinition(
      v11([...reportFlowNodes()].reverse(), [...reportFlowEdges()].reverse()),
    );
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error("expected ok");
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.definition.nodes.map((node) => node.id)).toEqual(["collect", "check", "write", "gate", "save"]);
    expect(first.definition.edges).toEqual([
      { source: "collect", target: "check" },
      { source: "check", target: "write", branch: "true" },
      { source: "check", target: "collect", branch: "false" },
      { source: "write", target: "gate" },
      { source: "gate", target: "save" },
      { source: "gate", target: "write", branch: "return" },
    ]);
  });

  it("accepts a linear v1.1 chain and emits no branch key on its edges", () => {
    const definition = definitionOf(
      v11([prompt("a"), roleStep("b"), artifactOut("c", "b")], [edge("b", "c"), edge("a", "b")]),
    );
    expect(definition.nodes.map((node) => node.id)).toEqual(["a", "b", "c"]);
    expect(definition.edges).toEqual([{ source: "a", target: "b" }, { source: "b", target: "c" }]);
    for (const normalizedEdge of definition.edges) {
      expect(Object.hasOwn(normalizedEdge, "branch")).toBe(false);
    }
  });

  it("rejects forward-edge cycles in regions reachable only through false or return edges", () => {
    const cycleError = "工作流存在只由默认边或 branch 为 true 的边闭合的环路：x -> y -> x";
    expect(
      errorsOf(
        v11(
          [prompt("a"), condition("c", "end", "x"), prompt("end"), prompt("x"), prompt("y")],
          [edge("a", "c"), edge("c", "end", "true"), edge("c", "x", "false"), edge("x", "y"), edge("y", "x")],
        ),
      ),
    ).toContain(cycleError);
    expect(
      errorsOf(
        v11(
          [prompt("a"), humanConfirm("g"), prompt("t"), prompt("x"), prompt("y")],
          [edge("a", "g"), edge("g", "t"), edge("g", "x", "return"), edge("x", "y"), edge("y", "x")],
        ),
      ),
    ).toContain(cycleError);
  });

  it("rejects nodes whose out-edge rules fail when they have no out-edges", () => {
    expect(
      errorsOf(
        v11([humanConfirm("h"), prompt("p"), condition("c", "h", "p")], [edge("h", "p"), edge("p", "c")]),
      ),
    ).toContain(
      "节点 c 须恰有一条 branch 为 true 的出边和一条 branch 为 false 的出边，实际 true 0 条、false 0 条",
    );
    expect(errorsOf(v11([humanConfirm("g", { on_timeout: "return" })]))).toContain(
      "节点 g 配置了 on_timeout=return，必须有一条 branch 为 return 的退回边",
    );
    const contradictory = errorsOf(v11([humanConfirm("g", { allow_return: false, on_timeout: "return" })]));
    expect(contradictory).toContain("节点 g 的 allow_return=false 与 on_timeout=return 不能同时配置");
    expect(contradictory).not.toContain("必须有一条 branch 为 return 的退回边");
    const contradictoryWithReturnEdge = errorsOf(
      v11([humanConfirm("g", { allow_return: false, on_timeout: "return" }), prompt("b")], [edge("g", "b", "return")]),
    );
    expect(contradictoryWithReturnEdge).toContain("节点 g 的 allow_return=false 与 on_timeout=return 不能同时配置");
    expect(contradictoryWithReturnEdge).not.toContain("不允许退回边");
  });
});
