// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QuickStartCategories, QuickStartSuggestions } from "./QuickStartCards";
import { QUICK_START_CATEGORIES, QUICK_START_PROMPT_KEYS } from "./quick-start-items";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("QuickStart empty-state pills", () => {
  it("renders category pills and toggles the clicked category", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const onToggle = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(<QuickStartCategories activeId="data" onToggle={onToggle} />);
    });
    const buttons = host.querySelectorAll("button");
    expect(buttons.length).toBe(QUICK_START_CATEGORIES.length);
    expect(buttons[1].getAttribute("aria-selected")).toBe("true");
    act(() => {
      buttons[2].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onToggle).toHaveBeenCalledWith(QUICK_START_CATEGORIES[2]);
    act(() => root.unmount());
    host.remove();
  });

  it("renders default and category-scoped suggestion pills and passes the clicked prompt", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const onPick = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(<QuickStartSuggestions categoryId={null} onPick={onPick} />);
    });
    let buttons = host.querySelectorAll("button");
    expect(buttons.length).toBe(QUICK_START_PROMPT_KEYS.length);
    act(() => {
      buttons[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onPick).toHaveBeenCalledWith("quickStart.defaultPrompts.p1");

    act(() => {
      root.render(<QuickStartSuggestions categoryId="data" onPick={onPick} />);
    });
    buttons = host.querySelectorAll("button");
    act(() => {
      buttons[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onPick).toHaveBeenCalledWith("quickStart.categories.data.prompts.p2");
    act(() => root.unmount());
    host.remove();
  });
});
