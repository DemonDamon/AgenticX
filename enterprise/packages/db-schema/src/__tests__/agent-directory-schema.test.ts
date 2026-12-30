import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { enterpriseAgentEndpoints as mysqlEndpoints } from "../mysql-schema/agent-endpoints";
import { enterpriseAgentSpaces as mysqlSpaces } from "../mysql-schema/agent-spaces";
import { enterpriseAgents as mysqlAgents } from "../mysql-schema/agents";
import { enterpriseAgentEndpoints as pgEndpoints } from "../schema/agent-endpoints";
import { enterpriseAgentSpaces as pgSpaces } from "../schema/agent-spaces";
import { enterpriseAgents as pgAgents } from "../schema/agents";

describe("agent directory schema", () => {
  it("declares spaces endpoints and space_id", () => {
    for (const [agents, spaces, endpoints] of [
      [pgAgents, pgSpaces, pgEndpoints],
      [mysqlAgents, mysqlSpaces, mysqlEndpoints],
    ] as const) {
      expect(getTableName(spaces)).toBe("enterprise_agent_spaces");
      expect(getTableName(endpoints)).toBe("enterprise_agent_endpoints");
      const agentColumns = getTableColumns(agents);
      expect(agentColumns.spaceId?.name).toBe("space_id");
      expect(agentColumns.spaceId?.notNull).toBe(false);
      const spaceColumns = getTableColumns(spaces);
      expect(spaceColumns.slug?.name).toBe("slug");
      expect(spaceColumns.isDefault?.name).toBe("is_default");
      const endpointColumns = getTableColumns(endpoints);
      expect(endpointColumns.cardRaw?.name).toBe("card_raw");
      expect(endpointColumns.cardDigest?.name).toBe("card_digest");
      expect(endpointColumns.protocolVersion?.name).toBe("protocol_version");
      expect(endpointColumns.signatureStatus?.name).toBe("signature_status");
      expect(endpointColumns.supportedInterfaces?.name).toBe("supported_interfaces");
      expect(endpointColumns.pendingCardDigest?.name).toBe("pending_card_digest");
    }
  });
});
