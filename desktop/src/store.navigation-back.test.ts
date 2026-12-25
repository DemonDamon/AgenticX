import { afterEach, describe, expect, it } from "vitest";
import { useAppStore } from "./store";

describe("mainView drill-down back navigation", () => {
  const initialActivePaneId = useAppStore.getState().activePaneId;

  afterEach(() => {
    useAppStore.setState({
      mainView: "chat",
      activeProjectId: null,
      chatReturnSnapshot: null,
      landingBackStack: [],
      activePaneId: initialActivePaneId,
    });
  });

  it("returns from project detail to project list first, then back to chat", () => {
    const store = useAppStore.getState();

    // Chat -> Collab home (project list)
    store.openProject(null);
    expect(useAppStore.getState().mainView).toBe("collab");
    expect(useAppStore.getState().activeProjectId).toBeNull();
    expect(useAppStore.getState().chatReturnSnapshot).not.toBeNull();

    // Collab home -> Project detail
    useAppStore.getState().openProject("proj-1");
    expect(useAppStore.getState().mainView).toBe("collab");
    expect(useAppStore.getState().activeProjectId).toBe("proj-1");
    expect(useAppStore.getState().landingBackStack).toEqual([
      { mainView: "collab", activeProjectId: null },
    ]);

    // First Back -> Collab home
    useAppStore.getState().navigateBack();
    expect(useAppStore.getState().mainView).toBe("collab");
    expect(useAppStore.getState().activeProjectId).toBeNull();
    expect(useAppStore.getState().landingBackStack).toEqual([]);
    expect(useAppStore.getState().chatReturnSnapshot).not.toBeNull();

    // Second Back -> Chat
    useAppStore.getState().navigateBack();
    expect(useAppStore.getState().mainView).toBe("chat");
    expect(useAppStore.getState().chatReturnSnapshot).toBeNull();
  });

  it("returns from local expert groups back to collab home when opened from collab home", () => {
    useAppStore.getState().openProject(null);
    useAppStore.getState().setMainView("groups");

    expect(useAppStore.getState().mainView).toBe("groups");
    expect(useAppStore.getState().landingBackStack).toEqual([
      { mainView: "collab", activeProjectId: null },
    ]);

    useAppStore.getState().navigateBack();
    expect(useAppStore.getState().mainView).toBe("collab");
    expect(useAppStore.getState().activeProjectId).toBeNull();

    useAppStore.getState().navigateBack();
    expect(useAppStore.getState().mainView).toBe("chat");
  });

  it("returns directly to chat when opening a project straight from chat sidebar", () => {
    useAppStore.getState().openProject("proj-direct");
    expect(useAppStore.getState().mainView).toBe("collab");
    expect(useAppStore.getState().activeProjectId).toBe("proj-direct");
    expect(useAppStore.getState().landingBackStack).toEqual([]);

    useAppStore.getState().navigateBack();
    expect(useAppStore.getState().mainView).toBe("chat");
    expect(useAppStore.getState().chatReturnSnapshot).toBeNull();
  });

  it("clears landingBackStack when breadcrumb returns to collab home", () => {
    useAppStore.getState().openProject(null);
    useAppStore.getState().openProject("proj-1");
    expect(useAppStore.getState().landingBackStack).toHaveLength(1);

    // Breadcrumb click calls openProject(null)
    useAppStore.getState().openProject(null);
    expect(useAppStore.getState().landingBackStack).toEqual([]);

    // Next Topbar Back goes straight to chat
    useAppStore.getState().navigateBack();
    expect(useAppStore.getState().mainView).toBe("chat");
  });

  it("never exposes a team-pm project assistant standalone when switching to mainView='chat'", () => {
    const basePanes = useAppStore.getState().panes;
    const pmPaneId = useAppStore.getState().addPane("team-pm:proj-1", "test · 团队助理", "sid-pm");
    useAppStore.setState({
      mainView: "teams",
      activeTeamSpaceId: "proj-1",
      projectShellChatActive: true,
      activePaneId: pmPaneId,
    });

    useAppStore.getState().setMainView("chat");
    expect(useAppStore.getState().mainView).toBe("chat");
    expect(useAppStore.getState().projectShellChatActive).toBe(false);
    expect(useAppStore.getState().activePaneId).toBe("pane-meta");

    // Clean up extra pane
    useAppStore.setState({ panes: basePanes });
  });

  it("falls back to pane-meta when returnToPreviousChat snapshot points to a team-pm pane", () => {
    const basePanes = useAppStore.getState().panes;
    const pmPaneId = useAppStore.getState().addPane("team-pm:proj-2", "test2 · 团队助理", "sid-pm-2");
    useAppStore.setState({
      mainView: "automation",
      activePaneId: pmPaneId,
      chatReturnSnapshot: { paneId: pmPaneId },
    });

    useAppStore.getState().returnToPreviousChat();
    expect(useAppStore.getState().mainView).toBe("chat");
    expect(useAppStore.getState().activePaneId).toBe("pane-meta");
    expect(useAppStore.getState().chatReturnSnapshot).toBeNull();

    useAppStore.setState({ panes: basePanes });
  });

  it("keeps ordinary chat non-empty and avoids focusing team-pm when closing the last ordinary pane", () => {
    const basePanes = useAppStore.getState().panes;
    const pmPaneId = useAppStore.getState().addPane("team-pm:proj-3", "test3 · 团队助理", "sid-pm-3");
    const ordinaryId = basePanes[0].id;
    useAppStore.setState({
      mainView: "chat",
      activePaneId: ordinaryId,
    });

    useAppStore.getState().removePane(ordinaryId);
    const next = useAppStore.getState();
    const active = next.panes.find((p) => p.id === next.activePaneId);
    expect(active).toBeDefined();
    expect(active?.avatarId?.startsWith("team-pm:")).toBeFalsy();
    expect(next.panes.some((p) => p.id === pmPaneId)).toBe(true);

    useAppStore.setState({ panes: basePanes, activePaneId: initialActivePaneId });
  });
});
