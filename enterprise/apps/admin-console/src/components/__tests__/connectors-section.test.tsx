// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ED-027 layer D: real AdminConnectorsSection mount over a recording
// read-only adminFetch double. The only interaction is clicking a synthetic
// catalog row to expand/collapse (component-owned state); no write-control
// is ever clicked and every request is recorded for exact-match assertion.

type FetchCall = { url: string; init?: { method?: string } };

const fetchCalls: FetchCall[] = [];

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as Response;
}

const CATALOG_FIXTURE = [
  { id: "cat_alpha", displayName: "Synth Alpha Connector", authType: "api_key", actionCount: 3 },
  { id: "cat_beta", displayName: "Synth Beta Connector", authType: "oauth2", actionCount: 0 },
];

const CONNECTIONS_FIXTURE = [
  {
    id: "conn_001",
    connectorId: "cat_alpha",
    name: "Synth First Conn",
    authType: "api_key",
    grantedScopes: ["read", "write"],
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "conn_002",
    connectorId: "cat_alpha",
    name: "Synth Second Conn",
    authType: "api_key",
    grantedScopes: ["read"],
    status: "revoked",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

let listResponder: () => Promise<Response> = async () =>
  jsonResponse({ code: "00000", data: { connectors: CATALOG_FIXTURE } });

vi.mock("../../lib/admin-client-auth", () => ({
  adminFetch: async (url: string, init?: { method?: string }) => {
    fetchCalls.push(init ? { url, init } : { url });
    if (url === "/api/admin/connectors") return listResponder();
    if (url === "/api/admin/connectors/cat_alpha/connections") {
      return jsonResponse({ code: "00000", data: { connections: CONNECTIONS_FIXTURE } });
    }
    return jsonResponse({ code: "40400", message: `unexpected request: ${url}` });
  },
}));

const stableT = (key: string, params?: { count?: number }) =>
  params?.count !== undefined ? `${key}:${params.count}` : key;
vi.mock("next-intl", () => ({
  useTranslations: () => stableT,
}));

import AdminConnectorsSection from "../../app/admin/_sections/connectors";

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mountSection(): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(AdminConnectorsSection));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await flush();
  return container;
}

function smallestContaining(text: string): HTMLElement {
  const candidates = Array.from(container!.querySelectorAll("div")).filter((el) =>
    el.textContent?.includes(text),
  );
  candidates.sort(
    (a, b) => (a.textContent?.length ?? Infinity) - (b.textContent?.length ?? Infinity),
  );
  const found = candidates[0];
  if (!found) throw new Error(`element not found for ${text}`);
  return found;
}

function connectionRowFor(name: string): HTMLElement {
  // Connection rows nest the name/sub-line in an info block; badges and
  // buttons are siblings under the row root, two levels up from the name.
  const info = smallestContaining(name);
  return info.parentElement?.parentElement ?? info;
}

function exactTextElements(root: HTMLElement, text: string): HTMLElement[] {
  return Array.from(root.querySelectorAll("*")).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && el.textContent?.trim() === text,
  );
}

function clickElement(element: HTMLElement): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fetchCalls.length = 0;
  listResponder = async () =>
    jsonResponse({ code: "00000", data: { connectors: CATALOG_FIXTURE } });
});

afterEach(async () => {
  if (root) {
    const current = root;
    await act(async () => {
      current.unmount();
    });
    root = undefined;
  }
  container?.remove();
  container = undefined;
  vi.unstubAllGlobals();
});

describe("AdminConnectorsSection display (offline mount)", () => {
  it("renders catalog rows without reading connections before selection", async () => {
    await mountSection();

    expect(container!.textContent).toContain("Synth Alpha Connector");
    expect(exactTextElements(container!, "authType: api_key · actionCount:3")).toHaveLength(1);
    expect(exactTextElements(container!, "authType: oauth2 · actionCount:0")).toHaveLength(1);
    expect(container!.textContent).toContain("Synth Beta Connector");
    expect(container!.textContent).not.toContain("Synth First Conn");
    expect(fetchCalls).toEqual([{ url: "/api/admin/connectors" }]);
  });

  it("loads connections on expand and shows per-row status, scopes and controls", async () => {
    await mountSection();
    const row = smallestContaining("Synth Alpha Connector");

    clickElement(row);
    await flush();

    expect(fetchCalls).toEqual([
      { url: "/api/admin/connectors" },
      { url: "/api/admin/connectors/cat_alpha/connections" },
    ]);

    const activeRow = connectionRowFor("Synth First Conn");
    expect(exactTextElements(activeRow, "conn_001 · api_key · scopes: read, write")).toHaveLength(1);
    expect(exactTextElements(activeRow, "active").length).toBeGreaterThanOrEqual(1);
    const activeButtons = Array.from(activeRow.querySelectorAll("button"));
    expect(activeButtons).toHaveLength(2);
    expect(activeButtons[0]!.textContent?.trim()).toBe("rotate");
    expect(activeButtons[1]!.innerHTML).toContain("lucide-trash-2");

    const revokedRow = connectionRowFor("Synth Second Conn");
    expect(exactTextElements(revokedRow, "conn_002 · api_key · scopes: read")).toHaveLength(1);
    expect(exactTextElements(revokedRow, "revoked").length).toBeGreaterThanOrEqual(1);
    expect(revokedRow.querySelectorAll("button")).toHaveLength(0);

    // Collapsing must not issue further requests.
    clickElement(row);
    await flush();
    expect(container!.textContent).not.toContain("Synth First Conn");
    expect(fetchCalls).toHaveLength(2);
  });

  it("shows the empty state when the catalog list is empty", async () => {
    listResponder = async () => jsonResponse({ code: "00000", data: { connectors: [] } });
    await mountSection();
    expect(container!.textContent).toContain("emptyConnectors");
    expect(fetchCalls).toEqual([{ url: "/api/admin/connectors" }]);
  });

  it("shows the loading state while the catalog request is pending", async () => {
    let resolveList: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      resolveList = resolve;
    });
    listResponder = () => pending;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(AdminConnectorsSection));
    });
    expect(container.textContent).toContain("states.loading");

    resolveList(jsonResponse({ code: "00000", data: { connectors: CATALOG_FIXTURE } }));
    await flush();
    expect(container.textContent).toContain("Synth Alpha Connector");
    expect(fetchCalls).toEqual([{ url: "/api/admin/connectors" }]);
  });
});
