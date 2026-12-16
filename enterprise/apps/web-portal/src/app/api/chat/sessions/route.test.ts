import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeSessionListCursor,
  encodeSessionListCursor,
} from "../../../../lib/chat-history/session-list-cursor";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  list: vi.fn(),
  listPage: vi.fn(),
  getProject: vi.fn(),
  create: vi.fn(),
}));

vi.mock("../../../../lib/session", () => ({
  getSessionFromCookies: mocks.getSession,
  passwordChangeRequiredResponse: vi.fn(),
}));
vi.mock("../../../../lib/chat-history", () => ({
  listChatSessions: mocks.list,
  listChatSessionsPage: mocks.listPage,
  createChatSession: mocks.create,
}));
vi.mock("../../../../lib/collab-room", () => {
  class CollabRoomForbiddenError extends Error {
    public constructor(message = "not a room member") {
      super(message);
      this.name = "CollabRoomForbiddenError";
    }
  }
  class CollabRoomNotFoundError extends Error {
    public constructor(message = "room not found") {
      super(message);
      this.name = "CollabRoomNotFoundError";
    }
  }
  return {
    getProject: mocks.getProject,
    CollabRoomForbiddenError,
    CollabRoomNotFoundError,
  };
});

import { GET, POST } from "./route";
import { CollabRoomForbiddenError, CollabRoomNotFoundError } from "../../../../lib/collab-room";

const PROJECT_A = "01JPROJECT0000000000000A";

const identity = { tenantId: "tenant-a", userId: "user-a" };
const cursor = {
  pinnedAt: null,
  createdAt: "2026-09-19T10:00:00.000Z",
  id: "01J00000000000000000000001",
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue(identity);
  mocks.listPage.mockResolvedValue({ sessions: [], nextCursor: null });
  mocks.getProject.mockResolvedValue({ project: { id: PROJECT_A }, rooms: [] });
  mocks.create.mockResolvedValue({ id: "01J00000000000000000000099" });
});

