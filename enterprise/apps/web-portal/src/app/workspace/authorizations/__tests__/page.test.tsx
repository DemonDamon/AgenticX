import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

vi.mock("../../../../lib/session", () => ({
  getWorkspaceSessionFromCookies: async () => ({
    status: "ready",
    session: { userId: "u-oauth", tenantId: "t-oauth", email: "oauth@example.invalid" },
  }),
}));

vi.mock("../../../../lib/user-oauth-store", () => ({
  listUserGrants: async () => [
    {
      server: "docs",
      displayName: "Docs Service",
      expiresAt: "2026-12-31T12:00:00.000Z",
      scopes: "read",
    },
  ],
}));

import AuthorizationsPage from "../page";

describe("workspace authorizations page", () => {
  it("testAuthorizationsPageListsExpiryWithoutTokens", async () => {
    const ui = await AuthorizationsPage();
    const { renderToStaticMarkup } = await import("react-dom/server");
    const html = renderToStaticMarkup(ui);
    expect(html).toContain("Docs Service");
    expect(html).toContain("2026-12-31T12:00:00.000Z");
    expect(html).not.toContain("access_token");
    expect(html).not.toContain("tok-");
  });
});
