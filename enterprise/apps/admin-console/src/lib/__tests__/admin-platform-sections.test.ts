import { describe, expect, it } from "vitest";
import { isPlatformSection, PLATFORM_SECTION_IDS } from "../admin-platform-sections";

describe("isPlatformSection", () => {
  it("accepts the platform slugs that share /admin/[section]", () => {
        expect(PLATFORM_SECTION_IDS).toEqual([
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
    ]);
    for (const id of PLATFORM_SECTION_IDS) {
      expect(isPlatformSection(id)).toBe(true);
    }
  });

  it("rejects other /admin pages that keep their own routes", () => {
    expect(isPlatformSection("compliance")).toBe(false);
    expect(isPlatformSection("errors")).toBe(false);
    expect(isPlatformSection("perf")).toBe(false);
    expect(isPlatformSection("session-grants")).toBe(false);
    expect(isPlatformSection("")).toBe(false);
  });
});