function postRequest(body: unknown): Request {
  return new Request("http://localhost/api/chat/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("GET /api/chat/sessions pagination", () => {
  it("returns a bounded page and next_cursor", async () => {
    mocks.listPage.mockResolvedValue({ sessions: [{ id: cursor.id }], nextCursor: cursor });
    const response = await GET(new Request("http://localhost/api/chat/sessions?limit=40"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.sessions).toEqual([{ id: cursor.id }]);
    expect(body.data.next_cursor).toEqual(encodeSessionListCursor(cursor));
    expect(decodeSessionListCursor(body.data.next_cursor)).toEqual(cursor);
    expect(mocks.listPage).toHaveBeenCalledWith(identity, { limit: 40, cursor: null, projectId: null });
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("pages with the default size when only a cursor is present", async () => {
    const encoded = encodeSessionListCursor(cursor);
    const response = await GET(new Request(
      `http://localhost/api/chat/sessions?cursor=${encoded}`,
    ));
    expect(response.status).toBe(200);
    expect(mocks.listPage).toHaveBeenCalledWith(identity, { limit: 40, cursor, projectId: null });
  });

  it("rejects malformed cursors and oversized pages", async () => {
    for (const search of ["?limit=101", "?limit=0", "?limit=40&cursor=bad", "?cursor=bad"]) {
      const response = await GET(new Request(`http://localhost/api/chat/sessions${search}`));
      expect(response.status).toBe(400);
    }
    expect(mocks.listPage).not.toHaveBeenCalled();
  });

  it("keeps the unpaged response shape when no paging params are present", async () => {
    mocks.list.mockResolvedValue([{ id: cursor.id }]);
    const response = await GET(new Request("http://localhost/api/chat/sessions"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toEqual({ sessions: [{ id: cursor.id }] });
    expect(body.data).not.toHaveProperty("next_cursor");
    expect(mocks.list).toHaveBeenCalledWith(identity, { projectId: null });
    expect(mocks.listPage).not.toHaveBeenCalled();
  });
});

describe("GET /api/chat/sessions project_id member gate (ED-080)", () => {
  it("passes the project key through after membership, full-list path", async () => {
    mocks.list.mockResolvedValue([{ id: cursor.id }]);
    const response = await GET(new Request(`http://localhost/api/chat/sessions?project_id=${PROJECT_A}`));
    expect(response.status).toBe(200);
    expect(mocks.getProject).toHaveBeenCalledWith({ tenantId: "tenant-a", userId: "user-a" }, PROJECT_A);
    expect(mocks.list).toHaveBeenCalledWith(identity, { projectId: PROJECT_A });
    expect(mocks.getProject.mock.invocationCallOrder[0]!).toBeLessThan(mocks.list.mock.invocationCallOrder[0]!);
  });

  it("passes the project key through after membership, paged path", async () => {
    const response = await GET(new Request(`http://localhost/api/chat/sessions?limit=2&project_id=${PROJECT_A}`));
    expect(response.status).toBe(200);
    expect(mocks.getProject).toHaveBeenCalledWith({ tenantId: "tenant-a", userId: "user-a" }, PROJECT_A);
    expect(mocks.listPage).toHaveBeenCalledWith(identity, { limit: 2, cursor: null, projectId: PROJECT_A });
    expect(mocks.getProject.mock.invocationCallOrder[0]!).toBeLessThan(mocks.listPage.mock.invocationCallOrder[0]!);
  });

  it("refuses a non-member with 40301 and never lists", async () => {
    mocks.getProject.mockRejectedValue(new CollabRoomForbiddenError());
    const response = await GET(new Request(`http://localhost/api/chat/sessions?project_id=${PROJECT_A}`));
    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.error.code).toBe("40301");
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.listPage).not.toHaveBeenCalled();
  });

  it("refuses an unknown or cross-tenant project with 40401 and never lists", async () => {
    mocks.getProject.mockRejectedValue(new CollabRoomNotFoundError());
    const response = await GET(new Request(`http://localhost/api/chat/sessions?limit=2&project_id=${PROJECT_A}`));
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.error.code).toBe("40401");
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.listPage).not.toHaveBeenCalled();
  });

  it("rejects an over-long project key before the member gate or the store", async () => {
    const response = await GET(new Request(`http://localhost/api/chat/sessions?project_id=${"x".repeat(65)}`));
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("40001");
    expect(body.error.message).toBe("invalid project_id");
    expect(mocks.getProject).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.listPage).not.toHaveBeenCalled();
  });

  it("validates limit before the member gate", async () => {
    const response = await GET(new Request(`http://localhost/api/chat/sessions?limit=0&project_id=${PROJECT_A}`));
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("40001");
    expect(body.error.message).toBe("invalid history page limit");
    expect(mocks.getProject).not.toHaveBeenCalled();
    expect(mocks.listPage).not.toHaveBeenCalled();
  });

  it("surfaces unknown member-gate errors as 50001", async () => {
    mocks.getProject.mockRejectedValue(new Error("boom"));
    const response = await GET(new Request(`http://localhost/api/chat/sessions?project_id=${PROJECT_A}`));
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe("50001");
    expect(mocks.list).not.toHaveBeenCalled();
  });
});

describe("POST /api/chat/sessions project_id (ED-080)", () => {
  it("creates a personal session with projectId null when no key is sent", async () => {
    const response = await POST(postRequest({}));
    expect(response.status).toBe(200);
    expect(mocks.create).toHaveBeenCalledWith(identity, { title: "New chat", activeModel: undefined, projectId: null });
    expect(mocks.getProject).not.toHaveBeenCalled();
  });

  it("creates inside a member project and persists the key", async () => {
    const response = await POST(postRequest({ title: "In A", active_model: "m1", project_id: PROJECT_A }));
    expect(response.status).toBe(200);
    expect(mocks.getProject).toHaveBeenCalledWith({ tenantId: "tenant-a", userId: "user-a" }, PROJECT_A);
    expect(mocks.create).toHaveBeenCalledWith(identity, { title: "In A", activeModel: "m1", projectId: PROJECT_A });
    expect(mocks.getProject.mock.invocationCallOrder[0]!).toBeLessThan(mocks.create.mock.invocationCallOrder[0]!);
  });

  it("treats a non-string project_id as no key", async () => {
    const response = await POST(postRequest({ project_id: 42 }));
    expect(response.status).toBe(200);
    expect(mocks.create).toHaveBeenCalledWith(identity, { title: "New chat", activeModel: undefined, projectId: null });
    expect(mocks.getProject).not.toHaveBeenCalled();
  });

  it("refuses a non-member create with 40301 and never creates", async () => {
    mocks.getProject.mockRejectedValue(new CollabRoomForbiddenError());
    const response = await POST(postRequest({ title: "Nope", project_id: PROJECT_A }));
    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.error.code).toBe("40301");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("rejects an over-long project key before the gate or the store", async () => {
    const response = await POST(postRequest({ project_id: "x".repeat(65) }));
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("40001");
    expect(body.error.message).toBe("invalid project_id");
    expect(mocks.getProject).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
