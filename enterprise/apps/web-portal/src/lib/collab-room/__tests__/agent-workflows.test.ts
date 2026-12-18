import { describe, expect, it, vi } from "vitest";
import {
  buildWorkflowStepMessages,
  loadAgentWorkflow,
  type LoadedAgentWorkflow,
} from "../agent-workflows";

const TENANT = "01TENANT0AAAAAAAAAAAAAAA";
const WF_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const WF_ID_2 = "01ARZ3NDEKTSV4RRFFQ69G5FAW";

const validDefinition = {
  version: "1.0.0",
  nodes: [
    { id: "collect", type: "prompt", name: "收集", config: { instruction: "  收集资料  " } },
    { id: "summarize", type: "prompt", config: { instruction: "总结资料" } },
  ],
  edges: [{ source: "collect", target: "summarize" }],
};

const loadedWorkflow: LoadedAgentWorkflow = {
  id: WF_ID,
  slug: "report-flow",
  definition: {
    version: "1.0.0",
    nodes: [
      { id: "collect", type: "prompt", name: "收集", config: { instruction: "收集资料" } },
      { id: "summarize", type: "prompt", config: { instruction: "总结资料" } },
    ],
    edges: [{ source: "collect", target: "summarize" }],
  },
};

describe("loadAgentWorkflow", () => {
  it("returns none when no workflow is bound and never loads rows", async () => {
    const loadRows = vi.fn(async () => []);
    await expect(loadAgentWorkflow(TENANT, [], { loadRows })).resolves.toEqual({ state: "none" });
    await expect(
      loadAgentWorkflow(TENANT, ["skill:01ARZ3NDEKTSV4RRFFQ69G5FAV"], { loadRows }),
    ).resolves.toEqual({ state: "none" });
    expect(loadRows).not.toHaveBeenCalled();
  });

  it("returns ready with the normalized definition for an active valid row", async () => {
    const loadRows = vi.fn(async () => [
      { id: WF_ID, slug: "report-flow", definition: validDefinition, status: "active" },
    ]);
    const result = await loadAgentWorkflow(TENANT, [`workflow:${WF_ID}`], { loadRows });
    expect(loadRows).toHaveBeenCalledWith(TENANT, [WF_ID]);
    expect(result).toEqual({
      state: "ready",
      workflow: {
        id: WF_ID,
        slug: "report-flow",
        definition: {
          version: "1.0.0",
          nodes: [
            { id: "collect", type: "prompt", name: "收集", config: { instruction: "收集资料" } },
            { id: "summarize", type: "prompt", config: { instruction: "总结资料" } },
          ],
          edges: [{ source: "collect", target: "summarize" }],
        },
      },
    });
  });

  it("returns unavailable when the bound row is missing", async () => {
    const loadRows = vi.fn(async () => []);
    await expect(loadAgentWorkflow(TENANT, [`workflow:${WF_ID}`], { loadRows })).resolves.toEqual({
      state: "unavailable",
      workflowId: WF_ID,
    });
  });

  it("returns unavailable when the bound row belongs to another id", async () => {
    const loadRows = vi.fn(async () => [
      { id: WF_ID_2, slug: "other-flow", definition: validDefinition, status: "active" },
    ]);
    await expect(loadAgentWorkflow(TENANT, [`workflow:${WF_ID}`], { loadRows })).resolves.toEqual({
      state: "unavailable",
      workflowId: WF_ID,
    });
  });

  it("returns unavailable when the workflow is disabled", async () => {
    const loadRows = vi.fn(async () => [
      { id: WF_ID, slug: "report-flow", definition: validDefinition, status: "disabled" },
    ]);
    await expect(loadAgentWorkflow(TENANT, [`workflow:${WF_ID}`], { loadRows })).resolves.toEqual({
      state: "unavailable",
      workflowId: WF_ID,
    });
  });

  it("returns unavailable when the stored definition is corrupt", async () => {
    const loadRows = vi.fn(async () => [
      {
        id: WF_ID,
        slug: "report-flow",
        definition: {
          version: "1.0.0",
          nodes: [{ id: "collect", type: "tool", config: { instruction: "收集资料" } }],
          edges: [],
        },
        status: "active",
      },
    ]);
    await expect(loadAgentWorkflow(TENANT, [`workflow:${WF_ID}`], { loadRows })).resolves.toEqual({
      state: "unavailable",
      workflowId: WF_ID,
    });
  });

  it("returns unavailable when the stored definition is version 1.1.0", async () => {
    const loadRows = vi.fn(async () => [
      {
        id: WF_ID,
        slug: "report-flow",
        status: "active",
        definition: {
          version: "1.1.0",
          nodes: [
            { id: "collect", type: "prompt", config: { instruction: "收集资料" } },
            { id: "gate", type: "human_confirm", config: { approver: "mentor" } },
          ],
          edges: [{ source: "collect", target: "gate" }],
        },
      },
    ]);
    await expect(loadAgentWorkflow(TENANT, [`workflow:${WF_ID}`], { loadRows })).resolves.toEqual({
      state: "unavailable",
      workflowId: WF_ID,
    });
  });

  it("returns unavailable for multiple workflow bindings instead of taking the first", async () => {
    const loadRows = vi.fn(async () => [
      { id: WF_ID, slug: "report-flow", definition: validDefinition, status: "active" },
      { id: WF_ID_2, slug: "other-flow", definition: validDefinition, status: "active" },
    ]);
    await expect(
      loadAgentWorkflow(TENANT, [`workflow:${WF_ID}`, `workflow:${WF_ID_2}`], { loadRows }),
    ).resolves.toEqual({ state: "unavailable", workflowId: WF_ID });
    expect(loadRows).not.toHaveBeenCalled();
  });
});

describe("buildWorkflowStepMessages", () => {
  const base = [
    { role: "system" as const, content: "系统提示" },
    { role: "user" as const, content: "问题" },
  ];

  it("injects the step line into the system message without mutating base", () => {
    const messages = buildWorkflowStepMessages(base, loadedWorkflow, 0, null, null);
    expect(messages).toEqual([
      { role: "system", content: "系统提示\n\n工作流步骤 1/2「收集」：收集资料" },
      { role: "user", content: "问题" },
    ]);
    expect(base[0]?.content).toBe("系统提示");
  });

  it("appends the prior step output as a user message for later steps", () => {
    const messages = buildWorkflowStepMessages(base, loadedWorkflow, 1, "collect", "第一步输出");
    expect(messages[0]?.content).toBe("系统提示\n\n工作流步骤 2/2「summarize」：总结资料");
    expect(messages[messages.length - 1]).toEqual({
      role: "user",
      content: "上一步「collect」的输出：\n第一步输出",
    });
    expect(base).toHaveLength(2);
  });

  it("does not append a prior-output message when prior output is empty", () => {
    const messages = buildWorkflowStepMessages(base, loadedWorkflow, 1, "collect", "");
    expect(messages).toHaveLength(2);
    expect(messages[0]?.content).toContain("工作流步骤 2/2「summarize」：总结资料");
  });
});
