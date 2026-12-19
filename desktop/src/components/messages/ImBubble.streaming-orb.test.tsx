// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImBubble } from "./ImBubble";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ImBubble streaming wait mark", () => {
  it("renders a 3x3 dot-matrix loader with status copy and ticking elapsed seconds", () => {
    vi.useFakeTimers();
    const { container } = render(
      <ImBubble message={{ id: "__stream__", role: "assistant", content: "" }} />,
    );
    const matrix = container.querySelector('[data-part="dot-matrix-loader"]');
    expect(matrix).toBeTruthy();
    expect(matrix?.querySelectorAll("circle").length).toBe(9);
    expect(container.textContent).toMatch(/思考中|Thinking/);
    expect(container.querySelector(".agx-near-buddy")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(container.textContent).toContain("6s");
  });

  it("keeps the Meta rail pending loader on the same 20px axis as thought and tool marks", () => {
    const { container } = render(
      <ImBubble
        message={{ id: "__stream__", role: "assistant", content: "" }}
        assistantVisual="compact-inline"
        noBubbleBorder
      />,
    );
    const rail = container.querySelector('[data-pending-orb-rail="meta"]');
    const matrix = container.querySelector('[data-part="dot-matrix-loader"]');
    expect(rail?.className).toContain("h-[20px]");
    expect(rail?.className).toContain("w-[20px]");
    expect(matrix).toBeTruthy();
  });

  it("omits the Thinking label while assistant body text is actively streaming", () => {
    vi.useFakeTimers();
    const { container } = render(
      <ImBubble
        message={{ id: "__stream__", role: "assistant", content: "正在整理最终结论…" }}
        assistantVisual="compact-inline"
        noBubbleBorder
      />,
    );
    expect(container.querySelector('[data-part="dot-matrix-loader"]')).toBeTruthy();
    expect(container.textContent).not.toMatch(/思考中|Thinking/);

    act(() => {
      vi.advanceTimersByTime(33000);
    });
    expect(container.textContent).toContain("33s");
  });
});
