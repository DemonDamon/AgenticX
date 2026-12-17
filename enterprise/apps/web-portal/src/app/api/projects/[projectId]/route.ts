import { NextResponse } from "next/server";
import { isValidUlid } from "../../../../lib/chat-history";
import { deleteProject, getProject, renameProject } from "../../../../lib/collab-room";
import {
  collabRoomBadRequest,
  collabRoomErrorResponse,
  collabRoomUnauthorized,
  toCollabRoomContext,
} from "../../../../lib/collab-room-http";
import { getSessionFromCookies, passwordChangeRequiredResponse } from "../../../../lib/session";

type Params = Promise<{ projectId: string }>;

export async function GET(_request: Request, segmentData: { params: Params }) {
  const session = await getSessionFromCookies();
  if (!session) return collabRoomUnauthorized();
  if (session.mustChangePassword) return passwordChangeRequiredResponse();
  const { projectId } = await segmentData.params;
  if (!isValidUlid(projectId)) return collabRoomBadRequest("invalid project id");
  try {
    const detail = await getProject(toCollabRoomContext(session), projectId);
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { project: detail.project, rooms: detail.rooms },
    });
  } catch (error) {
    return collabRoomErrorResponse(error);
  }
}

export async function PATCH(request: Request, segmentData: { params: Params }) {
  const session = await getSessionFromCookies();
  if (!session) return collabRoomUnauthorized();
  if (session.mustChangePassword) return passwordChangeRequiredResponse();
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
    const project = await renameProject(toCollabRoomContext(session), projectId, { name });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { project },
    });
  } catch (error) {
    return collabRoomErrorResponse(error);
  }
}

export async function DELETE(_request: Request, segmentData: { params: Params }) {
  const session = await getSessionFromCookies();
  if (!session) return collabRoomUnauthorized();
  if (session.mustChangePassword) return passwordChangeRequiredResponse();
  const { projectId } = await segmentData.params;
  if (!isValidUlid(projectId)) return collabRoomBadRequest("invalid project id");
  try {
    await deleteProject(toCollabRoomContext(session), projectId);
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: { deleted: true },
    });
  } catch (error) {
    return collabRoomErrorResponse(error);
  }
}
