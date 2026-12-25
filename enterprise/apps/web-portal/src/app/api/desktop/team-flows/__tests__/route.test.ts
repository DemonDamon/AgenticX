import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CollabRoomForbiddenError,
  CollabRoomNotFoundError,
  listTeamFlowShares,
  shareTeamFlow,
} from "../../../../../lib/collab-room";
import { resolveDesktopIdentity } from "../../../../../lib/desktop-auth";
import { GET, POST } from "../route";

vi.mock("../../../../../lib/desktop-auth", () => ({ resolveDesktopIdentity: vi.fn() }));
vi.mock("../../../../../lib/collab-room", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../../lib/collab-room")>(),
  listTeamFlowShares: vi.fn(),
  shareTeamFlow: vi.fn(),
}));

const ctx = { tenantId: "test-tenant", userId: "viewer" };
const url = "http://localhost/api/desktop/team-flows";
const input = {
  team_id: "01HZX3NDEKTSV4RRFFQ69G5FAA", name: "汇总", description: "整理进度",
  steps: [{ name: "检查", role: "审核" }], trigger_type: "github" as const,
};
const post = (body: unknown) => POST(new Request(url, { method: "POST", body: JSON.stringify(body) }));

describe("desktop team flows", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(resolveDesktopIdentity).mockResolvedValue({
      ...ctx, displayName: "Bob", email: "bob@example.com", deptId: null, tokenId: 1, scopes: [],
    });
  });

  it("requires a desktop identity before GET or POST", async () => {
    vi.mocked(resolveDesktopIdentity).mockResolvedValue(null);
    expect((await GET(new Request(url))).status).toBe(401);
    expect((await post(null)).status).toBe(401);
    expect(listTeamFlowShares).not.toHaveBeenCalled();
    expect(shareTeamFlow).not.toHaveBeenCalled();
  });

  it("uses only authenticated context and never caches the viewer's list", async () => {
    const shares = [{ ...input, id: "a", team_name: "Team", author_name: "Bob", mine: true, created_at: new Date().toISOString() }];
    vi.mocked(listTeamFlowShares).mockResolvedValue(shares);
    const response = await GET(new Request(`${url}?tenant_id=other&user_id=other`));
    expect(listTeamFlowShares).toHaveBeenCalledWith(ctx);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ code: "00000", message: "ok", data: { shares } });
  });

  it.each(["manual", "schedule", "github"])("publishes the %s preview with no execution data", async (trigger_type) => {
    vi.mocked(shareTeamFlow).mockResolvedValue({ id: "published" });
    const response = await post({ ...input, name: "  汇总  ", trigger_type });
    expect(shareTeamFlow).toHaveBeenCalledWith(ctx, { ...input, trigger_type });
    expect(await response.json()).toEqual({ code: "00000", message: "ok", data: { id: "published" } });
  });

  it("rejects malformed, oversized, spoofed or executable input, including nested extras", async () => {
    for (const fields of [
      { team_id: "invalid" }, { name: " " }, { name: "x".repeat(161) }, { name: "a\nb" },
      { description: "x".repeat(4001) }, { description: null }, { description: "a\0" }, { trigger_type: "unknown" },
      { steps: [] }, { steps: Array(65).fill(input.steps[0]) }, { steps: [null] },
      { steps: [{ name: " ", role: "" }] }, { steps: [{ name: "x", role: "x".repeat(161) }] },
      { steps: [{ ...input.steps[0], instruction: "secret" }] }, { configuration: {} }, { file: "data" },
      { user_id: "other" }, { tenant_id: "other" }, { author_name: "other" }, { mine: true },
    ]) expect((await post({ ...input, ...fields })).status).toBe(422);
    expect((await POST(new Request(url, { method: "POST", body: "{" }))).status).toBe(422);
    expect((await POST(new Request(url, { method: "POST", body: " ".repeat(100_000) + JSON.stringify(input) }))).status).toBe(422);
    expect(shareTeamFlow).not.toHaveBeenCalled();
  });

  it("preserves permission and not-found status codes", async () => {
    vi.mocked(shareTeamFlow).mockRejectedValueOnce(new CollabRoomForbiddenError());
    expect((await post(input)).status).toBe(403);
    vi.mocked(shareTeamFlow).mockRejectedValueOnce(new CollabRoomNotFoundError());
    expect((await post(input)).status).toBe(404);
  });
});
