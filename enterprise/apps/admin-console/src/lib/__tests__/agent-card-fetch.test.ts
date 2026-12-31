import { describe, expect, it, vi } from "vitest";

import { fetchAgentCard } from "../agent-card-fetch";

describe("fetchAgentCard outbound guard", () => {
  it("rejects loopback card url", async () => {
    const fetchImpl = vi.fn();
    await expect(
      fetchAgentCard("http://127.0.0.1/card.json", {
        fetchImpl,
        resolveAddresses: async () => [{ address: "127.0.0.1", family: 4 }],
      }),
    ).rejects.toThrow(/名片地址不可访问/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects metadata card url", async () => {
    const fetchImpl = vi.fn();
    await expect(
      fetchAgentCard("http://169.254.169.254/latest/meta-data", {
        fetchImpl,
        resolveAddresses: async () => [{ address: "169.254.169.254", family: 4 }],
      }),
    ).rejects.toThrow(/名片地址不可访问/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects redirect to private address", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(null, { status: 302, headers: { location: "http://10.0.0.8/card" } });
    });
    await expect(
      fetchAgentCard("https://cards.example.com/agent.json", {
        fetchImpl,
        resolveAddresses: async (host: string) =>
          host === "cards.example.com"
            ? [{ address: "8.8.8.8", family: 4 }]
            : [{ address: "10.0.0.8", family: 4 }],
      }),
    ).rejects.toThrow(/名片地址不可访问/);
  });

  it("rejects oversized card body", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response("x".repeat(10), {
        status: 200,
        headers: { "content-length": String(262144 + 1), "content-type": "application/json" },
      });
    });
    await expect(
      fetchAgentCard("https://cards.example.com/agent.json", {
        fetchImpl,
        resolveAddresses: async () => [{ address: "8.8.8.8", family: 4 }],
      }),
    ).rejects.toThrow(/名片内容不合法|名片地址不可访问/);
  });
});
