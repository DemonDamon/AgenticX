import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDesktopShare,
  revokeDesktopShare,
  revokeSharesForLocalSessions,
  type DesktopShareCreateInput,
} from "../electron/desktop-share-client";
import { listDesktopSharesForSession, recordDesktopShare } from "../electron/desktop-share-registry";
const SYNTHETIC_PAT_VALUE = "synthetic-pat-value";

const DEPS_BASE = {
  baseUrl: "https://p.example.com",
  token: SYNTHETIC_PAT_VALUE,
};

const GRANTEE = "01HZX3NDEKTSV4RRFFQ69G5FAV";
const SHARE_ID = "01SHARE0AAAAAAAAAAAAAAAAAA";

const tempHomes: string[] = [];

function tempHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), "agx-desktop-share-client-"));
  tempHomes.push(home);
  return home;
}

afterEach(() => {
  for (const home of tempHomes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

function receiptBody() {
  return JSON.stringify({
    code: "00000",
    message: "ok",
    data: {
      shareId: SHARE_ID,
      granteeId: GRANTEE,
      allowDownload: false,
      expiresAt: "2027-03-16T00:00:00.000Z",
      artifactCount: 0,
      containsArtifacts: false,
      toolSummarySource: "missing",
      sourceSessionId: "portal-session-1",
      desktopSourceSessionId: "local-session-1",
    },
  });
}

describe("desktop-share-client", () => {
  it("posts snapshot to portal shares endpoint", async () => {
    let capturedUrl = "";
    let captured: RequestInit | undefined;
    const input = {
      granteeId: GRANTEE,
      allowDownload: false,
      title: "桌面分享源 · 周报",
      desktopSourceSessionId: "local-session-1",
      granteeDisplayName: "ED068-DISPLAY-ONLY-NAME",
      messages: [
        { role: "user", content: "ED068-SHARE-QUESTION", created_at: "2023-11-14T22:13:20.000Z" },
        { role: "assistant", content: "ED068-SHARE-ANSWER" },
      ],
    } as unknown as DesktopShareCreateInput;

    const result = await createDesktopShare(
      {
        ...DEPS_BASE,
        fetchImpl: async (url, init) => {
          capturedUrl = url;
          captured = init;
          return new Response(receiptBody(), { status: 200 });
        },
      },
      input,
    );

    expect(result.ok).toBe(true);
    expect(capturedUrl).toBe("https://p.example.com/api/desktop/shares");
    expect((captured?.method ?? "").toUpperCase()).toBe("POST");
    const headers = captured?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer synthetic-pat-value");
    expect(headers["content-type"]).toBe("application/json");

    const rawBody = String(captured?.body ?? "");
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ["allowDownload", "desktopSourceSessionId", "granteeId", "messages", "title"].sort(),
    );
    expect(body.granteeId).toBe(GRANTEE);
    expect(body.allowDownload).toBe(false);
    expect(rawBody).not.toContain("ED068-DISPLAY-ONLY-NAME");

    if (!result.ok) throw new Error("expected ok");
    expect(result.data.shareId).toBe(SHARE_ID);
    expect(result.data.expiresAt).toBe("2027-03-16T00:00:00.000Z");
    expect(result.data.containsArtifacts).toBe(false);
    expect(result.data.toolSummarySource).toBe("missing");
  });

  it("includes artifacts in the body only when non-empty", async () => {
    let captured: RequestInit | undefined;
    const artifacts = [
      { path: "notes/report.md", title: "report.md", mimeType: "text/markdown", content: "# 报告" },
      { path: "data.csv", title: "data.csv", mimeType: "text/csv", content: "a,b\n1,2" },
    ];
    const result = await createDesktopShare(
      {
        ...DEPS_BASE,
        fetchImpl: async (_url, init) => {
          captured = init;
          return new Response(receiptBody(), { status: 200 });
        },
      },
      {
        granteeId: GRANTEE,
        title: "带制品分享",
        desktopSourceSessionId: "local-session-1",
        messages: [{ role: "user", content: "q" }],
        artifacts,
      },
    );
    expect(result.ok).toBe(true);
    const body = JSON.parse(String(captured?.body ?? "{}")) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ["allowDownload", "artifacts", "desktopSourceSessionId", "granteeId", "messages", "title"].sort(),
    );
    expect(body.artifacts).toEqual(artifacts);
  });

  it("maps auth and scope errors without leaking token", async () => {
    const cases: Array<{ status: number; body: string; error: string }> = [
      {
        status: 401,
        body: JSON.stringify({ code: "40101", message: "企业登录已失效，请重新登录" }),
        error: "企业登录已失效，请重新登录",
      },
      {
        status: 403,
        body: JSON.stringify({ error: { code: "40301", message: "desktop PAT scope required" } }),
        error: "desktop PAT scope required",
      },
      {
        status: 400,
        body: JSON.stringify({ error: { code: "40001", message: "messages too large" } }),
        error: "messages too large",
      },
      {
        status: 404,
        body: JSON.stringify({ error: { code: "40401", message: "share not found" } }),
        error: "share not found",
      },
    ];

    for (const item of cases) {
      const result = await createDesktopShare(
        {
          ...DEPS_BASE,
          fetchImpl: async () => new Response(item.body, { status: item.status }),
        },
        {
          granteeId: GRANTEE,
          allowDownload: false,
          messages: [{ role: "user", content: "ED068-SHARE-QUESTION" }],
        },
      );
      expect(result).toEqual({ ok: false, status: item.status, error: item.error });
      if (result.ok) continue;
      expect(result.error).not.toContain(SYNTHETIC_PAT_VALUE);
      expect(result.error).not.toContain("ED068-SHARE-QUESTION");
    }

    const leaky = await createDesktopShare(
      {
        ...DEPS_BASE,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: { code: "40001", message: "bad synthetic-pat-value ED068-SHARE-QUESTION" },
            }),
            { status: 400 },
          ),
      },
      {
        granteeId: GRANTEE,
        messages: [{ role: "user", content: "ED068-SHARE-QUESTION" }],
      },
    );
    expect(leaky.ok).toBe(false);
    if (!leaky.ok) {
      expect(leaky.error).not.toContain(SYNTHETIC_PAT_VALUE);
      expect(leaky.error).not.toContain("ED068-SHARE-QUESTION");
    }
  });

  it("revokeDesktopShare deletes by share id and maps not-found", async () => {
    let capturedUrl = "";
    let captured: RequestInit | undefined;
    const okResult = await revokeDesktopShare(
      {
        ...DEPS_BASE,
        fetchImpl: async (url, init) => {
          capturedUrl = url;
          captured = init;
          return new Response(
            JSON.stringify({
              code: "00000",
              message: "ok",
              data: { shareId: SHARE_ID, revokedAt: "2026-12-16T00:00:00.000Z", downloadedCopiesReclaimable: false },
            }),
            { status: 200 },
          );
        },
      },
      SHARE_ID,
    );
    expect(capturedUrl).toBe(`https://p.example.com/api/desktop/shares/${SHARE_ID}`);
    expect((captured?.method ?? "").toUpperCase()).toBe("DELETE");
    expect(okResult.ok).toBe(true);
    if (!okResult.ok) throw new Error("expected ok");
    expect(okResult.data.downloadedCopiesReclaimable).toBe(false);

    const missing = await revokeDesktopShare(
      {
        ...DEPS_BASE,
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: { code: "40401", message: "share not found" } }), {
            status: 404,
          }),
      },
      SHARE_ID,
    );
    expect(missing).toEqual({ ok: false, status: 404, error: "share not found" });
  });

  it("revokeSharesForLocalSessions revokes registered shares best-effort", async () => {
    const home = tempHome();
    recordDesktopShare(
      {
        shareId: "share-ok-1",
        desktopSourceSessionId: "local-session-1",
        granteeId: GRANTEE,
        granteeDisplayName: "Alice",
        title: "周报",
        createdAt: "2026-12-16T00:00:00.000Z",
        expiresAt: "2027-03-16T00:00:00.000Z",
      },
      home,
    );
    recordDesktopShare(
      {
        shareId: "share-fail-1",
        desktopSourceSessionId: "local-session-1",
        granteeId: GRANTEE,
        granteeDisplayName: "Bob",
        title: "周报",
        createdAt: "2026-12-16T00:00:00.000Z",
        expiresAt: "2027-03-16T00:00:00.000Z",
      },
      home,
    );
    recordDesktopShare(
      {
        shareId: "share-other-1",
        desktopSourceSessionId: "local-session-2",
        granteeId: GRANTEE,
        granteeDisplayName: "Carol",
        title: "其他会话",
        createdAt: "2026-12-16T00:00:00.000Z",
        expiresAt: "2027-03-16T00:00:00.000Z",
      },
      home,
    );

    const requested: string[] = [];
    const result = await revokeSharesForLocalSessions(
      {
        ...DEPS_BASE,
        fetchImpl: async (url) => {
          requested.push(url);
          if (url.endsWith("/share-ok-1")) {
            return new Response(
              JSON.stringify({
                code: "00000",
                message: "ok",
                data: { shareId: "share-ok-1", downloadedCopiesReclaimable: false },
              }),
              { status: 200 },
            );
          }
          throw new Error("network down");
        },
      },
      ["local-session-1", "local-session-unregistered"],
      home,
    );

    expect(result).toEqual({ revoked: ["share-ok-1"], failed: ["share-fail-1"] });
    expect(requested).toEqual([
      "https://p.example.com/api/desktop/shares/share-ok-1",
      "https://p.example.com/api/desktop/shares/share-fail-1",
    ]);
    expect(listDesktopSharesForSession("local-session-1", home).map((entry) => entry.shareId)).toEqual([
      "share-fail-1",
    ]);
    expect(listDesktopSharesForSession("local-session-2", home).map((entry) => entry.shareId)).toEqual([
      "share-other-1",
    ]);
  });
});
