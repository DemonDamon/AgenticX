// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { AUTOMATION_TEMPLATES } from "./templates";
import { TemplateGrid } from "./TemplateGrid";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

/**
 * ED-096 AC-3.1 (component layer): clicking the built-in weekly-work-report
 * template passes that exact template object to the select callback — the
 * prompt/frequency TaskForm/AutomationTab then consumes verbatim
 * (AutomationTab.tsx handleTemplateSelect). Rendering only TemplateGrid;
 * no scheduler, IPC, or task persistence is exercised here.
 */
describe("ED-096 TemplateGrid weekly-work-report selection", () => {
  it("passes the weekly template verbatim to onSelect on click", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const onSelect = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(createElement(TemplateGrid, { onSelect }));
    });

    const cards = Array.from(host.querySelectorAll('[role="button"]'));
    expect(cards.length).toBe(AUTOMATION_TEMPLATES.length);
    const weekly = AUTOMATION_TEMPLATES.find((tpl) => tpl.id === "weekly-work-report");
    expect(weekly).toBeDefined();
    // With the i18n mock above, each card title renders as its i18n key.
    const weeklyCard = cards.find((card) =>
      card.textContent?.includes("automation.templates.weekly-work-report.name"),
    );
    expect(weeklyCard).toBeDefined();

    act(() => {
      weeklyCard?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(onSelect).toHaveBeenCalledTimes(1);
    const passed = onSelect.mock.calls[0][0];
    expect(passed).toBe(weekly);
    expect(passed.defaultPrompt).toBe(
      "汇总本周的工作进展，整理代码提交、PR 合并、Issue 关闭情况，按模块分类输出结构化周报。",
    );
    expect(passed.defaultFrequency).toEqual({ type: "daily", time: "17:00", days: [5] });

    act(() => root.unmount());
    host.remove();
  });
});
