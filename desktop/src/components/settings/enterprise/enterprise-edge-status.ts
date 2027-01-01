export type EnterpriseEdgeShare = {
  localName: string;
  tools: string[];
};

export type EnterpriseEdgePending = {
  requestId: string;
};

export type EnterpriseEdgeAvailableTool = {
  name: string;
  write: boolean;
  localName: string;
};

export type EnterpriseEdgeStatus = {
  enabled: boolean;
  connected: boolean;
  callerScope: "self" | "department" | "tenant";
  expiresAt: string;
  shares: EnterpriseEdgeShare[];
  pending: EnterpriseEdgePending[];
  lastError: string;
  availableTools: EnterpriseEdgeAvailableTool[];
};

const EMPTY: EnterpriseEdgeStatus = {
  enabled: false,
  connected: false,
  callerScope: "self",
  expiresAt: "",
  shares: [],
  pending: [],
  lastError: "",
  availableTools: [],
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function scopeOf(value: unknown): EnterpriseEdgeStatus["callerScope"] {
  return value === "department" || value === "tenant" ? value : "self";
}

/** Defensive parse of GET /api/enterprise-edge/status. Missing fields fall back to empty values. */
export function parseEnterpriseEdgeStatus(raw: unknown): EnterpriseEdgeStatus {
  const data = asRecord(raw);
  if (!data) return { ...EMPTY, shares: [], pending: [], availableTools: [] };
  const shares = Array.isArray(data.shares)
    ? data.shares.flatMap((item) => {
        const row = asRecord(item);
        if (!row) return [];
        const localName = text(row.local_name || row.localName).trim();
        if (!localName) return [];
        const tools = Array.isArray(row.tools)
          ? row.tools.flatMap((tool) => {
              if (typeof tool === "string" && tool.trim()) return [tool.trim()];
              const spec = asRecord(tool);
              const name = spec ? text(spec.name).trim() : "";
              return name ? [name] : [];
            })
          : [];
        return [{ localName, tools }];
      })
    : [];
  const pending = Array.isArray(data.pending)
    ? data.pending.flatMap((item) => {
        const row = asRecord(item);
        const requestId = row ? text(row.request_id || row.requestId).trim() : "";
        return requestId ? [{ requestId }] : [];
      })
    : [];
  const availableTools = Array.isArray(data.available_tools ?? data.availableTools)
    ? ((data.available_tools ?? data.availableTools) as unknown[]).flatMap((item) => {
        const row = asRecord(item);
        if (!row) return [];
        const name = text(row.name).trim();
        if (!name) return [];
        return [
          {
            name,
            write: row.write === true,
            localName: text(row.local_name || row.localName).trim(),
          },
        ];
      })
    : [];
  return {
    enabled: data.enabled === true,
    connected: data.connected === true,
    callerScope: scopeOf(data.caller_scope ?? data.callerScope),
    expiresAt: text(data.expires_at ?? data.expiresAt),
    shares,
    pending,
    lastError: text(data.last_error ?? data.lastError),
    availableTools,
  };
}
