import * as React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, setSegments, setViewport } from "../../../../features/chat/src/__tests__/viewport-test-utils";

const mocks = vi.hoisted(() => {
  const state = {
    sessions: [], activeSessionId: "session", activeModel: "model", messages: [], historyLoading: false,
    createSession: vi.fn(), switchSession: vi.fn(), renameSession: vi.fn(), pinSession: vi.fn(),
    deleteSession: vi.fn(), deleteSessions: vi.fn(), streamStateBySessionId: {}, setHistoryPrincipal: vi.fn(),
  };
  return { state, push: vi.fn(), replace: vi.fn(), setTheme: vi.fn(), setLocale: vi.fn() };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, replace: mocks.replace }) }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@agenticx/sdk-ts", () => ({ HttpChatClient: class {}, MockChatClient: class {} }));
vi.mock("@agenticx/feature-chat", async () => {
  const viewport = await import("../../../../features/chat/src/hooks/useUsableViewport");
  const geometry = await import("../../../../features/chat/src/utils/usable-viewport");
  return {
    ...viewport, ...geometry,
    ChatLocaleProvider: ({ children }: { children: React.ReactNode }) => children,
    useChatStore: Object.assign((selector: (state: typeof mocks.state) => unknown) => selector(mocks.state), { getState: () => mocks.state }),
    createPortalChatHistoryClient: vi.fn(() => ({})), disposeHistoryOutbox: vi.fn(), startHistoryOutboxCoordinator: vi.fn(),
  };
});
vi.mock("@agenticx/ui", async () => {
  const React = await import("react");
  const Block = ({ children, className }: { children?: React.ReactNode; className?: string }) => <div className={className}>{children}</div>;
  const Button = ({ children, onClick, className, "aria-label": label }: { children?: React.ReactNode; onClick?: () => void; className?: string; "aria-label"?: string }) => <button onClick={onClick} className={className} aria-label={label}>{children}</button>;
  return {
    Badge: Block, Button, DropdownMenu: Block, DropdownMenuContent: Block, DropdownMenuItem: Button, DropdownMenuLabel: Block,
    DropdownMenuSeparator: Block, DropdownMenuTrigger: Block, MachiAvatar: Block, Separator: Block, Toaster: Block,
    Tooltip: Block, TooltipContent: Block, TooltipProvider: Block, TooltipTrigger: Block, toast: { error: vi.fn() },
    useLocale: () => ({ locale: "en", setLocale: mocks.setLocale }),
    useUiTheme: () => ({ theme: "light", resolved: "light", setTheme: mocks.setTheme, toggle: vi.fn() }),
  };
});
vi.mock("../lib/session-keepalive", () => ({ shouldRenewVisibleSession: () => false, refreshSessionKeepalive: vi.fn() }));
vi.mock("./MachiChatView", () => ({ MachiChatView: () => <div data-testid="chat-mode"><textarea /></div> }));
vi.mock("./QuotaCard", () => ({ QuotaCard: () => null }));
vi.mock("./settings/SettingsPanel", () => ({ SettingsPanel: () => <div data-testid="settings-mode">Settings</div> }));
vi.mock("./HistorySessionsPanel", () => ({ HistorySessionsPanel: () => null }));
import { WorkspaceShell } from "./WorkspaceShell";

