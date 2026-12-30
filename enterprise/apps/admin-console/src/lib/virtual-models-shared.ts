export interface VirtualModelTarget {
  model: string;
  weight: number;
  priority: number;
  scenes?: string[];
}

export type VirtualRouteRule = "weight" | "priority" | "cost" | "latency" | "task";

export interface VirtualModelRecord {
  id: string;
  tenantId: string;
  name: string;
  displayName: string;
  enabled: boolean;
  targets: VirtualModelTarget[];
  routeRule: VirtualRouteRule;
  sessionSticky: boolean;
  sessionIdleSeconds: number;
  sessionHeaders: string[];
  fallbackVirtualName: string;
  createdAt: string;
  updatedAt: string;
}

export interface VirtualModelInput {
  name: string;
  displayName: string;
  enabled: boolean;
  targets: VirtualModelTarget[];
  routeRule: VirtualRouteRule;
  sessionSticky: boolean;
  sessionIdleSeconds: number;
  sessionHeaders: string[];
  fallbackVirtualName: string;
}

const namePattern = /^[A-Za-z0-9._:-]+$/;
const routeRules = new Set(["weight", "priority", "cost", "latency", "task"]);
const sceneNames = new Set(["coding", "data", "chat", "writing", "other"]);

export function validateVirtualModelInput(
  raw: {
    name?: unknown;
    displayName?: unknown;
    enabled?: unknown;
    targets?: unknown;
    routeRule?: unknown;
    sessionSticky?: unknown;
    sessionIdleSeconds?: unknown;
    sessionHeaders?: unknown;
    fallbackVirtualName?: unknown;
  },
  multipliers?: Record<string, number | undefined>,
): VirtualModelInput {
  if (typeof raw.name !== "string") throw new Error("name is invalid");
  const name = raw.name.trim();
  if (!namePattern.test(name) || name.length > 128) throw new Error("name is invalid");

  if (typeof raw.displayName !== "string") throw new Error("displayName is invalid");
  const displayName = raw.displayName.trim();
  if (!displayName || displayName.length > 256) throw new Error("displayName is invalid");

  let enabled = true;
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== "boolean") throw new Error("enabled is invalid");
    enabled = raw.enabled;
  }

  let routeRule: VirtualRouteRule = "weight";
  if (raw.routeRule !== undefined && raw.routeRule !== "") {
    if (typeof raw.routeRule !== "string" || !routeRules.has(raw.routeRule)) {
      throw new Error("routeRule is invalid");
    }
    routeRule = raw.routeRule as VirtualRouteRule;
  }

  let sessionSticky = false;
  if (raw.sessionSticky !== undefined) {
    if (typeof raw.sessionSticky !== "boolean") throw new Error("sessionSticky is invalid");
    sessionSticky = raw.sessionSticky;
  }

  let sessionIdleSeconds = 3600;
  if (raw.sessionIdleSeconds !== undefined && raw.sessionIdleSeconds !== "") {
    if (typeof raw.sessionIdleSeconds !== "number" || !Number.isInteger(raw.sessionIdleSeconds)) {
      throw new Error("sessionIdleSeconds is invalid");
    }
    sessionIdleSeconds = raw.sessionIdleSeconds;
  }
  if (sessionIdleSeconds < 1 || sessionIdleSeconds > 86400) throw new Error("sessionIdleSeconds is invalid");

  let sessionHeaders: string[] = [];
  if (raw.sessionHeaders !== undefined) {
    if (!Array.isArray(raw.sessionHeaders)) throw new Error("sessionHeaders is invalid");
    sessionHeaders = raw.sessionHeaders.map((item) => {
      if (typeof item !== "string" || !item.trim()) throw new Error("sessionHeaders is invalid");
      return item.trim();
    });
  }

  let fallbackVirtualName = "";
  if (raw.fallbackVirtualName !== undefined && raw.fallbackVirtualName !== null) {
    if (typeof raw.fallbackVirtualName !== "string") throw new Error("fallbackVirtualName is invalid");
    fallbackVirtualName = raw.fallbackVirtualName.trim();
    if (fallbackVirtualName && (!namePattern.test(fallbackVirtualName) || fallbackVirtualName.length > 128)) {
      throw new Error("fallbackVirtualName is invalid");
    }
    if (fallbackVirtualName && fallbackVirtualName === name) throw new Error("fallback cycle");
  }

  if (!Array.isArray(raw.targets) || raw.targets.length < 1 || raw.targets.length > 20) {
    throw new Error("targets is invalid");
  }
  const seen = new Set<string>();
  const seenScenes = new Set<string>();
  const targets: VirtualModelTarget[] = raw.targets.map((item) => {
    if (!item || typeof item !== "object") throw new Error("targets is invalid");
    const row = item as { model?: unknown; weight?: unknown; priority?: unknown; scenes?: unknown };
    if (typeof row.model !== "string") throw new Error("targets is invalid");
    const model = row.model.trim();
    if (!namePattern.test(model) || model.length > 128) throw new Error("targets is invalid");
    if (seen.has(model)) throw new Error("duplicate target model");
    seen.add(model);
    if (typeof row.weight !== "number" || !Number.isInteger(row.weight) || row.weight < 1) {
      throw new Error("targets is invalid");
    }
    let priority = 0;
    if (row.priority !== undefined) {
      if (typeof row.priority !== "number" || !Number.isInteger(row.priority)) {
        throw new Error("targets is invalid");
      }
      priority = row.priority;
    }
    let scenes: string[] | undefined;
    if (row.scenes !== undefined) {
      if (!Array.isArray(row.scenes)) throw new Error("targets is invalid");
      scenes = row.scenes.map((scene) => {
        if (typeof scene !== "string" || !sceneNames.has(scene)) throw new Error("targets is invalid");
        if (routeRule === "task") {
          if (seenScenes.has(scene)) throw new Error("task scenes overlap");
          seenScenes.add(scene);
        }
        return scene;
      });
    }
    return { model, weight: row.weight, priority, scenes };
  });

  if (routeRule === "cost" && multipliers !== undefined) {
    for (const target of targets) {
      const multiplier = multipliers[target.model];
      if (typeof multiplier !== "number" || !Number.isFinite(multiplier)) {
        throw new Error("cost rule requires billing multiplier");
      }
    }
  }

  return {
    name,
    displayName,
    enabled,
    targets,
    routeRule,
    sessionSticky,
    sessionIdleSeconds,
    sessionHeaders,
    fallbackVirtualName,
  };
}

