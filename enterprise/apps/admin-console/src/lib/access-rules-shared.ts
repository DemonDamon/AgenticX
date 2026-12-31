export type AccessRuleTemplate = "all" | "dept" | "user" | "deny_user" | "custom";
export type AccessRuleSubjectKind = "all" | "user" | "dept" | "group";
export type AccessRuleResourceType = "model" | "tool" | "agent";
export type AccessRuleEffect = "allow" | "deny" | "require_approval";
export type AccessRuleStatus = "draft" | "published";

export type AccessRuleRecord = {
  id: string;
  tenantId: string;
  name: string;
  template: AccessRuleTemplate;
  subjectKind: AccessRuleSubjectKind;
  subjectValue: string;
  agentChain: string[];
  resourceType: AccessRuleResourceType;
  resourceValue: string;
  effect: AccessRuleEffect;
  priority: number;
  status: AccessRuleStatus;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AccessRuleInput = {
  name: string;
  template: AccessRuleTemplate;
  subjectKind?: AccessRuleSubjectKind;
  subjectValue?: string;
  agentChain?: string[];
  resourceType: AccessRuleResourceType;
  resourceValue: string;
  effect?: AccessRuleEffect;
  priority?: number;
};

const TEMPLATES: Record<Exclude<AccessRuleTemplate, "custom">, { subjectKind: AccessRuleSubjectKind; effect: AccessRuleEffect }> = {
  all: { subjectKind: "all", effect: "allow" },
  dept: { subjectKind: "dept", effect: "allow" },
  user: { subjectKind: "user", effect: "allow" },
  deny_user: { subjectKind: "user", effect: "deny" },
};

export function applyTemplate(input: AccessRuleInput): {
  template: AccessRuleTemplate;
  subjectKind: AccessRuleSubjectKind;
  subjectValue: string;
  effect: AccessRuleEffect;
} {
  if (input.template !== "custom") {
    const mapped = TEMPLATES[input.template];
    const subjectValue = mapped.subjectKind === "all" ? "all" : String(input.subjectValue ?? "").trim();
    return { template: input.template, subjectKind: mapped.subjectKind, subjectValue, effect: mapped.effect };
  }
  return {
    template: "custom",
    subjectKind: (input.subjectKind ?? "all") as AccessRuleSubjectKind,
    subjectValue: String(input.subjectValue ?? (input.subjectKind === "all" || !input.subjectKind ? "all" : "")).trim(),
    effect: (input.effect ?? "allow") as AccessRuleEffect,
  };
}

export function validateAccessRuleInput(raw: AccessRuleInput): AccessRuleInput & {
  subjectKind: AccessRuleSubjectKind;
  subjectValue: string;
  effect: AccessRuleEffect;
  agentChain: string[];
  priority: number;
} {
  const name = String(raw.name ?? "").trim();
  if (!name) throw new Error("名称不能为空");
  const template = raw.template;
  if (!["all", "dept", "user", "deny_user", "custom"].includes(template)) throw new Error("模板不合法");
  const mapped = applyTemplate({ ...raw, name, template });
  if (!["all", "user", "dept", "group"].includes(mapped.subjectKind)) throw new Error("主体类型不合法");
  if (!mapped.subjectValue) throw new Error("主体不能为空");
  if (!["model", "tool", "agent"].includes(raw.resourceType)) throw new Error("资源类型不合法");
  const resourceValue = String(raw.resourceValue ?? "").trim();
  if (!resourceValue) throw new Error("资源不能为空");
  if (!["allow", "deny", "require_approval"].includes(mapped.effect)) throw new Error("效果不合法");
  const agentChain = Array.isArray(raw.agentChain)
    ? raw.agentChain.map((item) => String(item).trim()).filter(Boolean)
    : [];
  if (agentChain.length > 5) throw new Error("Agent 链最多 5 级");
  const priority = Number.isFinite(raw.priority) ? Number(raw.priority) : 0;
  return {
    ...raw,
    name,
    template,
    subjectKind: mapped.subjectKind,
    subjectValue: mapped.subjectValue,
    effect: mapped.effect,
    resourceType: raw.resourceType,
    resourceValue,
    agentChain,
    priority,
  };
}

export function parseAgentChain(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((item) => String(item).trim()).filter(Boolean);
  if (typeof raw === "string" && raw.trim()) {
    try {
      return parseAgentChain(JSON.parse(raw));
    } catch {
      return [];
    }
  }
  return [];
}
