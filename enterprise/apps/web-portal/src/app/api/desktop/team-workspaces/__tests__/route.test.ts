import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CollabRoomForbiddenError,
  CollabRoomNotFoundError,
  teamWorkspaceCommand,
} from "../../../../../lib/collab-room";
import { resolveDesktopIdentity } from "../../../../../lib/desktop-auth";
import { POST } from "../route";

vi.mock("../../../../../lib/desktop-auth", () => ({ resolveDesktopIdentity: vi.fn() }));
vi.mock("../../../../../lib/collab-room", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../../lib/collab-room")>(),
  teamWorkspaceCommand: vi.fn(),
}));

const ctx = { userId: "01HZX3NDEKTSV4RRFFQ69G5FAV", tenantId: "01HZX3NDEKTSV4RRFFQ69G5FAA" };
const team_id = "01HZX3NDEKTSV4RRFFQ69G5FAB";
const user_id = "01HZX3NDEKTSV4RRFFQ69G5FAC";
const project_id = "01HZX3NDEKTSV4RRFFQ69G5FAD";

function post(body: unknown) {
  return POST(new Request("http://localhost/api/desktop/team-workspaces", {
    method: "POST", body: JSON.stringify(body),
  }));
}

describe("POST /api/desktop/team-workspaces", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveDesktopIdentity).mockResolvedValue({
      ...ctx, displayName: "Bob", email: "bob@example.com", deptId: null, tokenId: 1, scopes: [],
    });
    vi.mocked(teamWorkspaceCommand).mockResolvedValue({ team_id });
  });

  it.each([
    { action: "create", title: "Team" },
    { action: "invite", team_id, user_id },
    { action: "transfer", team_id, user_id },
    { action: "invite", team_id, user_id: "member-01" },
    { action: "transfer", team_id, user_id: "member-01" },
    { action: "dissolve", team_id },
    { action: "link", team_id, project_id },
    { action: "unlink", team_id, project_id },
  ])("uses only the authenticated actor and command fields for $action", async (command) => {
    const response = await post({ ...command, tenantId: "fake", userId: "fake", role: "owner" });
    expect(teamWorkspaceCommand).toHaveBeenCalledWith(ctx, command);
    expect(await response.json()).toEqual({ code: "00000", message: "ok", data: { team_id } });
  });

  it("rejects malformed inputs before dispatch", async () => {
    for (const body of [
      null, {}, { action: "create", title: " " }, { action: "create", title: "a".repeat(161) },
      { action: "unknown", team_id }, { action: "dissolve", team_id: "local-owner" },
      { action: "invite", team_id, user_id: "meta" }, { action: "transfer", team_id },
      { action: "invite", team_id, user_id: "not a user" },
      { action: "link", team_id, project_id: 1 }, { action: "unlink", team_id },
    ]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(teamWorkspaceCommand).not.toHaveBeenCalled();
  });

  it("preserves room HTTP errors", async () => {
    const input = { action: "dissolve", team_id };
    vi.mocked(resolveDesktopIdentity).mockResolvedValueOnce(null);
    expect((await post(input)).status).toBe(401);
    expect(teamWorkspaceCommand).not.toHaveBeenCalled();
    vi.mocked(teamWorkspaceCommand).mockRejectedValueOnce(new CollabRoomForbiddenError());
    expect((await post(input)).status).toBe(403);
    vi.mocked(teamWorkspaceCommand).mockRejectedValueOnce(new CollabRoomNotFoundError());
    expect((await post(input)).status).toBe(404);
  });
});