describe("workspace modes within the usable viewport", () => {
  let view: Awaited<ReturnType<typeof mount>> | undefined;
  beforeEach(() => {
    setViewport(1200, 800);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: {} }) }));
    window.localStorage.clear();
    mocks.push.mockClear();
  });
  afterEach(async () => { await view?.unmount(); view = undefined; vi.unstubAllGlobals(); });

  it("keeps chat, settings, rooms and projects navigation", async () => {
    view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />);
    expect(view.container.querySelector("[data-testid=chat-mode]")).not.toBeNull();
    await click(view.container.querySelector("[aria-label=collabRoom]")); expect(mocks.push).toHaveBeenCalledWith("/rooms");
    await click(view.container.querySelector("[aria-label=myProjects]")); expect(mocks.push).toHaveBeenCalledWith("/projects");
    const settings = Array.from(view.container.querySelectorAll("button")).find((node) => node.textContent === "settings")!;
    await click(settings); expect(view.container.querySelector("[data-testid=settings-mode]")).not.toBeNull();
    const back = Array.from(view.container.querySelectorAll("button")).find((node) => node.textContent === "backToChat")!;
    await click(back); expect(view.container.querySelector("[data-testid=chat-mode]")).not.toBeNull();
  });

  it("uses a narrow fold segment for compact mode even on a wide display", async () => {
    setSegments([{ left: 0, top: 0, width: 580, height: 800 }, { left: 620, top: 0, width: 580, height: 800 }]);
    view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />);
    const main = view.container.querySelector<HTMLElement>("main")!;
    expect(main.dataset.compact).toBe("true");
    expect(main.style.getPropertyValue("--chat-viewport-width")).toBe("580px");
    const sidebar = view.container.querySelector("aside")!;
    expect(sidebar.className).toContain("absolute");
    await click(view.container.querySelector("[aria-label=openMenu]"));
    expect(sidebar.getAttribute("data-mobile-open")).toBe("1");
    setSegments(null);
    await act(async () => { window.dispatchEvent(new Event("resize")); await new Promise((resolve) => requestAnimationFrame(resolve)); });
    expect(main.dataset.compact).toBe("false");
    expect(sidebar.className).toContain("relative");
  });

  it("opens an own MA session read-only and keeps following the cursor over an empty public page", async () => {
    const MA_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        calls.push(url);
        if (url.startsWith("/api/ma-sessions?")) {
          return {
            ok: true,
            json: async () => ({
              code: "00000",
              data: {
                items: [
                  {
                    id: MA_ID,
                    title: "桌面托管任务",
                    status: "idle",
                    source: "desktop",
                    createdAt: "2026-12-15T00:00:00.000Z",
                    updatedAt: "2026-12-15T00:01:00.000Z",
                    lastSeq: 9,
                  },
                ],
                nextBeforeId: null,
              },
            }),
          };
        }
        if (url === `/api/ma-sessions/${MA_ID}`) {
          return { ok: true, json: async () => ({ code: "00000", data: { session: { id: MA_ID } } }) };
        }
        if (url.includes(`/api/ma-sessions/${MA_ID}/events?after_seq=0`)) {
          return { ok: true, json: async () => ({ code: "00000", data: { items: [], nextAfterSeq: 7 } }) };
        }
        if (url.includes(`/api/ma-sessions/${MA_ID}/events?after_seq=7`)) {
          return {
            ok: true,
            json: async () => ({
              code: "00000",
              data: {
                items: [
                  { seq: 8, kind: "user", createdAt: "2026-12-15T00:00:08.000Z", text: "托管第一问" },
                  {
                    seq: 9,
                    kind: "tool",
                    createdAt: "2026-12-15T00:00:09.000Z",
                    toolUseId: "01TOOL000000000000000001",
                    toolStatus: "done",
                    resultSummary: "状态：完成",
                  },
                ],
                nextAfterSeq: null,
              },
            }),
          };
        }
        return { ok: true, json: async () => ({ data: {} }) };
      }),
    );
    view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />);
    const entry = Array.from(view.container.querySelectorAll("button")).find((node) =>
      node.textContent?.includes("桌面托管任务"),
    );
    expect(entry).toBeDefined();
    await click(entry!);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const peek = view.container.querySelector("[data-testid=ma-peek]");
    expect(peek?.textContent).toContain("托管第一问");
    expect(peek?.querySelector("input,textarea")).toBeNull();
    expect(calls.some((url) => url.includes("after_seq=7"))).toBe(true);
  });

  it("ignores a superseded peek load when the MA selection switches quickly", async () => {
    const A = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const B = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    let resolveA: ((value: unknown) => void) | undefined;
    const pendingA = new Promise<unknown>((resolve) => {
      resolveA = resolve;
    });
    const sessionDto = (id: string, title: string) => ({
      id,
      title,
      status: "idle",
      source: "desktop",
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:01:00.000Z",
      lastSeq: 1,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith("/api/ma-sessions?")) {
          return {
            ok: true,
            json: async () => ({
              data: { items: [sessionDto(A, "任务甲"), sessionDto(B, "任务乙")], nextBeforeId: null },
            }),
          };
        }
        if (url === `/api/ma-sessions/${A}`) return pendingA;
        if (url === `/api/ma-sessions/${B}`) {
          return { ok: true, json: async () => ({ data: { session: sessionDto(B, "任务乙") } }) };
        }
        if (url.includes(`/api/ma-sessions/${B}/events`)) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [{ seq: 1, kind: "user", createdAt: "2026-12-15T00:00:01.000Z", text: "乙的问题" }],
                nextAfterSeq: null,
              },
            }),
          };
        }
        if (url.includes(`/api/ma-sessions/${A}/events`)) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [{ seq: 1, kind: "user", createdAt: "2026-12-15T00:00:01.000Z", text: "甲的问题" }],
                nextAfterSeq: null,
              },
            }),
          };
        }
        return { ok: true, json: async () => ({ data: {} }) };
      }),
    );
    view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />);
    const buttons = () => Array.from(view!.container.querySelectorAll("button"));
    await click(buttons().find((node) => node.textContent?.includes("任务甲"))!);
    await click(buttons().find((node) => node.textContent?.includes("任务乙"))!);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.container.querySelector("[data-testid=ma-peek]")?.textContent).toContain("乙的问题");
    resolveA!({ ok: true, json: async () => ({ data: { session: sessionDto(A, "任务甲") } }) });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const peekText = view.container.querySelector("[data-testid=ma-peek]")?.textContent ?? "";
    expect(peekText).toContain("乙的问题");
    expect(peekText).not.toContain("甲的问题");
  });

  it("clears the MA peek on new chat, ordinary history select, and research nav; opens it from settings", async () => {
    const MA_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    (mocks.state.sessions as unknown[]).push({
      id: "ord-1",
      title: "普通历史会话",
      created_at: "2026-12-15T00:00:00.000Z",
      updated_at: "2026-12-15T00:00:00.000Z",
      tenant_id: "tenant-1",
      user_id: "user-1",
      message_count: 2,
      pinned_at: null,
      preview: "",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith("/api/ma-sessions?")) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  {
                    id: MA_ID,
                    title: "桌面托管任务",
                    status: "running",
                    source: "desktop",
                    createdAt: "2026-12-15T00:00:00.000Z",
                    updatedAt: "2026-12-15T00:01:00.000Z",
                    lastSeq: 3,
                  },
                ],
                nextBeforeId: null,
              },
            }),
          };
        }
        if (url === `/api/ma-sessions/${MA_ID}`) {
          return { ok: true, json: async () => ({ data: { session: { id: MA_ID } } }) };
        }
        if (url.includes(`/api/ma-sessions/${MA_ID}/events`)) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  { seq: 1, kind: "user", createdAt: "2026-12-15T00:00:01.000Z", text: "托管问题" },
                  { seq: 2, kind: "status", createdAt: "2026-12-15T00:00:02.000Z", text: "session.status_running" },
                  {
                    seq: 3,
                    kind: "tool",
                    createdAt: "2026-12-15T00:00:03.000Z",
                    toolUseId: "01TOOL000000000000000001",
                    toolName: "bash_exec",
                    toolStatus: "done",
                    resultSummary: "状态：完成",
                  },
                ],
                nextAfterSeq: null,
              },
            }),
          };
        }
        return { ok: true, json: async () => ({ data: {} }) };
      }),
    );
    try {
      view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />);
      const buttons = () => Array.from(view!.container.querySelectorAll("button"));
      const openPeek = async () => {
        await click(buttons().find((node) => node.textContent?.includes("桌面托管任务"))!);
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        const peek = view!.container.querySelector("[data-testid=ma-peek]");
        expect(peek).not.toBeNull();
        expect(view!.container.querySelector("[data-testid=chat-mode]")).toBeNull();
        return peek!;
      };

      // Status labels are mapped, never raw internal identifiers.
      const maEntry = buttons().find((node) => node.textContent?.includes("桌面托管任务"))!;
      expect(maEntry.textContent).toContain("运行中");
      expect(maEntry.textContent).not.toContain("running");

      await openPeek();
      expect(view.container.querySelector("[data-testid=ma-peek]")?.textContent).toContain("托管问题");
      expect(view.container.querySelector("[data-testid=ma-peek]")?.textContent).toContain("运行中");
      expect(view.container.querySelector("[data-testid=ma-peek]")?.textContent).not.toContain("session.status_");
      expect(view.container.querySelector("[data-testid=ma-peek]")?.textContent).not.toContain("状态：完成");

      await click(buttons().find((node) => node.textContent === "newChat")!);
      expect(view.container.querySelector("[data-testid=ma-peek]")).toBeNull();
      expect(view.container.querySelector("[data-testid=chat-mode]")).not.toBeNull();

      await openPeek();
      await click(view.container.querySelector("[aria-label='普通历史会话']")!);
      expect(mocks.state.switchSession).toHaveBeenCalledWith("ord-1");
      expect(view.container.querySelector("[data-testid=ma-peek]")).toBeNull();
      expect(view.container.querySelector("[data-testid=chat-mode]")).not.toBeNull();

      await openPeek();
      await click(view.container.querySelector("[aria-label='deepResearch']")!);
      expect(view.container.querySelector("[data-testid=ma-peek]")).toBeNull();
      expect(view.container.querySelector("[data-testid=chat-mode]")).not.toBeNull();

      const settings = buttons().find((node) => node.textContent === "settings")!;
      await click(settings);
      expect(view.container.querySelector("[data-testid=settings-mode]")).not.toBeNull();
      await openPeek();
      expect(view.container.querySelector("[data-testid=settings-mode]")).toBeNull();
    } finally {
      mocks.state.sessions.length = 0;
      vi.mocked(mocks.state.switchSession).mockClear();
    }
  });

  it("loads more MA sessions by cursor and refreshes the first page on demand", async () => {
    const mk = (id: string, title: string) => ({
      id,
      title,
      status: "idle",
      source: "desktop",
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:01:00.000Z",
      lastSeq: 1,
    });
    const A = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const B = "01ARZ3NDEKTSV4RRFFQ69G5FAW";
    const C = "01ARZ3NDEKTSV4RRFFQ69G5FAX";
    const pages: Array<{ items: unknown[]; nextBeforeId: string | null }> = [
      { items: [mk(A, "第一页任务")], nextBeforeId: "cursor-1" },
      { items: [mk(B, "第二页任务")], nextBeforeId: null },
      { items: [mk(C, "刷新后新任务"), mk(A, "第一页任务")], nextBeforeId: null },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith("/api/ma-sessions?")) {
          const page = pages.shift() ?? { items: [], nextBeforeId: null };
          return { ok: true, json: async () => ({ data: page }) };
        }
        return { ok: true, json: async () => ({ data: {} }) };
      }),
    );
    view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />);
    const buttons = () => Array.from(view!.container.querySelectorAll("button"));
    expect(buttons().some((node) => node.textContent?.includes("第一页任务"))).toBe(true);
    expect(buttons().some((node) => node.textContent?.includes("第二页任务"))).toBe(false);

    await click(buttons().find((node) => node.textContent === "加载更多")!);
    expect(buttons().some((node) => node.textContent?.includes("第二页任务"))).toBe(true);
    expect(buttons().some((node) => node.textContent === "加载更多")).toBe(false);

    await click(view.container.querySelector("[aria-label='refreshMaSessions']")!);
    expect(buttons().some((node) => node.textContent?.includes("刷新后新任务"))).toBe(true);
  });

  it("keeps the MA section reachable when empty and finds the first task on refresh", async () => {
    const NEW_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAX";
    let listCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith("/api/ma-sessions?")) {
          listCalls++;
          if (listCalls === 1) {
            return { ok: true, json: async () => ({ data: { items: [], nextBeforeId: null } }) };
          }
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  {
                    id: NEW_ID,
                    title: "首条跨端任务",
                    status: "idle",
                    source: "desktop",
                    createdAt: "2026-12-15T00:00:00.000Z",
                    updatedAt: "2026-12-15T00:01:00.000Z",
                    lastSeq: 1,
                  },
                ],
                nextBeforeId: null,
              },
            }),
          };
        }
        return { ok: true, json: async () => ({ data: {} }) };
      }),
    );
    view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.container.textContent).toContain("托管任务");
    expect(view.container.textContent).toContain("暂无托管任务");
    await click(view.container.querySelector("[aria-label='refreshMaSessions']")!);
    expect(view.container.textContent).toContain("首条跨端任务");
    expect(view.container.textContent).not.toContain("暂无托管任务");
  });

  it("shows a retryable failure without leaking raw errors and keeps the existing list on refresh failure", async () => {
    const OK_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    let failing = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith("/api/ma-sessions?")) {
          if (failing) {
            return {
              ok: false,
              status: 500,
              json: async () => ({ error: { code: "50001", message: "SECRET_BOOT_ERROR" } }),
            };
          }
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  {
                    id: OK_ID,
                    title: "重试后任务",
                    status: "idle",
                    source: "desktop",
                    createdAt: "2026-12-15T00:00:00.000Z",
                    updatedAt: "2026-12-15T00:01:00.000Z",
                    lastSeq: 1,
                  },
                ],
                nextBeforeId: null,
              },
            }),
          };
        }
        return { ok: true, json: async () => ({ data: {} }) };
      }),
    );
    view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.container.textContent).toContain("加载失败");
    expect(view.container.textContent).not.toContain("SECRET_BOOT_ERROR");
    failing = false;
    await click(view.container.querySelector("[aria-label='retryMaSessions']")!);
    expect(view.container.textContent).toContain("重试后任务");
    expect(view.container.textContent).not.toContain("加载失败");

    failing = true;
    await click(view.container.querySelector("[aria-label='refreshMaSessions']")!);
    expect(view.container.textContent).toContain("重试后任务");
  });

  it("opens the drawer at 390px, switches ordinary session from history, and closes the drawer", async () => {
    (mocks.state.sessions as unknown[]).push({
      id: "ord-1",
      title: "普通历史会话",
      created_at: "2026-12-15T00:00:00.000Z",
      updated_at: "2026-12-15T00:00:00.000Z",
      tenant_id: "tenant-1",
      user_id: "user-1",
      message_count: 2,
      pinned_at: null,
      preview: "",
    });
    try {
      setViewport(390, 800);
      view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />, 390);
      const sidebar = view.container.querySelector("aside")!;
      expect(sidebar.getAttribute("data-mobile-open")).toBeNull();
      await click(view.container.querySelector("[aria-label='openMenu']")!);
      expect(sidebar.getAttribute("data-mobile-open")).toBe("1");
      await click(sidebar.querySelector("[aria-label='普通历史会话']")!);
      expect(mocks.state.switchSession).toHaveBeenCalledWith("ord-1");
      expect(sidebar.getAttribute("data-mobile-open")).toBeNull();
      expect(view.container.querySelector("[data-testid=chat-mode]")).not.toBeNull();
    } finally {
      mocks.state.sessions.length = 0;
      vi.mocked(mocks.state.switchSession).mockClear();
    }
  });

  it("opens the MA peek from the 390px drawer and from settings, returning to chat panel", async () => {
    const MA_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith("/api/ma-sessions?")) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  {
                    id: MA_ID,
                    title: "窄屏托管任务",
                    status: "running",
                    source: "desktop",
                    createdAt: "2026-12-15T00:00:00.000Z",
                    updatedAt: "2026-12-15T00:01:00.000Z",
                    lastSeq: 2,
                  },
                ],
                nextBeforeId: null,
              },
            }),
          };
        }
        if (url === `/api/ma-sessions/${MA_ID}`) {
          return { ok: true, json: async () => ({ data: { session: { id: MA_ID } } }) };
        }
        if (url.includes(`/api/ma-sessions/${MA_ID}/events`)) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  { seq: 1, kind: "user", createdAt: "2026-12-15T00:00:01.000Z", text: "窄屏托管问题" },
                  { seq: 2, kind: "status", createdAt: "2026-12-15T00:00:02.000Z", text: "session.status_running" },
                ],
                nextAfterSeq: null,
              },
            }),
          };
        }
        return { ok: true, json: async () => ({ data: {} }) };
      }),
    );
    setViewport(390, 800);
    view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />, 390);
    const buttons = () => Array.from(view!.container.querySelector("aside")!.querySelectorAll("button"));
    const openDrawer = async () => {
      await click(view!.container.querySelector("[aria-label='openMenu']")!);
      expect(view!.container.querySelector("aside")!.getAttribute("data-mobile-open")).toBe("1");
    };
    const clickMaEntry = async () => {
      await click(buttons().find((node) => node.textContent?.includes("窄屏托管任务"))!);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };

    await openDrawer();
    const entry = buttons().find((node) => node.textContent?.includes("窄屏托管任务"))!;
    expect(entry.textContent).toContain("运行中");
    expect(entry.textContent).not.toContain("running");
    await clickMaEntry();
    expect(view.container.querySelector("[data-testid=ma-peek]")?.textContent).toContain("窄屏托管问题");
    expect(view.container.querySelector("[data-testid=ma-peek]")?.textContent).not.toContain("session.status_");
    expect(view.container.querySelector("aside")!.getAttribute("data-mobile-open")).toBeNull();
    expect(view.container.querySelector("[data-testid=chat-mode]")).toBeNull();

    await click(buttons().find((node) => node.textContent === "settings")!);
    expect(view.container.querySelector("[data-testid=settings-mode]")).not.toBeNull();
    await openDrawer();
    await clickMaEntry();
    expect(view.container.querySelector("[data-testid=ma-peek]")?.textContent).toContain("窄屏托管问题");
    expect(view.container.querySelector("[data-testid=settings-mode]")).toBeNull();
  });

  it("shows staged tool progress from a controlled stream at 390px without claiming completion", async () => {
    const MA_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const encoder = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const frameOf = (row: Record<string, unknown>) => encoder.encode(`data: ${JSON.stringify(row)}\n\n`);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith("/api/ma-sessions?")) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  {
                    id: MA_ID,
                    title: "实时任务",
                    status: "running",
                    source: "desktop",
                    createdAt: "2026-12-15T00:00:00.000Z",
                    updatedAt: "2026-12-15T00:01:00.000Z",
                    lastSeq: 1,
                  },
                ],
                nextBeforeId: null,
              },
            }),
          };
        }
        if (url === `/api/ma-sessions/${MA_ID}`) {
          return { ok: true, json: async () => ({ data: { session: { id: MA_ID } } }) };
        }
        if (url.includes(`/api/ma-sessions/${MA_ID}/events/stream`)) {
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
            },
          });
          return { ok: true, body };
        }
        if (url.includes(`/api/ma-sessions/${MA_ID}/events?after_seq=0`)) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  { seq: 1, kind: "user", createdAt: "2026-12-15T00:00:01.000Z", text: "实时问题" },
                ],
                nextAfterSeq: null,
              },
            }),
          };
        }
        return { ok: true, json: async () => ({ data: {} }) };
      }),
    );
    const flush = async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    setViewport(390, 800);
    view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />, 390);
    await click(view.container.querySelector("[aria-label='openMenu']")!);
    const asideButtons = () => Array.from(view!.container.querySelector("aside")!.querySelectorAll("button"));
    await click(asideButtons().find((n) => n.textContent?.includes("实时任务"))!);
    await flush();
    await flush();
    const peekText = () => view!.container.querySelector("[data-testid=ma-peek]")?.textContent ?? "";
    const toolRowText = () => {
      const peekEl = view!.container.querySelector("[data-testid=ma-peek]");
      const span = Array.from(peekEl?.querySelectorAll("span") ?? []).find((s) => s.textContent?.includes("bash_exec"));
      return span?.closest("div")?.textContent ?? "";
    };
    expect(peekText()).toContain("实时问题");
    expect(streamController).toBeDefined();

    streamController!.enqueue(
      frameOf({
        seq: 2,
        kind: "tool",
        createdAt: "2026-12-15T00:00:02.000Z",
        toolUseId: "01TOOL000000000000000001",
        toolName: "bash_exec",
        toolStatus: "running",
      }),
    );
    await flush();
    await flush();
    let text = peekText();
    expect(toolRowText()).toContain("bash_exec");
    expect(toolRowText()).toContain("运行中");
    expect(text).toContain("运行中");

    streamController!.enqueue(
      frameOf({
        seq: 3,
        kind: "tool",
        createdAt: "2026-12-15T00:00:03.000Z",
        toolUseId: "01TOOL000000000000000001",
        toolStatus: "done",
        resultSummary: "状态：完成",
      }),
    );
    await flush();
    await flush();
    text = peekText();
    expect(toolRowText()).toContain("bash_exec");
    expect(toolRowText()).toContain("已完成");
    expect(toolRowText()).not.toContain("运行中");
    expect(peekText().split("bash_exec")).toHaveLength(2);
    expect(text).not.toContain("任务已完成");
    streamController!.close();
  });

  it("catches up by polling after the stream closes, deduping overlap and appending new text", async () => {
    const MA_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const TOOL_ID = "01TOOL000000000000000001";
    const STREAM_TEXT = "流中新增文本";
    const POLL_TEXT = "轮询补齐的新文本";
    const calls: string[] = [];
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    let afterSeq2Calls = 0;
    const encoder = new TextEncoder();
    const frameOf = (row: Record<string, unknown>) => encoder.encode(`data: ${JSON.stringify(row)}\n\n`);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        calls.push(url);
        if (url.startsWith("/api/ma-sessions?")) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  {
                    id: MA_ID,
                    title: "断流任务",
                    status: "running",
                    source: "desktop",
                    createdAt: "2026-12-15T00:00:00.000Z",
                    updatedAt: "2026-12-15T00:01:00.000Z",
                    lastSeq: 5,
                  },
                ],
                nextBeforeId: null,
              },
            }),
          };
        }
        if (url === `/api/ma-sessions/${MA_ID}`) {
          return { ok: true, json: async () => ({ data: { session: { id: MA_ID } } }) };
        }
        if (url.includes(`/api/ma-sessions/${MA_ID}/events/stream`)) {
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
            },
          });
          return { ok: true, body };
        }
        if (url.includes(`/api/ma-sessions/${MA_ID}/events?after_seq=3`)) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  { seq: 3, kind: "assistant", createdAt: "2026-12-15T00:00:03.000Z", text: STREAM_TEXT },
                  {
                    seq: 4,
                    kind: "tool",
                    createdAt: "2026-12-15T00:00:04.000Z",
                    toolUseId: TOOL_ID,
                    toolStatus: "done",
                    resultSummary: "状态：完成",
                  },
                  { seq: 5, kind: "assistant", createdAt: "2026-12-15T00:00:05.000Z", text: POLL_TEXT },
                ],
                nextAfterSeq: null,
              },
            }),
          };
        }
        if (url.includes(`/api/ma-sessions/${MA_ID}/events?after_seq=0`)) {
          return {
            ok: true,
            json: async () => ({
              data: {
                items: [
                  { seq: 1, kind: "user", createdAt: "2026-12-15T00:00:01.000Z", text: "断流前问题" },
                  {
                    seq: 2,
                    kind: "tool",
                    createdAt: "2026-12-15T00:00:02.000Z",
                    toolUseId: TOOL_ID,
                    toolName: "bash_exec",
                    toolStatus: "running",
                  },
                ],
                nextAfterSeq: 2,
              },
            }),
          };
        }
        if (url.includes(`/api/ma-sessions/${MA_ID}/events?after_seq=2`)) {
          afterSeq2Calls++;
          if (afterSeq2Calls === 1) {
            return { ok: true, json: async () => ({ data: { items: [], nextAfterSeq: null } }) };
          }
          return { ok: true, json: async () => ({ data: {} }) };
        }
        return { ok: true, json: async () => ({ data: {} }) };
      }),
    );
    const flush = async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    const countPollCalls = () =>
      calls.filter((u) => {
        try {
          const parsed = new URL(u, "http://localhost");
          return parsed.pathname === `/api/ma-sessions/${MA_ID}/events` && parsed.searchParams.get("after_seq") === "3";
        } catch {
          return false;
        }
      }).length;
    setViewport(390, 800);
    view = await mount(<WorkspaceShell userEmail="person@example.invalid" userScopes={[]} />, 390);
    await click(view.container.querySelector("[aria-label='openMenu']")!);
    const asideButtons = () => Array.from(view!.container.querySelector("aside")!.querySelectorAll("button"));
    await click(asideButtons().find((n) => n.textContent?.includes("断流任务"))!);
    await flush();
    await flush();
    const peekText = () => view!.container.querySelector("[data-testid=ma-peek]")?.textContent ?? "";
    const toolRowText = () => {
      const peekEl = view!.container.querySelector("[data-testid=ma-peek]");
      const span = Array.from(peekEl?.querySelectorAll("span") ?? []).find((s) => s.textContent?.includes("bash_exec"));
      return span?.closest("div")?.textContent ?? "";
    };
    expect(peekText()).toContain("断流前问题");
    expect(toolRowText()).toContain("运行中");
    expect(streamController).toBeDefined();

    streamController!.enqueue(
      frameOf({
        seq: 3,
        kind: "assistant",
        createdAt: "2026-12-15T00:00:03.000Z",
        text: STREAM_TEXT,
      }),
    );
    await flush();
    await flush();
    expect(peekText().split(STREAM_TEXT)).toHaveLength(2);
    expect(countPollCalls()).toBe(0);

    streamController!.close();
    for (let i = 0; i < 40 && !peekText().includes(POLL_TEXT); i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
    }
    const text = peekText();
    expect(countPollCalls()).toBeGreaterThanOrEqual(1);
    expect(text.split(STREAM_TEXT)).toHaveLength(2);
    expect(text.split(POLL_TEXT)).toHaveLength(2);
    expect(text.split("断流前问题")).toHaveLength(2);
    expect(toolRowText()).toContain("已完成");
    expect(toolRowText()).not.toContain("运行中");
    expect(text.split("bash_exec")).toHaveLength(2);
    expect(text).not.toContain("任务已完成");
  }, 15000);
});
