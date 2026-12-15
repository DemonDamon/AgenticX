import { afterEach, describe, expect, it } from "vitest";
import { useAppStore } from "./store";

const initialPanes = useAppStore.getState().panes;
const initialActivePaneId = useAppStore.getState().activePaneId;

afterEach(() => {
  useAppStore.setState({ panes: initialPanes, activePaneId: initialActivePaneId });
});

function tabsOf(paneId: string) {
  return useAppStore.getState().panes.find((pane) => pane.id === paneId)?.terminalTabs ?? [];
}

function activeTabIdOf(paneId: string) {
  return useAppStore.getState().panes.find((pane) => pane.id === paneId)?.activeTerminalTabId;
}

function mustTabId(value: string | null): string {
  if (!value) {
    throw new Error("expected addPaneTerminalTab to return a tab id");
  }
  return value;
}

describe("pane terminal tabs in store", () => {
  it("auto-numbers same-cwd tabs and activates the newest", () => {
    const paneId = useAppStore.getState().addPane(null, "主助手", "session-alpha");
    const store = useAppStore.getState();

    const first = store.addPaneTerminalTab(paneId, "/tmp/ws-alpha", "alpha");
    const second = store.addPaneTerminalTab(paneId, "  /tmp/ws-alpha  ", "alpha");
    const third = store.addPaneTerminalTab(paneId, "/tmp/ws-alpha", "alpha");

    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(third).toBeTruthy();
    expect(new Set([first, second, third]).size).toBe(3);
    expect(tabsOf(paneId).map((tab) => tab.label)).toEqual(["alpha", "alpha (#2)", "alpha (#3)"]);
    expect(tabsOf(paneId).every((tab) => tab.cwd === "/tmp/ws-alpha")).toBe(true);
    expect(activeTabIdOf(paneId)).toBe(third);
  });

  it("keeps different-cwd tabs side by side with segment-derived labels", () => {
    const paneId = useAppStore.getState().addPane(null, "主助手", "session-beta");
    const store = useAppStore.getState();

    const alpha = store.addPaneTerminalTab(paneId, "/tmp/ws-alpha");
    const beta = store.addPaneTerminalTab(paneId, "/tmp/ws-beta");

    expect(alpha).toBeTruthy();
    expect(beta).toBeTruthy();
    expect(tabsOf(paneId)).toHaveLength(2);
    expect(tabsOf(paneId).map((tab) => tab.label)).toEqual(["ws-alpha", "ws-beta"]);
    expect(tabsOf(paneId).map((tab) => tab.cwd)).toEqual(["/tmp/ws-alpha", "/tmp/ws-beta"]);
    expect(activeTabIdOf(paneId)).toBe(beta);
  });

  it("switches active tab and falls back to the last remaining tab on close", () => {
    const paneId = useAppStore.getState().addPane(null, "主助手", "session-gamma");
    const store = useAppStore.getState();
    const first = mustTabId(store.addPaneTerminalTab(paneId, "/tmp/ws-one", "one"));
    const second = mustTabId(store.addPaneTerminalTab(paneId, "/tmp/ws-two", "two"));

    store.setActivePaneTerminalTab(paneId, first);
    expect(activeTabIdOf(paneId)).toBe(first);

    // Closing a non-active tab keeps the active selection.
    store.removePaneTerminalTab(paneId, second);
    expect(tabsOf(paneId).map((tab) => tab.id)).toEqual([first]);
    expect(activeTabIdOf(paneId)).toBe(first);

    // Closing the active (and last) tab clears activation.
    store.removePaneTerminalTab(paneId, first);
    expect(tabsOf(paneId)).toEqual([]);
    expect(activeTabIdOf(paneId)).toBeNull();
  });

  it("falls back to the newest remaining tab when the active tab closes", () => {
    const paneId = useAppStore.getState().addPane(null, "主助手", "session-delta");
    const store = useAppStore.getState();
    const first = mustTabId(store.addPaneTerminalTab(paneId, "/tmp/ws-one", "one"));
    const second = mustTabId(store.addPaneTerminalTab(paneId, "/tmp/ws-two", "two"));
    const third = mustTabId(store.addPaneTerminalTab(paneId, "/tmp/ws-three", "three"));
    expect(activeTabIdOf(paneId)).toBe(third);

    store.removePaneTerminalTab(paneId, third);
    expect(tabsOf(paneId).map((tab) => tab.id)).toEqual([first, second]);
    expect(activeTabIdOf(paneId)).toBe(second);
  });

  it("isolates terminal tabs per pane", () => {
    const store = useAppStore.getState();
    const paneA = store.addPane("avatar-a", "分身甲", "session-pa");
    const paneB = store.addPane("avatar-b", "分身乙", "session-pb");

    const tabA = mustTabId(store.addPaneTerminalTab(paneA, "/tmp/ws-shared-name", "甲"));
    const tabB = mustTabId(store.addPaneTerminalTab(paneB, "/tmp/ws-shared-name", "乙"));

    expect(tabA).not.toBe(tabB);
    expect(tabsOf(paneA).map((tab) => tab.id)).toEqual([tabA]);
    expect(tabsOf(paneB).map((tab) => tab.id)).toEqual([tabB]);

    store.removePaneTerminalTab(paneA, tabA);
    expect(tabsOf(paneA)).toEqual([]);
    expect(tabsOf(paneB).map((tab) => tab.id)).toEqual([tabB]);
    expect(activeTabIdOf(paneB)).toBe(tabB);
  });

  it("rejects empty cwd and unknown panes without mutating tabs", () => {
    const paneId = useAppStore.getState().addPane(null, "主助手", "session-epsilon");
    const store = useAppStore.getState();

    expect(store.addPaneTerminalTab(paneId, "   ", "blank")).toBeNull();
    expect(store.addPaneTerminalTab("no-such-pane", "/tmp/ws-alpha", "alpha")).toBeNull();
    expect(tabsOf(paneId)).toEqual([]);
    expect(activeTabIdOf(paneId)).toBeNull();
  });
});
