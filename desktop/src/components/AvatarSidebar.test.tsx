import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/i18n";
import { AvatarSidebar } from "./AvatarSidebar";

const state = vi.hoisted(() => ({
  mainView: "chat",
  panes: [{ id: "pane-meta", avatarId: null as string | null, sessionId: "s1" }],
  activePaneId: "pane-meta",
  setMainView: vi.fn(),
  setAvatars: vi.fn(),
  setGroups: vi.fn(),
  openProject: vi.fn(),
}));

vi.mock("../store", () => ({
  useAppStore: (selector: (s: typeof state) => unknown) => selector(state),
}));

vi.mock("../hooks/usePaneNavigation", () => ({
  usePaneNavigation: () => ({
    openMetaOrAvatarPane: () => undefined,
    newMetaTask: () => undefined,
  }),
}));

vi.mock("./sidebar/SidebarSessionHistory", () => ({
  SidebarSessionHistory: () => null,
}));

vi.mock("./SidebarAccountBar", () => ({
  SidebarAccountBar: () => null,
}));

vi.mock("./AvatarSettingsPanel", () => ({
  AvatarSettingsPanel: () => null,
}));

vi.mock("./TopbarLeftControls", () => ({
  TopbarLeftControls: () => null,
}));

vi.mock("./quick-compose/SidebarCreateButton", () => ({
  SidebarCreateButton: () => null,
}));

describe("AvatarSidebar navigation", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
  });

  it("shows one project space entry, keeps secondary nav tucked under More, and hides expert groups", () => {
    const html = renderToStaticMarkup(<AvatarSidebar onToggleSidebar={() => undefined} />);
    expect(html).toContain("项目空间");
    expect(html).not.toContain("项目协作");
    expect(html).toContain("数字专家");
    expect(html).toContain("定时任务");
    expect(html).toContain("插件市场");
    expect(html).toContain("更多");
    expect(html).not.toContain("专家群聊");
    expect(html).toContain("agx-brand-mark");
  });
});
