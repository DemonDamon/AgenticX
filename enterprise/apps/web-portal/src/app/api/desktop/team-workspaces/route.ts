import { NextResponse } from "next/server";
import { isValidUlid } from "../../../../lib/chat-history";
import { teamWorkspaceCommand, type TeamWorkspaceCommand } from "../../../../lib/collab-room";
import { collabRoomBadRequest } from "../../../../lib/collab-room-http";
import { resolveDesktopIdentity } from "../../../../lib/desktop-auth";
import {
  desktopRoomContext,
  desktopRoomErrorResponse,
  desktopRoomUnauthorized,
  isValidCollabUserId,
} from "../../../../lib/desktop-collab-room-http";

function parseCommand(body: unknown): TeamWorkspaceCommand | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { action, title, team_id, user_id, project_id } = body as Record<string, unknown>;
  if (action === "create") {
    const name = typeof title === "string" ? title.trim() : "";
    return name && name.length <= 160 ? { action, title: name } : null;
  }
  if (typeof team_id !== "string" || !isValidUlid(team_id)) return null;
  if (action === "dissolve") return { action, team_id };
  if (action === "invite" || action === "transfer") {
    return typeof user_id === "string" && user_id !== "meta" && isValidCollabUserId(user_id)
      ? { action, team_id, user_id } : null;
  }
  if (action === "link" || action === "unlink") {
    return typeof project_id === "string" && isValidUlid(project_id) ? { action, team_id, project_id } : null;
  }
  return null;
}

export async function POST(request: Request) {
  const identity = await resolveDesktopIdentity(request);
  if (!identity) return desktopRoomUnauthorized();
  const command = parseCommand(await request.json().catch(() => null));
  if (!command) return collabRoomBadRequest("invalid team workspace command");
  try {
    const data = await teamWorkspaceCommand(desktopRoomContext(identity), command);
    return NextResponse.json({ code: "00000", message: "ok", data });
  } catch (error) {
    return desktopRoomErrorResponse(error);
  }
}
