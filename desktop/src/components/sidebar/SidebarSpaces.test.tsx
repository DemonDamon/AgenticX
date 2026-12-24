/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { SidebarSpaces } from "./SidebarSpaces";

const storeState = vi.hoisted(() => ({
  openProject: vi.fn(),
  openTeamSpace: vi.fn(),
  setMainView: vi.fn(),
  groups: [] as Array<{
    id: string;
    name: string;
    avatarIds: string[];
    routing: string;
    teamId?: string;
    groupKind?: string;
  }>,
  apiToken: ["test", "tok"].join("-"),
}));

const paneNav = vi.hoisted(() => ({
  newMetaTask: vi.fn(),
  openGroupPane: vi.fn(),
  openTeamAssistantPane: vi.fn(),
}));

const listTeamsMock = vi.hoisted(() => vi.fn());

vi.mock("../../store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock("../../hooks/usePaneNavigation", () => ({
  usePaneNavigation: () => paneNav,
}));

vi.mock("../teams/api", () => ({
  listTeams: (...args: unknown[]) => listTeamsMock(...args),
}));

const spaces = [
  { id: "s1", name: "导出", path: "/tmp/export", created_at: 1 },
  { id: "s2", name: "Claw", path: "/tmp/claw", created_at: 2 },
];

const projects = [{ id: "p1", name: "评标系统" }];

const subGroup = {
  id: "g-sub",
  name: "方案讨论组",
  avatarIds: [],
  routing: "smart",
  teamId: "team1",
  groupKind: "sub",
};
const mainGroup = {
  id: "g-main",
  name: "项目主群",
  avatarIds: [],
  routing: "smart",
  teamId: "team1",
  groupKind: "main",
};

