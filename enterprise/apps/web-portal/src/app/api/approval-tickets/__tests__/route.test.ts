import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionAuthFromCookies = vi.fn();
const listApprovalTickets = vi.fn();

vi.mock("../../../../lib/session", () => ({
  getSessionAuthFromCookies: (...args: unknown[]) => getSessionAuthFromCookies(...args),
}));

vi.mock("../../../../lib/approval-tickets-store", () => ({
  listApprovalTickets: (...args: unknown[]) => listApprovalTickets(...args),
}));

describe("GET /api/approval-tickets", () => {
  beforeEach(() => {
    getSessionAuthFromCookies.mockReset();
    listApprovalTickets.mockReset();
  });

  it("lists pending tickets", async () => {
    getSessionAuthFromCookies.mockResolvedValue({
      session: { tenantId: "t1", userId: "u1" },
    });
    listApprovalTickets.mockResolvedValue([
      { id: "a1", requesterId: "u2", resourceValue: "erp/write_invoice", status: "pending" },
    ]);
    const { GET } = await import("../route");
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.tickets).toHaveLength(1);
    expect(body.data.tickets[0].status).toBe("pending");
  });
});
