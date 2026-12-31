import type { AuditEvent } from "@agenticx/core-api";

export type TaskTimelineRow = {
  event: AuditEvent;
  depth: number;
  gap: boolean;
  summary: string;
};

export function taskEventSummary(event: AuditEvent): string {
  const hash = event.digest?.prompt_hash ?? event.mcp_input_hash ?? "";
  const target = event.mcp_tool_name || event.model || event.event_type;
  return `${event.event_type} ${target} ${hash}`.trim();
}

export function buildTaskTimeline(events: AuditEvent[]): TaskTimelineRow[] {
  const byCall = new Map<string, AuditEvent>();
  for (const event of events) {
    if (event.call_id) byCall.set(event.call_id, event);
  }
  return events.map((event) => {
    const parent = event.parent_call_id ?? "";
    const gap = Boolean(parent) && !byCall.has(parent);
    let depth = 0;
    let cursor = parent;
    const seen = new Set<string>();
    while (cursor && byCall.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      depth += 1;
      cursor = byCall.get(cursor)?.parent_call_id ?? "";
    }
    return { event, depth, gap, summary: taskEventSummary(event) };
  });
}
