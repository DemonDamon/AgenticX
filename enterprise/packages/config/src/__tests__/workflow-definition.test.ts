import { describe, expect, it } from "vitest";

import {
  WORKFLOW_INSTRUCTION_MAX,
  WORKFLOW_NODE_MAX,
  validateWorkflowDefinition,
} from "../workflow-definition";

function node(id: string, instruction = "做点事", extra: Record<string, unknown> = {}) {
  return { id, type: "prompt", config: { instruction }, ...extra };
}

const twoStepChain = {
  version: "1.0.0",
  nodes: [node("collect", "  收集资料  "), node("summarize", "总结资料")],
  edges: [{ source: "collect", target: "summarize" }],
};

describe("validateWorkflowDefinition", () => {
  it("accepts a two-step chain and normalizes node order, edge order and trimmed instructions", () => {
    const shuffled = {
      version: "1.0.0",
      nodes: [node("summarize", " 总结资料 "), node("collect", "  收集资料  ")],
      edges: [{ source: "collect", target: "summarize" }],
    };
    const result = validateWorkflowDefinition(shuffled);
    expect(result.ok).toBe(true);
    if (!result.ok || result.definition.version !== "1.0.0") throw new Error("expected ok");
    expect(result.definition.nodes.map((n) => n.id)).toEqual(["collect", "summarize"]);
    expect(result.definition.nodes[0]?.config.instruction).toBe("收集资料");
    expect(result.definition.nodes[1]?.config.instruction).toBe("总结资料");
    expect(result.definition.edges).toEqual([{ source: "collect", target: "summarize" }]);
    expect(result.definition.version).toBe("1.0.0");
  });

  it("accepts the canonical chain literal", () => {
    const result = validateWorkflowDefinition(twoStepChain);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.definition.nodes.map((n) => n.id)).toEqual(["collect", "summarize"]);
  });

  it("accepts a single node with omitted edges", () => {
    const result = validateWorkflowDefinition({ version: "1.0.0", nodes: [node("only")] });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.definition.edges).toEqual([]);
  });

  it("rejects a non-record input and a wrong version", () => {
    for (const bad of [null, "x", 42, []]) {
      expect(validateWorkflowDefinition(bad).ok).toBe(false);
    }
    const wrongVersion = validateWorkflowDefinition({ ...twoStepChain, version: "2.0.0" });
    expect(wrongVersion.ok).toBe(false);
    if (!wrongVersion.ok) expect(wrongVersion.errors.join(";")).toContain("工作流定义版本不合法");
    const missing = validateWorkflowDefinition({ nodes: twoStepChain.nodes, edges: [] });
    expect(missing.ok).toBe(false);
  });

  it("rejects empty and oversized node lists", () => {
    expect(validateWorkflowDefinition({ version: "1.0.0", nodes: [], edges: [] }).ok).toBe(false);
    expect(validateWorkflowDefinition({ version: "1.0.0", nodes: "x", edges: [] }).ok).toBe(false);
    const many = Array.from({ length: WORKFLOW_NODE_MAX + 1 }, (_, i) => node(`step_${i}`));
    const edges = many.slice(0, -1).map((n, i) => ({
      source: n.id,
      target: many[i + 1]!.id,
    }));
    expect(validateWorkflowDefinition({ version: "1.0.0", nodes: many, edges }).ok).toBe(false);
    const atMax = many.slice(0, WORKFLOW_NODE_MAX);
    const atMaxEdges = atMax.slice(0, -1).map((n, i) => ({
      source: n.id,
      target: atMax[i + 1]!.id,
    }));
    expect(
      validateWorkflowDefinition({ version: "1.0.0", nodes: atMax, edges: atMaxEdges }).ok,
    ).toBe(true);
  });

  it("rejects malformed and duplicate node ids", () => {
    for (const badId of ["Collect", "1abc", "", "a b", "-abc"]) {
      const result = validateWorkflowDefinition({
        version: "1.0.0",
        nodes: [node(badId)],
        edges: [],
      });
      expect(result.ok, badId).toBe(false);
    }
    const dup = validateWorkflowDefinition({
      version: "1.0.0",
      nodes: [node("collect"), node("collect")],
      edges: [{ source: "collect", target: "collect" }],
    });
    expect(dup.ok).toBe(false);
  });

  it("rejects non-prompt node types naming the node and the actual type", () => {
    for (const type of ["tool", "agent", "human_approval", "knowledge_search"]) {
      const result = validateWorkflowDefinition({
        version: "1.0.0",
        nodes: [{ id: "collect", type, config: { instruction: "x" } }],
        edges: [],
      });
      expect(result.ok, type).toBe(false);
      if (!result.ok) {
        const joined = result.errors.join(";");
        expect(joined).toContain("collect");
        expect(joined).toContain(type);
      }
    }
  });

  it("rejects empty, whitespace-only and over-limit instructions", () => {
    for (const instruction of ["", "   ", "x".repeat(WORKFLOW_INSTRUCTION_MAX + 1)]) {
      const result = validateWorkflowDefinition({
        version: "1.0.0",
        nodes: [node("collect", instruction)],
        edges: [],
      });
      expect(result.ok).toBe(false);
    }
    const atMax = validateWorkflowDefinition({
      version: "1.0.0",
      nodes: [node("collect", "x".repeat(WORKFLOW_INSTRUCTION_MAX))],
      edges: [],
    });
    expect(atMax.ok).toBe(true);
  });

  it("rejects a missing config and an over-limit or non-string name", () => {
    expect(
      validateWorkflowDefinition({
        version: "1.0.0",
        nodes: [{ id: "collect", type: "prompt" }],
        edges: [],
      }).ok,
    ).toBe(false);
    expect(
      validateWorkflowDefinition({
        version: "1.0.0",
        nodes: [node("collect", "x", { name: "n".repeat(65) })],
        edges: [],
      }).ok,
    ).toBe(false);
    expect(
      validateWorkflowDefinition({
        version: "1.0.0",
        nodes: [node("collect", "x", { name: 42 })],
        edges: [],
      }).ok,
    ).toBe(false);
    expect(
      validateWorkflowDefinition({
        version: "1.0.0",
        nodes: [node("collect", "x", { name: "收集" })],
        edges: [],
      }).ok,
    ).toBe(true);
  });

  it("rejects edges to undeclared nodes, self edges and duplicate edges", () => {
    const base = { version: "1.0.0", nodes: [node("a"), node("b")] };
    expect(
      validateWorkflowDefinition({ ...base, edges: [{ source: "a", target: "ghost" }] }).ok,
    ).toBe(false);
    expect(
      validateWorkflowDefinition({ ...base, edges: [{ source: "a", target: "a" }] }).ok,
    ).toBe(false);
    expect(
      validateWorkflowDefinition({
        ...base,
        edges: [
          { source: "a", target: "b" },
          { source: "a", target: "b" },
        ],
      }).ok,
    ).toBe(false);
  });

  it("rejects a condition-bearing edge", () => {
    const result = validateWorkflowDefinition({
      version: "1.0.0",
      nodes: [node("a"), node("b")],
      edges: [{ source: "a", target: "b", condition: "result_equals" }],
    });
    expect(result.ok).toBe(false);
  });

  it("rejects fan-out branching, fan-in, multiple entries, cycles and broken chains", () => {
    const three = { version: "1.0.0", nodes: [node("a"), node("b"), node("c")] };
    // fan-out: a -> b and a -> c
    expect(
      validateWorkflowDefinition({
        ...three,
        edges: [
          { source: "a", target: "b" },
          { source: "a", target: "c" },
        ],
      }).ok,
    ).toBe(false);
    // fan-in: a -> c and b -> c (also two entries)
    expect(
      validateWorkflowDefinition({
        ...three,
        edges: [
          { source: "a", target: "c" },
          { source: "b", target: "c" },
        ],
      }).ok,
    ).toBe(false);
    // two entries / isolated node (no edges at all with 2+ nodes)
    expect(
      validateWorkflowDefinition({
        version: "1.0.0",
        nodes: [node("a"), node("b")],
        edges: [],
      }).ok,
    ).toBe(false);
    // broken chain: a -> b, c isolated
    expect(
      validateWorkflowDefinition({
        ...three,
        edges: [{ source: "a", target: "b" }],
      }).ok,
    ).toBe(false);
    // cycle with no entry
    expect(
      validateWorkflowDefinition({
        version: "1.0.0",
        nodes: [node("a"), node("b")],
        edges: [
          { source: "a", target: "b" },
          { source: "b", target: "a" },
        ],
      }).ok,
    ).toBe(false);
    // cycle reachable from an entry that skips a node: a -> b -> a plus c -> a is fan-in; use a->b, b->c, c->b
    expect(
      validateWorkflowDefinition({
        ...three,
        edges: [
          { source: "a", target: "b" },
          { source: "b", target: "c" },
          { source: "c", target: "b" },
        ],
      }).ok,
    ).toBe(false);
  });
});
