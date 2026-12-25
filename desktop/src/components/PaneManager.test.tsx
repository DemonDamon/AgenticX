// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

vi.mock("./ChatPane", () => ({
  ChatPane: ({ paneId, focused }: { paneId: string; focused: boolean }) => (
    <div data-testid={`chat-pane-${paneId}`} data-focused={String(focused)}>
      {paneId}
    </div>
  ),
}));

vi.mock("./managed/ManagedChatPane", () => ({
  ManagedChatPane: ({ paneId }: { paneId: string }) => (
    <div data-testid={`managed-pane-${paneId}`}>{paneId}</div>
  ),
}));

import { useAppStore } from "../store";
import { PaneManager } from "./PaneManager";

describe("PaneManager project-assistant isolation", () => {
  const initialPanes = useAppStore.getState().panes;
  const initialActivePaneId = useAppStore.getState().activePaneId;

  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({
      panes: initialPanes,
      activePaneId: initialActivePaneId,
    });
  });

  it("never splits a team-pm project assistant alongside ordinary tasks in normal chat view", () => {
    const pmPaneId = useAppStore.getState().addPane("team-pm:proj-1", "test · 团队助理", "sid-pm");
    const groupPaneId = useAppStore.getState().addPane("group:g1", "Async Group", "sid-g1");
    useAppStore.setState({ activePaneId: groupPaneId });

    const { getByTestId } = render(
      <PaneManager focusedOnly={false} onOpenConfirm={async () => true} />,
    );

    const metaEl = getByTestId("chat-pane-pane-meta");
    const groupEl = getByTestId(`chat-pane-${groupPaneId}`);
    const pmEl = getByTestId(`chat-pane-${pmPaneId}`);

    expect(metaEl.closest(".hidden")).toBeNull();
    expect(groupEl.closest(".hidden")).toBeNull();
    // Project assistant is kept hidden-mounted, never mixed into the ordinary split grid.
    expect(pmEl.closest(".hidden")).not.toBeNull();
    expect(pmEl.getAttribute("data-focused")).toBe("false");
  });

  it("displays the active team-pm pane full-bleed inside the project space shell (focusedOnly)", () => {
    const pmPaneId = useAppStore.getState().addPane("team-pm:proj-1", "test · 团队助理", "sid-pm");
    useAppStore.setState({ activePaneId: pmPaneId });

    const { getByTestId } = render(
      <PaneManager focusedOnly={true} onOpenConfirm={async () => true} />,
    );

    const pmEl = getByTestId(`chat-pane-${pmPaneId}`);
    const metaEl = getByTestId("chat-pane-pane-meta");

    expect(pmEl.closest(".hidden")).toBeNull();
    expect(pmEl.getAttribute("data-focused")).toBe("true");
    expect(metaEl.closest(".hidden")).not.toBeNull();
  });
});
