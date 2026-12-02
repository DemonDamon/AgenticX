import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUNDLED_META_AVATAR_IM_ZOOM_CLASS, DEFAULT_META_AVATAR_URL } from "../constants/meta-avatar";
import { i18n } from "../i18n/i18n";
import { SidebarAccountBar } from "./SidebarAccountBar";
import { Topbar } from "./Topbar";
import { TopbarLeftControls } from "./TopbarLeftControls";

const mocks = vi.hoisted(() => ({
  theme: "dark" as "dark" | "dim" | "light",
  setTheme: vi.fn(),
  openSettings: vi.fn(),
  openTokenDashboard: vi.fn(),
  userNickname: "Damon",
  userAvatarUrl: "",
  agxAccount: { loggedIn: true, email: "damon@example.com", displayName: "Damon" },
  mainView: "chat" as const,
  chatReturnSnapshot: null,
  landingBackStack: [] as Array<{ mainView: string; activeProjectId: string | null }>,
  returnToPreviousChat: vi.fn(),
  navigateBack: vi.fn(),
}));

vi.mock("../store", () => ({
  useAppStore: (selector: (s: typeof mocks) => unknown) => selector(mocks),
}));

describe("sidebar account chrome", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
  });

  it("switches account chrome to English", async () => {
    await i18n.changeLanguage("en");
    const html = renderToStaticMarkup(<SidebarAccountBar />);
    expect(html).toContain("Switch to light");
    expect(html).toContain("Token usage");
    expect(html).toContain('aria-label="Settings"');
    expect(html).not.toContain("切换到亮色");
    expect(html).not.toContain("Token 消耗看板");
    expect(html).not.toContain('aria-label="设置"');
  });

  it("docks theme, token, and settings next to the identity pill", () => {
    const html = renderToStaticMarkup(<SidebarAccountBar />);
    expect(html).toContain("Damon");
    expect(html).toContain("切换到亮色");
    expect(html).toContain("Token 消耗看板");
    expect(html).toContain("设置");
    expect(html.indexOf("Damon")).toBeLessThan(html.indexOf("切换到亮色"));
    expect(html.indexOf("切换到亮色")).toBeLessThan(html.indexOf("Token 消耗看板"));
    expect(html.indexOf("Token 消耗看板")).toBeLessThan(html.indexOf("aria-label=\"设置\""));
  });

  it("keeps only search and sidebar toggle in the nav header cluster", () => {
    const html = renderToStaticMarkup(
      <TopbarLeftControls onToggleSidebar={() => {}} toggleTitle="收起侧栏" />,
    );
    expect(html).toContain("搜索文件与历史对话");
    expect(html).toContain("收起侧栏");
    expect(html).not.toContain("切换到亮色");
    expect(html).not.toContain("切换到暗色");
    expect(html.indexOf("搜索文件与历史对话")).toBeLessThan(html.indexOf("收起侧栏"));
  });

  it("keeps token/settings/account on the topbar only while the sidebar is collapsed", () => {
    const collapsed = renderToStaticMarkup(
      <Topbar sidebarCollapsed onToggleSidebar={() => {}} />,
    );
    expect(collapsed).toContain("切换到亮色");
    expect(collapsed).toContain("Token 消耗看板");
    expect(collapsed).toContain("aria-label=\"设置\"");
    expect(collapsed).toContain("账号菜单");
    expect(collapsed.indexOf("切换到亮色")).toBeLessThan(collapsed.indexOf("Token 消耗看板"));

    expect(collapsed).not.toContain("本地");

    const expanded = renderToStaticMarkup(
      <Topbar sidebarCollapsed={false} onToggleSidebar={() => {}} />,
    );
    expect(expanded).toBe("");
  });

  it("keeps the identity pill as local profile when official account is signed out", () => {
    mocks.agxAccount = { loggedIn: false, email: "", displayName: "" };
    mocks.userNickname = "";
    try {
      const html = renderToStaticMarkup(<SidebarAccountBar />);
      expect(html).toContain("我");
      expect(html).toContain('data-avatar-fit="user"');
      expect(html).not.toContain(BUNDLED_META_AVATAR_IM_ZOOM_CLASS);
      expect(html).not.toContain(DEFAULT_META_AVATAR_URL);
      expect(html).not.toContain("agx-near-line-art");
      expect(html).toContain("账号菜单");
      expect(html).not.toContain("登录 Near 官网账号");
      expect(html).not.toContain("登录");

      const collapsed = renderToStaticMarkup(
        <Topbar sidebarCollapsed onToggleSidebar={() => {}} />,
      );
      expect(collapsed).toContain("我");
      expect(collapsed).toContain('data-avatar-fit="user"');
      expect(collapsed).not.toContain(BUNDLED_META_AVATAR_IM_ZOOM_CLASS);
      expect(collapsed).toContain("账号菜单");
      expect(collapsed).not.toContain("登录");
    } finally {
      mocks.agxAccount = { loggedIn: true, email: "damon@example.com", displayName: "Damon" };
      mocks.userNickname = "Damon";
    }
  });
});
