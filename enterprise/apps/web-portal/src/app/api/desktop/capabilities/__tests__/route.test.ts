import { listUserOptOuts, setUserOptOut } from "@agenticx/iam-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { effectiveFromView } from "../../../../../lib/capability-packs-reader";
import type * as PreferenceStore from "../../../../../lib/capability-opt-outs-store";
import { GET as capGET, PATCH as patchCapability } from "../route";
import { GET as bootGET } from "../../bootstrap/route";

vi.mock("@agenticx/iam-core", () => ({
  listUserOptOuts: vi.fn(async () => []),
  resolveAssignmentKeysForUser: vi.fn(async () => ["all"]),
  setUserOptOut: vi.fn(async () => undefined),
}));

const resolveDesktopIdentity = vi.fn();
const loadUserCapabilityView = vi.fn();
const setUserCapabilityPreference = vi.fn();
// ED-026: bootstrap route dependencies, only exercised by the chain test below.
const listAvailableCapabilitiesForUserAdapter = vi.fn();
const listAvailableModelsForUser = vi.fn();
const loadDesktopManagedPolicy = vi.fn();
const loadDesktopAgentPolicy = vi.fn();

vi.mock("../../../../../lib/desktop-auth", () => ({
  resolveDesktopIdentity: (...args: unknown[]) => resolveDesktopIdentity(...args),
}));

vi.mock("../../../../../lib/capability-packs-reader", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "../../../../../lib/capability-packs-reader",
  );
  return {
    ...actual,
    loadUserCapabilityView: (...args: unknown[]) => loadUserCapabilityView(...args),
    // listAvailableCapabilitiesForUser calls the module-local
    // loadUserCapabilityView, so replacing the export alone cannot intercept
    // it. The exported function is therefore routed through an explicit
    // adapter stub (see the ED-026 chain test), never a silent pass-through.
    listAvailableCapabilitiesForUser: (...args: unknown[]) =>
      listAvailableCapabilitiesForUserAdapter(...args),
  };
});

vi.mock("../../../../../lib/capability-opt-outs-store", () => ({
  setUserCapabilityPreference: (...args: unknown[]) => setUserCapabilityPreference(...args),
}));

vi.mock("../../../../../lib/admin-providers-reader", () => ({
  listAvailableModelsForUser: (...args: unknown[]) => listAvailableModelsForUser(...args),
}));

vi.mock("../../../../../lib/desktop-token-policy", () => ({
  loadDesktopManagedPolicy: (...args: unknown[]) => loadDesktopManagedPolicy(...args),
}));

vi.mock("../../../../../lib/desktop-agent-policy-reader", () => ({
  loadDesktopAgentPolicy: (...args: unknown[]) => loadDesktopAgentPolicy(...args),
}));

const MCP_ID = "mcp:01JQMZ8K3N4P5Q6R7S8T9VWXYZ";
const SKILL_ID = "skill:01JQMZ8K3N4P5Q6R7S8T9VWXY0";

function identity() {
  return {
    userId: "u1",
    tenantId: "t1",
    deptId: "d1",
    email: "a@example.invalid",
    displayName: "A",
    tokenId: 1,
    scopes: ["workspace:chat", "desktop:managed"],
  };
}

