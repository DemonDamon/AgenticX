export type AccessEvalRule = {
  id: string;
  tenantId: string;
  subjectKind: string;
  subjectValue: string;
  agentChain: string[];
  resourceType: string;
  resourceValue: string;
  effect: string;
  priority: number;
};

export type AccessEvalInput = {
  tenantId: string;
  assignmentKeys: string[];
  agentChain: string[];
  resourceType: string;
  resourceValue: string;
  rules: AccessEvalRule[];
};

export type AccessEvalDecision = {
  allowed: boolean;
  reason: string;
  hitRuleId: string;
  hitEffect: string;
};

export function evaluateAccess(input: AccessEvalInput): AccessEvalDecision {
  const tenantRules = (input.rules ?? []).filter((rule) => rule.tenantId.trim() === input.tenantId.trim());
  if (tenantRules.length === 0) {
    return { allowed: true, reason: "legacy_open", hitRuleId: "", hitEffect: "" };
  }
  let denyHit: AccessEvalRule | null = null;
  let approvalHit: AccessEvalRule | null = null;
  let allowHit: AccessEvalRule | null = null;
  for (const rule of tenantRules) {
    if (!ruleMatches(rule, input)) continue;
    if (rule.effect === "deny" && betterHit(denyHit, rule)) denyHit = rule;
    if (rule.effect === "require_approval" && betterHit(approvalHit, rule)) approvalHit = rule;
    if (rule.effect === "allow" && betterHit(allowHit, rule)) allowHit = rule;
  }
  if (denyHit) return { allowed: false, reason: "deny", hitRuleId: denyHit.id, hitEffect: "deny" };
  if (approvalHit) return { allowed: false, reason: "require_approval", hitRuleId: approvalHit.id, hitEffect: "require_approval" };
  if (allowHit) return { allowed: true, reason: "allow", hitRuleId: allowHit.id, hitEffect: "allow" };
  return { allowed: false, reason: "default_deny", hitRuleId: "", hitEffect: "" };
}

function ruleMatches(rule: AccessEvalRule, input: AccessEvalInput): boolean {
  if (rule.resourceType.trim() !== input.resourceType.trim()) return false;
  if (rule.resourceValue.trim() !== input.resourceValue.trim()) return false;
  if (!subjectMatches(rule, input.assignmentKeys ?? [])) return false;
  return chainMatches(rule.agentChain ?? [], input.agentChain ?? []);
}

function subjectMatches(rule: AccessEvalRule, keys: string[]): boolean {
  const want = subjectKey(rule);
  if (!want) return false;
  return keys.some((key) => key.trim() === want);
}

function subjectKey(rule: AccessEvalRule): string {
  const kind = rule.subjectKind.trim();
  const value = rule.subjectValue.trim();
  if (kind === "all") return "all";
  if (kind === "user") return value;
  if (kind === "dept") return value ? `dept:${value}` : "";
  if (kind === "group") return value ? `group:${value}` : "";
  return "";
}

function chainMatches(required: string[], actual: string[]): boolean {
  if (required.length === 0) return true;
  if (required.length !== actual.length) return false;
  return required.every((item, index) => item.trim() === actual[index]?.trim());
}

function betterHit(current: AccessEvalRule | null, candidate: AccessEvalRule): boolean {
  if (!current) return true;
  if (candidate.priority !== current.priority) return candidate.priority > current.priority;
  return candidate.id < current.id;
}
