import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-051 模型可见性边界：不可见模型必须在门户代理层转发前被拦截（40301），
// 可见模型放行时不得依赖可选的 route/model 字段（existing 行为：selected?.route 才设 thinkingModel）。
const listAvailableModelsForUserMock = vi.fn();
const isPlatformFeatureAllowedForUser = vi.fn();

vi.mock("@agenticx/iam-core", () => ({
  loadAuthUserByEmail: vi.fn(),
  listUserOptOuts: vi.fn(async () => []),
  resolveAssignmentKeysForUser: vi.fn(async () => ["all"]),
  listUserGroupIdsForUser: vi.fn(async () => []),
  getUserRolesDetail: vi.fn(async () => ({ roleCodes: ["member"], scopes: [] })),
  resolveDatabaseConfig: () => ({ dialect: "postgresql" }),
  getIamDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [],
        }),
      }),
    }),
  }),
  createMysqlDb: vi.fn(),
}));

vi.mock("../../../../../lib/session", () => ({
  ACCESS_COOKIE: "access",
  REFRESH_COOKIE: "refresh",
  getSessionAuthFromCookies: vi.fn(),
  isAuthCookieSecure: vi.fn(() => false),
}));

vi.mock("../../../../../lib/chat-history", () => ({
  isChatSessionOwned: vi.fn(),
}));

vi.mock("../../../../../lib/chat-history-http", () => ({
  toChatHistoryContext: vi.fn((session: unknown) => session),
}));

vi.mock("../../../../../lib/admin-providers-reader", () => ({
  listAvailableModelsForUser: (...args: unknown[]) => listAvailableModelsForUserMock(...args),
}));

vi.mock("../../../../../lib/auth-runtime", () => ({
  refreshTokens: vi.fn(),
}));

vi.mock("../../../../../lib/deep-research/orchestrator", () => ({
  runDeepResearchTurn: vi.fn(async () => new Response("deep", { status: 200 })),
}));

vi.mock("../../../../../lib/deep-research/artifact-store", () => ({
  defaultArtifactStore: {},
}));

vi.mock("../../../../../lib/web-search/tool-loop", () => ({
  runWebSearchTurn: vi.fn(async () => new Response("search", { status: 200 })),
}));

vi.mock("../../../../../lib/web-search/tenant-config", () => ({
  loadTenantWebSearchConfig: vi.fn(),
}));

vi.mock("../../../../../lib/capability-packs-reader", () => ({
  isPlatformFeatureAllowedForUser: (...args: unknown[]) => isPlatformFeatureAllowedForUser(...args),
}));

import { getSessionAuthFromCookies } from "../../../../../lib/session";
import { isChatSessionOwned } from "../../../../../lib/chat-history";
import { POST } from "../route";

const session = {
  userId: "u1",
  tenantId: "t1",
  email: "u@example.com",
  deptId: "d1",
  sessionId: "auth-sess",
};

function request(model: string): Request {
  return new Request("http://localhost/api/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-chat-session-id": "chat-1",
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: "hi" }],
    }),
  });
}

describe("chat completions model visibility", () => {
  beforeEach(() => {
    listAvailableModelsForUserMock.mockReset();
    isPlatformFeatureAllowedForUser.mockReset();
    vi.mocked(getSessionAuthFromCookies).mockResolvedValue({
      session,
      accessToken: "tok",
      refreshToken: "ref",
    } as never);
    vi.mocked(isChatSessionOwned).mockResolvedValue(true);
  });

  it("rejects chat completion for a model outside the user visible set", async () => {
    listAvailableModelsForUserMock.mockResolvedValue([]);
    const fetchMock = vi.fn(async () => new Response("data: [DONE]\n\n", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await POST(request("onprem/model-x"));
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      expect(body.error?.code).toBe("40301");
      expect(body.error?.message).toContain("不在您的可见范围内");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("队列已切换时旧版请求返回 40301 且不转发", async () => {
    // 队列已钉新版: 有效集只含 p/new, 旧缓存页面携带 p/old 请求必须在转发前被拦截.
    listAvailableModelsForUserMock.mockResolvedValue([
      { id: "p/new", provider: "p", model: "new" },
    ]);
    const fetchMock = vi.fn(async () => new Response("data: [DONE]\n\n", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await POST(request("p/old"));
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe("40301");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("forwards visible private model without depending on optional fields", async () => {
    // 故意只给 id（与既有测试桩同形），不给 route/model：转发路径不得依赖这两个字段。
    listAvailableModelsForUserMock.mockResolvedValue([{ id: "onprem/model-x" }]);
    const fetchMock = vi.fn(async () =>
      Promise.resolve(
        new Response("data: [DONE]\n\n", {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await POST(request("onprem/model-x"));
      expect(res.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(String(url)).toContain("/v1/chat/completions");
      const headers = init.headers as Record<string, string>;
      expect(headers["x-agenticx-provider"]).toBe("onprem");
      const forwarded = JSON.parse(String(init.body)) as { model?: string };
      expect(forwarded.model).toBe("model-x");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("裸名不可见模型返回40301", async () => {
    listAvailableModelsForUserMock.mockResolvedValue([{ id: "coding-visible" }]);
    const fetchMock = vi.fn(async () => new Response("data: [DONE]\n\n", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await POST(request("coding-hidden"));
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe("40301");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("裸名可见虚拟模型放行", async () => {
    listAvailableModelsForUserMock.mockResolvedValue([{ id: "coding-fast" }]);
    const fetchMock = vi.fn(async () =>
      Promise.resolve(
        new Response("data: [DONE]\n\n", {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await POST(request("coding-fast"));
      expect(res.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