function request(body?: unknown): Request {
  return new Request("http://localhost:3000/api/desktop/capabilities", {
    method: body === undefined ? "GET" : "PATCH",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("/api/desktop/capabilities", () => {
  beforeEach(() => {
    resolveDesktopIdentity.mockReset();
    loadUserCapabilityView.mockReset();
    setUserCapabilityPreference.mockReset();
    resolveDesktopIdentity.mockResolvedValue(identity());
    vi.unstubAllEnvs();
    vi.stubEnv("NEXT_PUBLIC_GATEWAY_PUBLIC_BASE_URL", "https://gateway.example.invalid");
    vi.stubEnv("NODE_ENV", "test");
  });

  it("lists capabilities the user turned off, so they can be turned back on", async () => {
    loadUserCapabilityView.mockResolvedValue({
      assigned: [
        { id: MCP_ID, kind: "mcp", name: "m", displayName: "M", requires: [], surfaces: ["web", "desktop"] },
        { id: SKILL_ID, kind: "skill", name: "s", displayName: "S", requires: [], surfaces: ["web", "desktop"] },
      ],
      assignedPlatformFeatures: new Set(),
      optOuts: new Set([SKILL_ID]),
    });
    const { GET } = await import("../route");
    const res = await GET(request());
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.capabilities).toEqual([
      {
        id: MCP_ID,
        kind: "mcp",
        name: "m",
        displayName: "M",
        requires: [],
        surfaces: ["web", "desktop"],
        state: "on",
        endpointUrl: "https://gateway.example.invalid/mcp/m/streamable-http",
      },
      {
        id: SKILL_ID,
        kind: "skill",
        name: "s",
        displayName: "S",
        requires: [],
        surfaces: ["web", "desktop"],
        state: "off",
      },
    ]);
  });

  it("rejects enabling a capability the enterprise has not granted", async () => {
    setUserCapabilityPreference.mockResolvedValue({ ok: false, reason: "enterprise_disabled" });
    const { PATCH } = await import("../route");
    const res = await PATCH(request({ capabilityId: MCP_ID, enabled: true }));
    expect(res.status).toBe(403);
  });

  it("requires enabled to be a boolean rather than coercing it", async () => {
    const { PATCH } = await import("../route");
    const res = await PATCH(request({ capabilityId: MCP_ID, enabled: "true" }));
    expect(res.status).toBe(400);
    expect(setUserCapabilityPreference).not.toHaveBeenCalled();
  });

  it("returns 401 without a valid desktop token", async () => {
    resolveDesktopIdentity.mockResolvedValue(null);
    const { GET } = await import("../route");
    expect((await GET(request())).status).toBe(401);
  });
});

// ED-026 §5.2 chain: one real PATCH (real setUserCapabilityPreference) is the
// only writer; both GET routes are then re-read. Substitutes are limited to
// the loadUserCapabilityView DB layer (synthetic view over a recording
// in-memory opt-out store) and the iam-core opt-out persistence functions
// backed by that same store. listAvailableCapabilitiesForUser is NOT covered
// through its real DB reader (module-local binding); instead an explicit
// adapter records its four arguments and hands the actual surface to the
// real effectiveFromView. Real storage, desktop consumption and UI echo are
// out of scope here and remain to be verified on site.
describe("ED-026 preference write chain (real PATCH, real derivations)", () => {
  const CLOSE_ID = "skill:ed026-close";
  const KEEP_ID = "skill:ed026-keep";
  const WEBONLY_ID = "skill:ed026-webonly";
  const INIT_OFF_ID = "skill:ed026-init-off";

  it("closes one capability via a single real write; before/after GETs on both routes reflect it", async () => {
    vi.stubEnv("DEFAULT_TENANT_ID", "t-ed026");
    const closed = new Set<string>([INIT_OFF_ID]);
    const writes: Array<[string, string, string, boolean]> = [];
    vi.mocked(listUserOptOuts).mockImplementation(async () => [...closed]);
    vi.mocked(setUserOptOut).mockImplementation(
      async (tenantId: string, userId: string, subject: string, disabled: boolean) => {
        writes.push([tenantId, userId, subject, disabled]);
        if (disabled) closed.add(subject);
        else closed.delete(subject);
      },
    );
    const assigned = [
      { id: CLOSE_ID, kind: "skill", name: "close", displayName: "Close", requires: [], surfaces: ["web", "desktop"] },
      { id: KEEP_ID, kind: "skill", name: "keep", displayName: "Keep", requires: [], surfaces: ["web", "desktop"] },
      { id: WEBONLY_ID, kind: "skill", name: "webonly", displayName: "WebOnly", requires: [], surfaces: ["web"] },
      { id: INIT_OFF_ID, kind: "skill", name: "init-off", displayName: "InitOff", requires: [], surfaces: ["web", "desktop"] },
    ];
    loadUserCapabilityView.mockImplementation(
      async (userId: string, _email?: string, _deptId?: string | null) => ({
        assigned,
        assignedPlatformFeatures: new Set(),
        optOuts: new Set(await listUserOptOuts("t-ed026", userId)),
      }),
    );
    const adapterCalls: unknown[][] = [];
    listAvailableCapabilitiesForUserAdapter.mockImplementation(async (...args: unknown[]) => {
      adapterCalls.push(args);
      const [userId, email, deptId, surface] = args as [
        string,
        string | undefined,
        string | null | undefined,
        "web" | "desktop" | undefined,
      ];
      const view = await loadUserCapabilityView(userId, email, deptId);
      return effectiveFromView(view, surface);
    });
    const realStore = await vi.importActual<typeof PreferenceStore>("../../../../../lib/capability-opt-outs-store");
    setUserCapabilityPreference.mockImplementation(realStore.setUserCapabilityPreference);
    listAvailableModelsForUser.mockReset().mockResolvedValue([]);
    loadDesktopManagedPolicy.mockReset().mockResolvedValue({
      tokenLimits: { warningTokensPerSession: 500_000, maxTokensPerSession: 1_000_000 },
      capabilities: {
        allowLocalSkillInstall: true,
        allowLocalMcpInstall: true,
        allowMcpAutoDiscovery: true,
      },
    });
    loadDesktopAgentPolicy.mockReset().mockResolvedValue({
      deniedTools: [],
      alwaysAskTools: [],
      disableSessionAllow: false,
    });
    resolveDesktopIdentity.mockResolvedValue({
      userId: "u-ed026",
      tenantId: "t-ed026",
      deptId: "d-ed026",
      email: "ed026@example.invalid",
      displayName: "ED026",
      tokenId: 1,
      scopes: ["workspace:chat", "desktop:managed"],
    });

    try {
      const bootReq = () => new Request("http://localhost:3000/api/desktop/bootstrap");
      const statesOf = (rows: Array<{ id: string; state: string }>) =>
        Object.fromEntries(rows.map((row) => [row.id, row.state]));
      const idsOf = (rows: Array<{ id: string }>) => rows.map((row) => row.id);

      const beforeCaps = await (await capGET(request())).json();
      expect(statesOf(beforeCaps.data.capabilities)).toEqual({
        [CLOSE_ID]: "on",
        [KEEP_ID]: "on",
        [WEBONLY_ID]: "on",
        [INIT_OFF_ID]: "off",
      });
      const beforeBoot = await (await bootGET(bootReq())).json();
      expect(idsOf(beforeBoot.data.capabilities)).toEqual([CLOSE_ID, KEEP_ID]);

      const patchRes = await patchCapability(request({ capabilityId: CLOSE_ID, enabled: false }));
      expect(patchRes.status).toBe(200);
      expect(writes).toEqual([["t-ed026", "u-ed026", CLOSE_ID, true]]);

      const afterCaps = await (await capGET(request())).json();
      expect(statesOf(afterCaps.data.capabilities)).toEqual({
        [CLOSE_ID]: "off",
        [KEEP_ID]: "on",
        [WEBONLY_ID]: "on",
        [INIT_OFF_ID]: "off",
      });
      const afterBoot = await (await bootGET(bootReq())).json();
      expect(idsOf(afterBoot.data.capabilities)).toEqual([KEEP_ID]);
      expect(writes).toHaveLength(1);

      expect(adapterCalls).toHaveLength(2);
      for (const call of adapterCalls) {
        expect(call[0]).toBe("u-ed026");
        expect(call[1]).toBe("ed026@example.invalid");
        expect(call[2]).toBe("d-ed026");
        expect(call[3]).toBe("desktop");
      }
    } finally {
      // Restore the shared substitutes so the pre-existing tests above keep
      // their original stub behaviour regardless of execution order.
      vi.mocked(listUserOptOuts).mockImplementation(async () => []);
      vi.mocked(setUserOptOut).mockImplementation(async () => undefined);
      setUserCapabilityPreference.mockReset();
      listAvailableCapabilitiesForUserAdapter.mockReset();
      loadUserCapabilityView.mockReset();
      listAvailableModelsForUser.mockReset();
      loadDesktopManagedPolicy.mockReset();
      loadDesktopAgentPolicy.mockReset();
      resolveDesktopIdentity.mockReset();
      vi.unstubAllEnvs();
    }
  });
});
