import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AuditEvent } from "../types";
import { LocalAuditStore } from "./local-store";

function baseEvent(overrides: Partial<AuditEvent>): AuditEvent {
  return {
    id: overrides.id ?? "evt-1",
    tenant_id: "tenant-1",
    event_time: "2026-08-10T00:00:00.000Z",
    event_type: "chat_call",
    user_id: "user-1",
    session_id: "sess-a",
    trace_id: "01JTRACEAAAAAAAAAAAAAAAAA",
    client_type: "web-portal",
    route: "third-party",
    prev_checksum: "GENESIS",
    checksum: "deadbeef",
    ...overrides,
  };
}

// Mirrors LocalAuditStore's private checksum (blake2b512 of
// `${prev_checksum}|${JSON.stringify(event with checksum:"")}`, hex [:64])
// so chain tests can build genuinely chained fixtures. ED-087: pins the
// chain-verify surface of the existing query result, not a new surface.
function checksumFor(event: AuditEvent): string {
  const clone = { ...event, checksum: "" };
  const hash = createHash("blake2b512");
  hash.update(`${event.prev_checksum}|${JSON.stringify(clone)}`);
  return hash.digest("hex").slice(0, 64);
}

describe("LocalAuditStore trace/session filters", () => {
  async function storeWith(events: AuditEvent[]) {
    const dir = await mkdtemp(path.join(tmpdir(), "audit-trace-filter-"));
    // Bypass checksum chain for filter tests — LocalAuditStore still returns items when chain fails.
    const lines = events.map((event) => JSON.stringify(event)).join("\n");
    await writeFile(path.join(dir, "2026-08-10.jsonl"), lines, "utf-8");
    return new LocalAuditStore(dir);
  }

  const actor = {
    tenantId: "tenant-1",
    userId: "admin-1",
    scopes: ["audit:read:all"],
  };

  it("filters by trace_id only", async () => {
    const store = await storeWith([
      baseEvent({ id: "1", trace_id: "trace-a", session_id: "sess-1" }),
      baseEvent({ id: "2", trace_id: "trace-b", session_id: "sess-1" }),
    ]);
    const result = await store.query(actor, { tenant_id: "tenant-1", trace_id: "trace-a" });
    expect(result.items.map((item) => item.id)).toEqual(["1"]);
  });

  it("filters by session_id only", async () => {
    const store = await storeWith([
      baseEvent({ id: "1", trace_id: "trace-a", session_id: "sess-1" }),
      baseEvent({ id: "2", trace_id: "trace-a", session_id: "sess-2" }),
    ]);
    const result = await store.query(actor, { tenant_id: "tenant-1", session_id: "sess-2" });
    expect(result.items.map((item) => item.id)).toEqual(["2"]);
  });

  it("intersects when both filters are set", async () => {
    const store = await storeWith([
      baseEvent({ id: "1", trace_id: "trace-a", session_id: "sess-1" }),
      baseEvent({ id: "2", trace_id: "trace-a", session_id: "sess-2" }),
      baseEvent({ id: "3", trace_id: "trace-b", session_id: "sess-1" }),
    ]);
    const result = await store.query(actor, {
      tenant_id: "tenant-1",
      trace_id: "trace-a",
      session_id: "sess-1",
    });
    expect(result.items.map((item) => item.id)).toEqual(["1"]);
  });

  it("returns all tenant-visible events when neither filter is set", async () => {
    const store = await storeWith([
      baseEvent({ id: "1", trace_id: "trace-a", session_id: "sess-1" }),
      baseEvent({ id: "2", trace_id: "trace-b", session_id: "sess-2" }),
    ]);
    const result = await store.query(actor, { tenant_id: "tenant-1" });
    expect(result.items.map((item) => item.id).sort()).toEqual(["1", "2"]);
  });

  it("filters event_type down to desktop agent actions", async () => {
    const store = await storeWith([
      baseEvent({ id: "desktop", event_type: "desktop_agent_action" }),
      baseEvent({ id: "mcp", event_type: "mcp_tool_call" }),
      baseEvent({ id: "chat", event_type: "chat_call" }),
    ]);
    const result = await store.query(actor, {
      tenant_id: "tenant-1",
      event_type: "desktop_agent_action",
    });
    expect(result.items.map((item) => item.id)).toEqual(["desktop"]);
    expect(result.items.every((item) => item.event_type === "desktop_agent_action")).toBe(true);
  });

  // ED-087 (a): subject (user) filter on the existing query surface.
  it("filters by user_id (subject)", async () => {
    const store = await storeWith([
      baseEvent({ id: "1", user_id: "user-1" }),
      baseEvent({ id: "2", user_id: "user-2" }),
    ]);
    const result = await store.query(actor, { tenant_id: "tenant-1", user_id: "user-2" });
    expect(result.items.map((item) => item.id)).toEqual(["2"]);
  });

  // ED-087 (a): policy-hit filter — the hit-rule segment of trace drill-down.
  it("filters by policy_hit against policies_hit", async () => {
    const store = await storeWith([
      baseEvent({
        id: "1",
        policies_hit: [{ policy_id: "pol-1", severity: "high", action: "block" }],
      }),
      baseEvent({
        id: "2",
        policies_hit: [{ policy_id: "pol-2", severity: "low", action: "allow" }],
      }),
    ]);
    const result = await store.query(actor, { tenant_id: "tenant-1", policy_hit: "pol-1" });
    expect(result.items.map((item) => item.id)).toEqual(["1"]);
  });

  // ED-087 (a): actor-scope visibility — member sees only own subject's
  // events; dept-admin sees only own department's events (no filter needed).
  it("restricts a member actor to their own subject events", async () => {
    const store = await storeWith([
      baseEvent({ id: "1", user_id: "user-1" }),
      baseEvent({ id: "2", user_id: "user-2" }),
    ]);
    const member = { tenantId: "tenant-1", userId: "user-1", scopes: [] as string[] };
    const result = await store.query(member, { tenant_id: "tenant-1" });
    expect(result.items.map((item) => item.id)).toEqual(["1"]);
  });

  it("restricts a dept-admin actor to their own department events", async () => {
    const store = await storeWith([
      baseEvent({ id: "1", department_id: "dept-1" }),
      baseEvent({ id: "2", department_id: "dept-2" }),
    ]);
    const deptAdmin = {
      tenantId: "tenant-1",
      userId: "admin-1",
      deptId: "dept-1",
      scopes: ["audit:read:dept"],
    };
    const result = await store.query(deptAdmin, { tenant_id: "tenant-1" });
    expect(result.items.map((item) => item.id)).toEqual(["1"]);
  });

  // ED-087 (a): chain-verify surface carried on the query result.
  it("reports chain_valid=true for a genuinely chained fixture", async () => {
    const first = baseEvent({ id: "1", prev_checksum: "GENESIS", checksum: "" });
    first.checksum = checksumFor(first);
    const second = baseEvent({ id: "2", prev_checksum: first.checksum, checksum: "" });
    second.checksum = checksumFor(second);
    const store = await storeWith([first, second]);
    const result = await store.query(actor, { tenant_id: "tenant-1" });
    expect(result.chain_valid).toBe(true);
    expect(result.chain_error_at).toBeUndefined();
  });

  it("reports chain_valid=false with checksum_mismatch on a tampered row", async () => {
    const first = baseEvent({ id: "1", prev_checksum: "GENESIS", checksum: "" });
    first.checksum = checksumFor(first);
    const tampered = baseEvent({ id: "2", prev_checksum: first.checksum, checksum: "tampered" });
    const store = await storeWith([first, tampered]);
    const result = await store.query(actor, { tenant_id: "tenant-1" });
    expect(result.chain_valid).toBe(false);
    expect(result.chain_error_at).toBe("2");
    expect(result.chain_error_reason).toBe("checksum_mismatch");
  });

  // ED-087 (a): export surface of the local store honours the same filters
  // (route-level export is a thin passthrough over this store logic).
  it("exportCsv emits header plus only the filtered rows", async () => {
    const store = await storeWith([
      baseEvent({ id: "1", trace_id: "trace-a" }),
      baseEvent({ id: "2", trace_id: "trace-b" }),
    ]);
    const csv = await store.exportCsv(actor, { tenant_id: "tenant-1", trace_id: "trace-a" });
    const lines = csv.split("\n");
    expect(lines[0]).toContain("trace_id");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("trace-a");
    expect(csv).not.toContain("trace-b");
  });
});