describe("SidebarSpaces", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    storeState.groups = [];
    storeState.openProject.mockClear();
    storeState.openTeamSpace.mockClear();
    storeState.setMainView.mockClear();
    paneNav.newMetaTask.mockClear();
    paneNav.openGroupPane.mockClear();
    paneNav.openTeamAssistantPane.mockClear();
    listTeamsMock.mockReset();
    listTeamsMock.mockResolvedValue([]);
    try {
      localStorage.clear();
    } catch {
      /* jsdom provides localStorage; ignore otherwise */
    }
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the space count, local spaces, and a project when signed in", () => {
    const html = renderToStaticMarkup(
      <SidebarSpaces
        rowsBySpace={{}}
        onOpenSession={() => undefined}
        spaces={spaces}
        projects={projects}
        enterpriseLoggedIn
      />,
    );
    expect(html).toContain("空间（3）");
    expect(html).toContain("导出");
    expect(html).toContain("Claw");
    expect(html).toContain("评标系统");
  });

  it("omits project rows when the enterprise account is signed out", () => {
    const html = renderToStaticMarkup(
      <SidebarSpaces
        rowsBySpace={{}}
        onOpenSession={() => undefined}
        spaces={spaces}
        projects={projects}
        enterpriseLoggedIn={false}
      />,
    );
    expect(html).toContain("空间（2）");
    expect(html).toContain("导出");
    expect(html).toContain("Claw");
    expect(html).not.toContain("评标系统");
  });

  it("shows a personal project in the count and expands to its groups, main group first", () => {
    storeState.groups = [
      subGroup,
      mainGroup,
      { id: "g-other", name: "他项目群聊", avatarIds: [], routing: "smart", teamId: "team2", groupKind: "main" },
      { id: "g-free", name: "未归属群聊", avatarIds: [], routing: "smart" },
    ];
    render(
      <SidebarSpaces
        rowsBySpace={{}}
        onOpenSession={() => undefined}
        spaces={spaces}
        projects={projects}
        enterpriseLoggedIn
        personalProjects={[{ id: "team1", name: "新产品项目", groupId: "g-main" }]}
      />,
    );

    // spaces (2) + personalProjects (1) + enterprise projects (1)
    expect(screen.getByRole("button", { name: "空间（4）" })).toBeTruthy();
    expect(screen.getByText("新产品项目")).toBeTruthy();
    expect(screen.queryByText("项目主群")).toBeNull();

    // Expand arrow only toggles the tree; it must not navigate.
    fireEvent.click(screen.getByRole("button", { name: "展开项目群聊" }));
    expect(storeState.openTeamSpace).not.toHaveBeenCalled();
    expect(screen.getByText("项目主群")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "收起项目群聊" }));
    expect(screen.queryByText("项目主群")).toBeNull();
    expect(storeState.openTeamSpace).not.toHaveBeenCalled();

    // Main button (icon + name) opens this project's overview and expands the tree.
    fireEvent.click(screen.getByRole("button", { name: /新产品项目/ }));
    expect(storeState.openTeamSpace).toHaveBeenCalledWith("team1", "overview");

    expect(screen.getByText("项目主群")).toBeTruthy();
    expect(screen.getByText("主群")).toBeTruthy();
    expect(screen.getByText("方案讨论组")).toBeTruthy();
    expect(screen.getByText("讨论组")).toBeTruthy();
    // only this project's groups, never other-project or unassigned groups
    expect(screen.queryByText("他项目群聊")).toBeNull();
    expect(screen.queryByText("未归属群聊")).toBeNull();
    const text = document.body.textContent ?? "";
    expect(text.indexOf("项目主群")).toBeLessThan(text.indexOf("方案讨论组"));

    fireEvent.click(screen.getByRole("button", { name: /方案讨论组/ }));
    expect(paneNav.openGroupPane).toHaveBeenCalledTimes(1);
    expect(paneNav.openGroupPane).toHaveBeenCalledWith(expect.objectContaining({ id: "g-sub" }));
  });

  it("opens this project's overview from the hover action and from the empty-groups row", () => {
    storeState.groups = [];
    render(
      <SidebarSpaces
        rowsBySpace={{}}
        onOpenSession={() => undefined}
        spaces={spaces}
        projects={[]}
        enterpriseLoggedIn={false}
        personalProjects={[{ id: "team-empty", name: "空项目" }]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开项目空间" }));
    expect(storeState.openTeamSpace).toHaveBeenCalledWith("team-empty", "overview");
    expect(storeState.setMainView).not.toHaveBeenCalled();
    // the hover action must not toggle the project row open
    expect(screen.queryByText("暂无项目群聊")).toBeNull();

    // Expand via the arrow only, then the empty-groups row opens the same overview.
    fireEvent.click(screen.getByRole("button", { name: "展开项目群聊" }));
    expect(storeState.openTeamSpace).toHaveBeenCalledTimes(1);
    expect(screen.getByText("暂无项目群聊")).toBeTruthy();
    fireEvent.click(screen.getByText("暂无项目群聊"));
    expect(storeState.openTeamSpace).toHaveBeenCalledTimes(2);
    expect(storeState.openTeamSpace).toHaveBeenLastCalledWith("team-empty", "overview");
    expect(storeState.setMainView).not.toHaveBeenCalled();
  });

  it("loads personal projects via listTeams when the prop is not injected", async () => {
    storeState.groups = [
      { id: "g9", name: "异步主群", avatarIds: [], routing: "smart", teamId: "team9", groupKind: "main" },
    ];
    listTeamsMock.mockResolvedValue([{ id: "team9", name: "异步项目", group_id: "g9" }]);
    render(
      <SidebarSpaces
        rowsBySpace={{}}
        onOpenSession={() => undefined}
        spaces={spaces}
        projects={projects}
        enterpriseLoggedIn
      />,
    );

    expect(await screen.findByText("异步项目")).toBeTruthy();
    expect(listTeamsMock).toHaveBeenCalledWith("test-tok");
    expect(screen.getByRole("button", { name: "空间（4）" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /异步项目/ }));
    expect(screen.getByText("异步主群")).toBeTruthy();
  });

  it("shows a retry row when listTeams fails and recovers on click retry", async () => {
    listTeamsMock
      .mockRejectedValueOnce(new Error("HTTP 404: Not Found"))
      .mockResolvedValue([{ id: "team9", name: "恢复项目", group_id: "g9" }]);
    render(
      <SidebarSpaces
        rowsBySpace={{}}
        onOpenSession={() => undefined}
        spaces={spaces}
        projects={projects}
        enterpriseLoggedIn
      />,
    );

    expect(await screen.findByText("导出")).toBeTruthy();
    expect(screen.getByText("Claw")).toBeTruthy();
    expect(screen.getByText("评标系统")).toBeTruthy();
    expect(screen.getByRole("button", { name: "空间（3）" })).toBeTruthy();
    expect(listTeamsMock).toHaveBeenCalledWith("test-tok");

    const retry = await screen.findByRole("button", { name: /个人项目加载失败/ });
    expect(retry).toBeTruthy();
    fireEvent.click(retry);
    expect(await screen.findByText("恢复项目")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /个人项目加载失败/ })).toBeNull();
  });

  it("renders only group rows for an expanded personal project, without a third-level session list", () => {
    storeState.groups = [mainGroup, subGroup];
    const onOpenSession = vi.fn();
    const now = Date.now() / 1000;
    const mainRowOld = {
      session_id: "gs-old",
      avatar_id: "group:g-main",
      session_name: "主群旧会话",
      updated_at: now - 3600,
    };
    const mainRowNew = {
      session_id: "gs-new",
      avatar_id: "group:g-main",
      session_name: "主群新会话",
      updated_at: now - 60,
    };
    render(
      <SidebarSpaces
        rowsBySpace={{}}
        onOpenSession={onOpenSession}
        spaces={[]}
        projects={[]}
        enterpriseLoggedIn={false}
        personalProjects={[{ id: "team1", name: "新产品项目", groupId: "g-main" }]}
        sessionsByGroup={{ "g-main": [mainRowNew, mainRowOld] }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "展开项目群聊" }));
    expect(screen.getByText("项目主群")).toBeTruthy();
    expect(screen.getByText("主群")).toBeTruthy();
    expect(screen.getByText("方案讨论组")).toBeTruthy();
    expect(screen.getByText("讨论组")).toBeTruthy();
    const text = document.body.textContent ?? "";
    expect(text.indexOf("项目主群")).toBeLessThan(text.indexOf("方案讨论组"));

    // Slim two-level tree: no third-level group-session arrow or session rows,
    // even when sessionsByGroup carries rows for the group.
    expect(screen.queryByRole("button", { name: "展开群聊会话" })).toBeNull();
    expect(screen.queryByRole("button", { name: "收起群聊会话" })).toBeNull();
    expect(screen.queryByText("主群新会话")).toBeNull();
    expect(screen.queryByText("主群旧会话")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /方案讨论组/ }));
    expect(paneNav.openGroupPane).toHaveBeenCalledTimes(1);
    expect(paneNav.openGroupPane).toHaveBeenCalledWith(expect.objectContaining({ id: "g-sub" }));
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it("does not render the team assistant row in the global sidebar project tree", () => {
    storeState.groups = [mainGroup];
    render(
      <SidebarSpaces
        rowsBySpace={{}}
        onOpenSession={() => undefined}
        spaces={[]}
        projects={[]}
        enterpriseLoggedIn={false}
        personalProjects={[
          { id: "team1", name: "新产品项目", groupId: "g-main", assistantName: "团长", assistantSessionId: "sess-1" },
        ]}
      />,
    );
    expect(screen.queryByText("Super Agent")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开项目群聊" }));
    // The assistant entry now lives in the project-specific left rail (W2),
    // never in the global sidebar personal-project tree.
    expect(screen.queryByText("Super Agent")).toBeNull();
    expect(screen.queryByText("团长")).toBeNull();
    expect(screen.queryByText("团队助理")).toBeNull();
    expect(paneNav.openTeamAssistantPane).not.toHaveBeenCalled();
    expect(screen.getByText("项目主群")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /项目主群/ }));
    expect(paneNav.openGroupPane).toHaveBeenCalledTimes(1);
    expect(paneNav.openGroupPane).toHaveBeenCalledWith(expect.objectContaining({ id: "g-main" }));
    expect(paneNav.openTeamAssistantPane).not.toHaveBeenCalled();
  });

  it("does not render a group-session arrow for groups without sessions", () => {
    storeState.groups = [subGroup];
    const now = Date.now() / 1000;
    render(
      <SidebarSpaces
        rowsBySpace={{}}
        onOpenSession={() => undefined}
        spaces={[]}
        projects={[]}
        enterpriseLoggedIn={false}
        personalProjects={[{ id: "team1", name: "新产品项目" }]}
        sessionsByGroup={{
          "g-sub": [
            {
              session_id: "gs-sub-1",
              avatar_id: "group:g-sub",
              session_name: "讨论组会话",
              updated_at: now - 60,
            },
          ],
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "展开项目群聊" }));
    expect(screen.getByText("方案讨论组")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "展开群聊会话" })).toBeNull();
    expect(screen.queryByRole("button", { name: "收起群聊会话" })).toBeNull();
    expect(screen.queryByText("讨论组会话")).toBeNull();
    expect(screen.queryByText("Super Agent")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /方案讨论组/ }));
    expect(paneNav.openGroupPane).toHaveBeenCalledTimes(1);
    expect(paneNav.openGroupPane).toHaveBeenCalledWith(expect.objectContaining({ id: "g-sub" }));
  });
});
