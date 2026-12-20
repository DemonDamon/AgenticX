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
    expect(img?.parentElement?.className).toContain("h-[18px]");
    expect(img?.parentElement?.className).toContain("w-[18px]");
  });

  it("fits expert cubes into the same 18px frame as the Near mark", () => {
    const cube =
      "data:image/svg+xml," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" data-portrait="near-cube-v3"></svg>',
      );
    const { container } = render(
      <SidebarIdentityMark
        avatarId="exp-cube"
        label="安全司"
        avatars={[{ id: "exp-cube", name: "安全司", avatarUrl: cube }]}
        metaAvatarUrl="/near.png"
      />,
    );
    const frame = container.querySelector('[data-avatar-fit="cube"]');
    expect(frame?.className).toContain("h-[18px]");
    expect(frame?.className).toContain("w-[18px]");
    expect(frame?.querySelector("img")?.className).toContain("scale-[1.2]");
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
