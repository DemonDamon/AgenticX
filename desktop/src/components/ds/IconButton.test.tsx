// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { IconButton } from "./IconButton";

describe("IconButton", () => {
  it("renders ghost variant by default and handles click", () => {
    const onClick = vi.fn();
    render(
      <IconButton aria-label="刷新" onClick={onClick}>
        <span>R</span>
      </IconButton>,
    );
    const btn = screen.getByRole("button", { name: "刷新" });
    expect(btn.className).toContain("bg-transparent");
    expect(btn.className).toContain("h-7 w-7");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("supports danger-ghost and subtle variants with active state", () => {
    const { rerender } = render(
      <IconButton aria-label="删除" variant="danger-ghost" size="md">
        <span>D</span>
      </IconButton>,
    );
    const btn = screen.getByRole("button", { name: "删除" });
    expect(btn.className).toContain("h-8 w-8");
    expect(btn.className).toContain("hover:bg-[var(--ds-danger-hover-bg)]");

    rerender(
      <IconButton aria-label="筛选" variant="subtle" active>
        <span>F</span>
      </IconButton>,
    );
    const activeBtn = screen.getByRole("button", { name: "筛选" });
    expect(activeBtn.className).toContain("bg-[var(--ds-icon-btn-active)]");
  });
});
