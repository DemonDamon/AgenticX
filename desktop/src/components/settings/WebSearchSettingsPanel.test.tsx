/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import { WebSearchSettingsPanel } from "./WebSearchSettingsPanel";

type FetchCall = { url: string; method: string; body: Record<string, unknown> | null };

const SAVED_KEY = "saved-secret-key";

const INITIAL_CONFIG = {
  enabled: true,
  default_provider: "serper",
  max_results: 5,
  fetch_snippet_chars: 600,
  providers: { serper: { api_key: SAVED_KEY } },
};

function stubFetch(calls: FetchCall[]) {
  let savedConfig: Record<string, unknown> = INITIAL_CONFIG;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const href = String(url);
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ url: href, method, body });
      if (href.endsWith("/api/web-search/config") && method === "PUT") {
        savedConfig = body ?? savedConfig;
        return { ok: true, json: async () => ({ ok: true, config: savedConfig }) };
      }
      if (href.endsWith("/api/web-search/test")) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            error: null,
            hits: [{ title: "hit", url: "https://example.com", snippet: "s" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true, config: savedConfig }) };
    }),
  );
}

describe("WebSearchSettingsPanel", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    useAppStore.setState({ apiBase: "http://studio.test", apiToken: "tok" });
  });

  it("shows the saved api key masked and reveals it with the eye toggle", async () => {
    stubFetch([]);
    render(<WebSearchSettingsPanel />);
    const input = (await screen.findByDisplayValue(SAVED_KEY)) as HTMLInputElement;
    expect(input.getAttribute("type")).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "显示密钥" }));
    expect(input.getAttribute("type")).toBe("text");
    expect(input.value).toBe(SAVED_KEY);
  });

  it("saves the draft before testing connectivity", async () => {
    const calls: FetchCall[] = [];
    stubFetch(calls);
    render(<WebSearchSettingsPanel />);
    const select = await screen.findByRole("combobox");
    fireEvent.change(select, { target: { value: "searchapi" } });
    const input = await screen.findByPlaceholderText(/填写新密钥/);
    fireEvent.change(input, { target: { value: "test-secret-key" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连通" }));
    expect(await screen.findByText("连通性正常，已返回示例结果。")).toBeTruthy();
    const put = calls.find((c) => c.method === "PUT");
    const post = calls.find((c) => c.url.endsWith("/api/web-search/test"));
    expect(put).toBeTruthy();
    expect(post).toBeTruthy();
    expect(calls.indexOf(put!)).toBeLessThan(calls.indexOf(post!));
    expect(put!.body?.default_provider).toBe("searchapi");
    const providers = put!.body?.providers as Record<string, Record<string, unknown>>;
    expect(providers.searchapi?.api_key).toBe("test-secret-key");
  });
});
