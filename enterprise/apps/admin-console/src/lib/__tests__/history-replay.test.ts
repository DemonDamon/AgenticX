import { describe, expect, it } from "vitest";
import type { AuditEvent } from "@agenticx/core-api";
import { replayAccessRules, replayRouting } from "../history-replay";
import type { AccessEvalRule } from "../access-rules-eval";

function event(partial: Partial<AuditEvent> & Pick<AuditEvent, "id">): AuditEvent {
  return {
    tenant_id: "T1",
    event_time: "2026-12-31T00:00:00Z",
    event_type: "mcp_tool_call",
    user_id: "U1",
    client_type: "web-portal",
    route: "local",
    prev_checksum: "GENESIS",
    checksum: "abc",
    mcp_server: "erp",
    mcp_tool_name: "write_invoice",
    ...partial,
  };
}

const published: AccessEvalRule[] = [
  {
    id: "R1",
    tenantId: "T1",
    subjectKind: "all",
    subjectValue: "all",
    agentChain: [],
    resourceType: "tool",
    resourceValue: "erp/write_invoice",
    effect: "allow",
    priority: 0,
  },
];

const draft: AccessEvalRule[] = [
  {
    id: "R2",
    tenantId: "T1",
    subjectKind: "user",
    subjectValue: "U1",
    agentChain: [],
    resourceType: "tool",
    resourceValue: "erp/write_invoice",
    effect: "deny",
    priority: 0,
  },
];

describe("history replay", () => {
  it("lists newly denied users and tools", () => {
    const result = replayAccessRules([event({ id: "e1" })], published, draft, "T1");
    expect(result.newlyDenied).toBe(1);
    expect(result.userIds).toEqual(["U1"]);
    expect(result.tools).toEqual(["erp/write_invoice"]);
  });

  it("estimates routing distribution and cost", () => {
    const result = replayRouting(
      [
        event({
          id: "c1",
          event_type: "chat_call",
          model: "virt",
          total_tokens: 1000,
          mcp_tool_name: undefined,
          mcp_server: undefined,
        }),
      ],
      [{ name: "virt", targets: [{ model: "real-a", weight: 1 }, { model: "real-b", weight: 1 }] }],
    );
    expect(result.estimate).toBe(true);
    expect(result.distribution["real-a"]).toBeCloseTo(0.5);
    expect(result.costUsd["real-a"]).toBeCloseTo(0.0005);
  });

  it("does not require network", () => {
    const result = replayAccessRules([], published, draft, "T1");
    expect(result.newlyDenied).toBe(0);
  });

  it("counts missing fields as unknown", () => {
    const result = replayAccessRules(
      [event({ id: "e2", user_id: null, business_user_id: undefined, model: undefined, mcp_tool_name: undefined })],
      published,
      draft,
      "T1",
    );
    expect(result.unknown).toBe(1);
    expect(result.newlyAllowed).toBe(0);
  });

  it("is reproducible for the same dataset", () => {
    const events = [event({ id: "e1" }), event({ id: "e3", user_id: "U2" })];
    expect(replayAccessRules(events, published, draft, "T1")).toEqual(replayAccessRules(events, published, draft, "T1"));
  });

  it("reads business user and agent fields", () => {
    const result = replayAccessRules(
      [event({ id: "e4", user_id: "PAT", business_user_id: "U1", execution_agent_id: "MEM" })],
      published,
      [{ ...draft[0]!, agentChain: ["MEM"] }],
      "T1",
    );
    expect(result.newlyDenied).toBe(1);
    expect(result.agentIds).toEqual(["MEM"]);
    expect(result.userIds).toEqual(["U1"]);
  });
});