export function detectFallbackCycle(
  name: string,
  fallback: string,
  lookup: (model: string) => string | undefined,
): void {
  const start = name.trim();
  let current = fallback.trim();
  const seen = new Set<string>([start]);
  while (current) {
    if (seen.has(current)) throw new Error("fallback cycle");
    seen.add(current);
    current = (lookup(current) ?? "").trim();
  }
}

export function requiredTenantId(): string {
  const tenantId = process.env.DEFAULT_TENANT_ID?.trim();
  if (!tenantId) throw new Error("DEFAULT_TENANT_ID is required");
  return tenantId;
}

export function timeText(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return "";
}

export function parseTargets(raw: unknown): VirtualModelTarget[] {
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { model?: unknown; weight?: unknown; priority?: unknown; scenes?: unknown };
    if (typeof row.model !== "string") return [];
    const weight = typeof row.weight === "number" ? row.weight : 1;
    const priority = typeof row.priority === "number" ? row.priority : 0;
    const scenes = Array.isArray(row.scenes) ? row.scenes.filter((scene): scene is string => typeof scene === "string") : undefined;
    return [{ model: row.model, weight, priority, scenes }];
  });
}

export function parseRouteRule(raw: unknown): VirtualRouteRule {
  return typeof raw === "string" && routeRules.has(raw) ? (raw as VirtualRouteRule) : "weight";
}

export function parseHeaders(raw: unknown): string[] {
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim());
}
