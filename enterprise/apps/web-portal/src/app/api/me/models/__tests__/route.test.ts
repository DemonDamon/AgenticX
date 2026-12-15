import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../route";

const getSessionFromCookies = vi.fn();
const listAvailableModelsForUser = vi.fn();
const readDeptDefaultModelForUser = vi.fn();

vi.mock("../../../../../lib/session", () => ({
  getSessionFromCookies: (...args: unknown[]) => getSessionFromCookies(...args),
}));

vi.mock("../../../../../lib/admin-providers-reader", () => ({
  listAvailableModelsForUser: (...args: unknown[]) => listAvailableModelsForUser(...args),
  readDeptDefaultModelForUser: (...args: unknown[]) => readDeptDefaultModelForUser(...args),
}));

const SESSION = {
  userId: "u-ed026",
  tenantId: "t-ed026",
  email: "ed026@example.invalid",
  scopes: [],
  deptId: "d-ed026",
  sessionId: "s-ed026",
  mustChangePassword: false,
};

// ED-026 §5.1: the shared reader is invoked with the cookie-session identity
// and its result is passed through unchanged. Identical prefilled responses
// on both ends would prove nothing about cross-device sync; this file only
// pins this route's reader-call and passthrough contract.
describe("GET /api/me/models (ED-026 reader contract)", () => {
  beforeEach(() => {
    getSessionFromCookies.mockReset().mockResolvedValue(SESSION);
    listAvailableModelsForUser.mockReset().mockResolvedValue([{ id: "m-a" }, { id: "m-b" }]);
    readDeptDefaultModelForUser.mockReset().mockResolvedValue("m-b");
  });

  it("calls the shared reader with the session identity and passes fields through", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(listAvailableModelsForUser).toHaveBeenCalledTimes(1);
    expect(listAvailableModelsForUser).toHaveBeenCalledWith(
      "u-ed026",
      "ed026@example.invalid",
      "d-ed026",
    );
    expect(json.data.models).toEqual([{ id: "m-a" }, { id: "m-b" }]);
    expect(json.data.deptDefaultModelId).toBe("m-b");
    expect(readDeptDefaultModelForUser).toHaveBeenCalledWith(
      "u-ed026",
      "ed026@example.invalid",
      "d-ed026",
    );
  });

  it("follows a changed reader result on a second request", async () => {
    const first = await (await GET()).json();
    expect(first.data.models).toEqual([{ id: "m-a" }, { id: "m-b" }]);
    listAvailableModelsForUser.mockResolvedValue([{ id: "m-c" }]);
    const second = await (await GET()).json();
    expect(second.data.models).toEqual([{ id: "m-c" }]);
    expect(listAvailableModelsForUser).toHaveBeenCalledTimes(2);
  });

  it("returns 401 without a session and never calls the reader", async () => {
    getSessionFromCookies.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(listAvailableModelsForUser).not.toHaveBeenCalled();
    expect(readDeptDefaultModelForUser).not.toHaveBeenCalled();
  });
});
