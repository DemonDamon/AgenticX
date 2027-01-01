// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/i18n";
import { ApprovalInboxButton } from "./ApprovalInbox";

const listeners = new Set<() => void>();

const store = {
  apiBase: "http://127.0.0.1:9",
  apiToken: "local-studio", // gitleaks:allow
  managedApprovals: {} as Record<string, never[]>,
  removeManagedApproval: () => undefined,
  setManagedApprovals: () => undefined,
};

vi.mock("../store", () => {
  const React = require("react") as typeof import("react");
  const useAppStore = (selector: (state: typeof store) => unknown) => {
    const [, setTick] = React.useState(0);
    React.useEffect(() => {
      const listener = () => setTick((value) => value + 1);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }, []);
    return selector(store);
  };
  useAppStore.getState = () => store;
  return { useAppStore };
});

const DIGEST = "ab".repeat(32);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installFetch(options: {
  tickets?: unknown[];
  canApprove?: boolean;
  onDecide?: (init?: RequestInit) => void;
}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/approvals/pending")) {
      return jsonResponse({ ok: true, items: [] });
    }
    if (url.endsWith("/api/enterprise-approval-tickets")) {
      return jsonResponse({
        tickets: options.tickets ?? [],
        actor: { userId: "approver", canApprove: options.canApprove ?? true },
      });
    }
    if (url.includes("/api/enterprise-approval-tickets/") && init?.method === "POST") {
      options.onDecide?.(init);
      return jsonResponse({ ticket: { id: "tick-1", status: "rejected" } });
    }
    return new Response("missing", { status: 500 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function pendingTicket() {
  return {
    id: "tick-1",
    requesterId: "employee",
    resourceType: "tool",
    resourceValue: "demo/echo",
    paramsSha256: DIGEST,
    status: "pending",
    allowSelfApprove: false,
    expiresAt: "2027-01-01T00:15:00.000Z",
  };
}

function t(key: string, opts?: Record<string, unknown>): string {
  return i18n.t(key, { ns: "sidebar", ...opts });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ApprovalInboxButton enterprise tickets", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
  });

  it("shows enterprise pending ticket", async () => {
    installFetch({ tickets: [pendingTicket()] });
    render(<ApprovalInboxButton />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: t("approvals.title") }).textContent).toContain("1");
    });
    fireEvent.click(screen.getByRole("button", { name: t("approvals.title") }));
    expect(screen.getByText("demo/echo")).toBeTruthy();
    expect(screen.getByText(t("approvals.sourceEnterprise"))).toBeTruthy();
  });

  it("expands digest and expiry", async () => {
    installFetch({ tickets: [pendingTicket()] });
    render(<ApprovalInboxButton />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: t("approvals.title") })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: t("approvals.title") }));
    fireEvent.click(screen.getByText("demo/echo"));
    expect(screen.getByText(t("approvals.paramsDigest"))).toBeTruthy();
    expect(screen.getByText(DIGEST)).toBeTruthy();
    expect(screen.getByText(t("approvals.expiresAt"))).toBeTruthy();
    expect(screen.getByText("2027-01-01T00:15:00.000Z")).toBeTruthy();
  });

  it("posts reject decision", async () => {
    const decisions: string[] = [];
    installFetch({
      tickets: [pendingTicket()],
      onDecide: (init) => {
        decisions.push(String(init?.body ?? ""));
      },
    });
    render(<ApprovalInboxButton />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: t("approvals.title") })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: t("approvals.title") }));
    fireEvent.click(screen.getByRole("button", { name: t("approvals.deny") }));
    await waitFor(() => {
      expect(decisions).toEqual([JSON.stringify({ decision: "reject" })]);
    });
  });

  it("hides decide buttons without approve right", async () => {
    installFetch({ tickets: [pendingTicket()], canApprove: false });
    render(<ApprovalInboxButton />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: t("approvals.title") })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: t("approvals.title") }));
    expect(screen.getByText("demo/echo")).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("approvals.approve") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("approvals.deny") })).toBeNull();
  });

  it("fetch headers omit enterprise pat", async () => {
    const fetchMock = installFetch({ tickets: [pendingTicket()] });
    render(<ApprovalInboxButton />);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some((call) => String(call[0]).endsWith("/api/enterprise-approval-tickets")),
      ).toBe(true);
    });
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit | undefined;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(JSON.stringify(headers)).not.toContain("agx-pat-");
      expect(headers["x-agx-desktop-token"]).toBe("local-studio");
    }
  });
});
