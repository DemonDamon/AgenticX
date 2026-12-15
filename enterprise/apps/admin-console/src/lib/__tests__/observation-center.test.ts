import { describe, expect, it } from "vitest";
import { buildObservationCenter } from "../observation-center";
import type { AgentTraceSpanRow } from "../db-stores/postgresql/agent-trace-store";

const TRACE = "near:case:a:turn";

function row(partial: Partial<AgentTraceSpanRow> & Pick<AgentTraceSpanRow, "id" | "step_no">): AgentTraceSpanRow {
  return {
    trace_id: TRACE,
    step_kind: "model",
    status: "ok",
    model: "model-x",
    provider: "prov",
    input_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
    total_tokens: 0,
    cost_usd: "0",
    duration_ms: 100,
    error_message: null,
    metadata: null,
    created_at: new Date("2026-12-15T00:00:00.000Z"),
    ...partial,
  };
}

describe("buildObservationCenter (ED-105)", () => {
  it("orders shuffled steps, surfaces first non-ok status and deduped error labels", () => {
    const spans: AgentTraceSpanRow[] = [
      row({ id: "s5", step_no: 5, step_kind: "model", status: "error", input_tokens: 50, output_tokens: 5, total_tokens: 55, cost_usd: "0.5", metadata: { session_id: "meta-session" } }),
      row({ id: "s1", step_no: 1, step_kind: "run", status: "ok", total_tokens: 0, duration_ms: 999 }),
      row({ id: "s3", step_no: 3, step_kind: "tool", status: "error", input_tokens: 30, output_tokens: 3, total_tokens: 33, duration_ms: 200 }),
      row({ id: "s2", step_no: 2, step_kind: "tool", status: "cancelled", input_tokens: 20, output_tokens: 2, total_tokens: 22, duration_ms: 300 }),
    ];

    const result = buildObservationCenter(spans);

    expect(result.traces).toHaveLength(1);
    const trace = result.traces[0]!;
    expect(trace.trace_id).toBe(TRACE);
    expect(trace.session_id).toBe("case:a");
    expect(trace.source).toBe("desktop");
    expect(trace.status).toBe("cancelled");
    expect(trace.error_kind).toBe("tool");
    expect(trace.error_labels).toEqual(["tool", "model"]);
    expect(trace.input_tokens).toBe(100);
    expect(trace.output_tokens).toBe(10);
    expect(trace.total_tokens).toBe(110);
    expect(trace.cost_usd).toBe(0.5);
    expect(trace.duration_ms).toBe(999);
    expect(result.overview.error_count).toBe(1);
  });
});
