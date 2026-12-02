// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SidebarIdentityMark } from "./SidebarIdentityMark";

afterEach(() => {
  cleanup();
});

describe("SidebarIdentityMark", () => {
  it("renders meta avatar image for default Near sessions", () => {
    const { container } = render(
      <SidebarIdentityMark
        avatarId={null}
        label="Near"
        avatars={[]}
        metaAvatarUrl="/near.png"
      />,
    );
    const img = container.querySelector("img");
    expect(img).toBeTruthy();
    expect(img?.getAttribute("src")).toBe("/near.png");
  });

  it("renders circular avatar image for experts with an avatarUrl", () => {
    const { container } = render(
      <SidebarIdentityMark
        avatarId="exp-1"
        label="侠客"
        avatars={[{ id: "exp-1", name: "侠客", avatarUrl: "/xiake.png" }]}
        metaAvatarUrl="/near.png"
      />,
    );
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/xiake.png");
    expect(img?.parentElement?.className).toContain("rounded-full");
  });

  it("renders rounded square initial badge for group sessions", () => {
    const { container } = render(
      <SidebarIdentityMark
        avatarId="group:studio-1"
        label="游戏开发工作室"
        avatars={[]}
        metaAvatarUrl="/near.png"
      />,
    );
    expect(container.textContent).toContain("游");
    const badge = container.querySelector(".rounded-\\[5px\\]");
    expect(badge).toBeTruthy();
  });

  it("supports inline expand/collapse toggle when session has child branches", () => {
    const onToggle = vi.fn();
    render(
      <SidebarIdentityMark
        avatarId={null}
        label="Near"
        avatars={[]}
        metaAvatarUrl="/near.png"
        hasChildren
        expanded={false}
        expandChildrenLabel="展开子对话"
        collapseChildrenLabel="收起子对话"
        onToggleExpanded={onToggle}
      />,
    );
    const toggle = screen.getByRole("button", { name: "展开子对话" });
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
