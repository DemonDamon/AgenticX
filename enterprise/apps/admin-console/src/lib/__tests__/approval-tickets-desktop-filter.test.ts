import { describe, expect, it } from "vitest";

import {
  ticketVisibleToDesktopUser,
  type ApprovalTicketRecord,
} from "../approval-tickets-store";

function ticket(overrides: Partial<ApprovalTicketRecord> = {}): ApprovalTicketRecord {
  return {
    id: "t1",
    tenantId: "tenant",
    requesterId: "employee",
    resourceType: "tool",
    resourceValue: "demo/echo",
    paramsSha256: "a".repeat(64),
    status: "pending",
    allowSelfApprove: false,
    expiresAt: "2027-01-01T00:15:00.000Z",
    ...overrides,
  };
}

describe("ticketVisibleToDesktopUser", () => {
  it("filters tickets for desktop user", () => {
    const own = ticket({ id: "own", requesterId: "employee" });
    const othersPending = ticket({ id: "other", requesterId: "colleague" });
    const othersApproved = ticket({ id: "done", requesterId: "colleague", status: "approved" });

    expect(ticketVisibleToDesktopUser(own, "employee", false)).toBe(true);
    expect(ticketVisibleToDesktopUser(othersPending, "employee", false)).toBe(false);
    expect(ticketVisibleToDesktopUser(othersApproved, "employee", false)).toBe(false);

    expect(ticketVisibleToDesktopUser(othersPending, "approver", true)).toBe(true);
    expect(ticketVisibleToDesktopUser(othersApproved, "approver", true)).toBe(false);
    expect(ticketVisibleToDesktopUser(ticket({ requesterId: "approver", status: "approved" }), "approver", true)).toBe(true);
  });
});
