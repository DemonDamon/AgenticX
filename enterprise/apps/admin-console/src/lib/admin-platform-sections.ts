/** 平台配置下除 /policy 外的 /admin/* 页，共用同一条动态路由以免 webpack 每项都 Compiling。 */
export const PLATFORM_SECTION_IDS = [
  "agents",
  "agent-environments",
  "agent-vaults",
  "agent-memory",
  "agent-evals",
  "agent-schedules",
  "agent-webhooks",
  "agent-channels",
  "models",
  "channels",
  "cache",
  "api-tokens",
  "mcp-servers",
  "mcp-toolsets",
  "access-rules",
  "external-issuers",
  "approval-tickets",
  "replay",
  "connectors",
  "capabilities",
  "projects",
  "cases",
  "plugins",
  "data-governance",
  "data-boards",
  "data-security",
  "data-jobs",
  "data-nl2sql",
  "data-idmapping",
  "rule-governance",
  "knowledge-lifecycle",
  "disambiguation",
  "citation-evidence",
  "graph-incremental",
  "graph-explorer",
] as const;

export type PlatformSectionId = (typeof PLATFORM_SECTION_IDS)[number];

export function isPlatformSection(value: string): value is PlatformSectionId {
  return (PLATFORM_SECTION_IDS as readonly string[]).includes(value);
}
