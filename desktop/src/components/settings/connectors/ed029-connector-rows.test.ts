import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findSupplyById } from "./connector-supply";

type PyTemplate = { id: string; [key: string]: unknown };

describe("ED-029 connector row literals", () => {
  const raw = readFileSync(
    resolve(__dirname, "../../../../../agenticx/runtime/connector_templates.json"),
    "utf-8",
  );
  const py = (JSON.parse(raw) as { templates: PyTemplate[] }).templates;
  const byId = (id: string) => py.find((t) => t.id === id);

  it("pins the qichacha catalog row on the JSON side", () => {
    expect(byId("stub:qichacha")).toEqual({
      id: "stub:qichacha",
      kind: "mcp",
      name: "企查查",
      auth: "mcp_oauth",
      category: "crm",
      wired: true,
      create_via: "mcp_url",
      mcp_url: "https://agent.qcc.com/mcp/company/stream",
    });
  });

  it("pins the tencent-meeting catalog row on the JSON side", () => {
    expect(byId("native:tencent-meeting")).toEqual({
      id: "native:tencent-meeting",
      kind: "native",
      name: "腾讯会议",
      auth: "oauth2",
      category: "meeting",
      wired: true,
      create_via: "ui_native",
    });
  });

  it("pins the qichacha supply entry", () => {
    expect(findSupplyById("stub:qichacha")).toMatchObject({
      id: "stub:qichacha",
      kind: "mcp",
      auth: "mcp_oauth",
      wired: true,
      category: "crm",
      authFormHint: "oauth_dcr",
      mcpUrl: "https://agent.qcc.com/mcp/company/stream",
    });
  });

  it("pins the tencent-meeting supply entry", () => {
    expect(findSupplyById("native:tencent-meeting")).toMatchObject({
      id: "native:tencent-meeting",
      kind: "native",
      connectorId: "tencent-meeting",
      auth: "oauth2",
      wired: true,
      category: "meeting",
      authFormHint: "oauth_device",
    });
  });
});
