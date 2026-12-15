import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionFromCookies = vi.fn();
const loadUserCapabilityView = vi.fn();

vi.mock("../../../../../lib/session", () => ({
  getSessionFromCookies: (...args: unknown[]) => getSessionFromCookies(...args),
}));

vi.mock("../../../../../lib/capability-packs-reader", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "../../../../../lib/capability-packs-reader",
  );
  return {
    ...actual,
    loadUserCapabilityView: (...args: unknown[]) => loadUserCapabilityView(...args),
  };
});

import { GET } from "../route";
import type { PortalCapability } from "../../../../../lib/capability-packs-reader";

const SAFE_ID = "skill:01SAFEAAAAAAAAAAAAAAAAAA";
const CAUTION_ID = "skill:01CAUTIONAAAAAAAAAAAAAAA";
const DANGER_ON_ID = "skill:01DANGERONAAAAAAAAAAAAAA";
const DANGER_OFF_ID = "skill:01DANGEROFFAAAAAAAAAAAAA";
const UNSCANNED_ID = "skill:01UNSCANNEDAAAAAAAAAAAAA";
const MCP_ID = "mcp:01MCPAAAAAAAAAAAAAAAAAAAAA";

function skillItem(id: string, scanVerdict: PortalCapability["scanVerdict"]): PortalCapability {
  return {
    id,
    kind: "skill",
    name: "s",
    displayName: "S",
    requires: [],
    surfaces: ["web", "desktop"],
    scanVerdict,
  };
}

describe("GET /api/me/skills (layer R three-state mapping)", () => {
  beforeEach(() => {
    getSessionFromCookies.mockReset();
    loadUserCapabilityView.mockReset();
    getSessionFromCookies.mockResolvedValue({
      userId: "u_synth",
      email: "ada@example.invalid",
      deptId: "dept_leaf",
    });
  });

  it("maps selectable and reason with inactive taking priority over scan verdict", async () => {
    loadUserCapabilityView.mockResolvedValue({
      assigned: [
        skillItem(SAFE_ID, "safe"),
        skillItem(CAUTION_ID, "caution"),
        skillItem(DANGER_ON_ID, "dangerous"),
        skillItem(DANGER_OFF_ID, "dangerous"),
        skillItem(UNSCANNED_ID, null),
        {
          id: MCP_ID,
          kind: "mcp",
          name: "m",
          displayName: "M",
          requires: [],
          surfaces: ["web", "desktop"],
        } satisfies PortalCapability,
      ],
      assignedPlatformFeatures: new Set(),
      optOuts: new Set([DANGER_OFF_ID]),
    });

    const res = await GET();
    expect(res.status).toBe(200);
    expect(loadUserCapabilityView).toHaveBeenCalledTimes(1);
    expect(loadUserCapabilityView).toHaveBeenCalledWith(
      "u_synth",
      "ada@example.invalid",
      "dept_leaf",
    );
    const json = await res.json();
    expect(json.data.skills).toEqual([
      { id: SAFE_ID, displayName: "S", selectable: true },
      { id: CAUTION_ID, displayName: "S", selectable: false, reason: "caution" },
      { id: DANGER_ON_ID, displayName: "S", selectable: false, reason: "dangerous" },
      { id: DANGER_OFF_ID, displayName: "S", selectable: false, reason: "inactive" },
      { id: UNSCANNED_ID, displayName: "S", selectable: false, reason: "unscanned" },
    ]);
    expect(json.data.skills[0]).not.toHaveProperty("reason");
  });

  it("returns 401 without a session and never loads the view", async () => {
    getSessionFromCookies.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(loadUserCapabilityView).not.toHaveBeenCalled();
  });
});
