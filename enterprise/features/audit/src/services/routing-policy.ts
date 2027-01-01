export function routingPolicyFromChecksumPayload(
  payload: string | null | undefined,
): Record<string, unknown> | undefined {
  if (!payload || !payload.trim()) return undefined;
  try {
    const parsed = JSON.parse(payload) as { routing_policy?: unknown };
    const value = parsed.routing_policy;
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    return value as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
