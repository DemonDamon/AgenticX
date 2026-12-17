import { NextResponse } from "next/server";
import { isValidUlid } from "../../../../../lib/chat-history";
import { deleteProject, getProject, renameProject } from "../../../../../lib/collab-room";
import { collabRoomBadRequest } from "../../../../../lib/collab-room-http";
import { resolveDesktopIdentity } from "../../../../../lib/desktop-auth";
import {
  desktopRoomContext,
  desktopRoomErrorResponse,
  desktopRoomUnauthorized,
  recordCollabAudit,
} from "../../../../../lib/desktop-collab-room-http";

type Params = Promise<{ projectId: string }>;

export async function GET(request: Request, segmentData: { params: Params }) {
  const identity = await resolveDesktopIdentity(request);
  if (!identity) return desktopRoomUnauthorized();
  const { projectId } = await segmentData.params;
  if (!isValidUlid(projectId)) return collabRoomBadRequest("invalid project id");
  try {
    const detail = await getProject(desktopRoomContext(identity), projectId);
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { project: detail.project, rooms: detail.rooms },
    });
  } catch (error) {
    return desktopRoomErrorResponse(error);
  }
}

export async function PATCH(request: Request, segmentData: { params: Params }) {
  const identity = await resolveDesktopIdentity(request);
  if (!identity) return desktopRoomUnauthorized();
  const { projectId } = await segmentData.params;
  if (!isValidUlid(projectId)) return collabRoomBadRequest("invalid project id");
  let body: { name?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return collabRoomBadRequest("invalid json body");
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return collabRoomBadRequest("name required");
  try {
    const project = await renameProject(desktopRoomContext(identity), projectId, { name });
    await recordCollabAudit({
      tenantId: identity.tenantId,
      actorUserId: identity.userId,
      eventType: "project.rename",
      targetKind: "project",
      targetId: project.id,
      detail: { name: project.name },
    });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { project },
    });
  } catch (error) {
    return desktopRoomErrorResponse(error);
  }
}

export async function DELETE(request: Request, segmentData: { params: Params }) {
  const identity = await resolveDesktopIdentity(request);
  if (!identity) return desktopRoomUnauthorized();
  const { projectId } = await segmentData.params;
  if (!isValidUlid(projectId)) return collabRoomBadRequest("invalid project id");
  try {
    await deleteProject(desktopRoomContext(identity), projectId);
    await recordCollabAudit({
      tenantId: identity.tenantId,
      actorUserId: identity.userId,
      eventType: "project.delete",
      targetKind: "project",
      targetId: projectId,
      detail: {},
    });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { deleted: true },
    });
  } catch (error) {
    return desktopRoomErrorResponse(error);
  }
}
