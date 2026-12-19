// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/i18n";
import type { Message } from "../../store";
import { ReactWorkCollapse } from "./ReactWorkCollapse";
import { ReasoningBlock } from "./ReasoningBlock";
import { ToolCallCard } from "./ToolCallCard";

afterEach(cleanup);

describe("ReactWorkCollapse progressive timeline", () => {
  it("keeps a failed step visible in the summary when a multi-step turn finishes", () => {
    const trace = (active: boolean) => (
      <ReactWorkCollapse
        toolCount={3}
        summary="执行了 2 条命令，搜索了 1 次"
        durationSeconds={99}
        failedCount={1}
        active={active}
      >
        <span>step details</span>
      </ReactWorkCollapse>
    );
    const view = render(trace(true));
    expect(view.queryByText("step details")).not.toBeNull();
    view.rerender(trace(false));
    expect(view.queryByText("step details")).toBeNull();
    const toggle = view.getByRole("button", { expanded: false });
    expect(toggle.textContent).toContain("执行了 2 条命令，搜索了 1 次");
    expect(toggle.textContent).toContain("1m 39s");
    expect(toggle.textContent).toContain(i18n.t("chat:tool.failedCount", { count: 1 }));
    fireEvent.click(toggle);
    expect(view.queryByText("step details")).not.toBeNull();
  });

  it("reveals timeline steps one layer at a time so thoughts and tool outputs stay collapsed until clicked", () => {
    const bashMsg: Message = {
      id: "tool-1",
      role: "tool",
      toolName: "bash_exec",
      toolArgs: { command: "ls -la" },
      toolStatus: "done",
      toolElapsedSec: 2,
      content: "README.md\npackage.json",
    };

    const view = render(
      <ReactWorkCollapse toolCount={1} summary="执行了 1 条命令" durationSeconds={3} active={false}>
        <ReasoningBlock compact text="Inspecting repository root first." seconds={1} />
        <ToolCallCard message={bashMsg} variant="timeline" />
      </ReactWorkCollapse>,
    );

    // Collapsed after completion: neither reasoning prose nor tool output is shown.
    expect(view.queryByText(/Inspecting repository/)).toBeNull();
    expect(view.queryByText(/README\.md/)).toBeNull();

    // Layer 1: expand process summary → step rows appear, details remain folded.
    fireEvent.click(view.getByRole("button", { expanded: false }));
    const stepButtons = view.getAllByRole("button");
    expect(stepButtons.some((btn) => btn.textContent?.includes("ls -la"))).toBe(true);
    expect(view.queryByText(/Inspecting repository/)).toBeNull();
    expect(view.queryByText(/README\.md/)).toBeNull();

    // Layer 2a: click reasoning row → reveals thought body only.
    const thinkBtn = stepButtons.find((btn) => /思考|Thought/i.test(btn.textContent ?? ""));
    expect(thinkBtn).toBeDefined();
    fireEvent.click(thinkBtn!);
    expect(view.queryByText(/Inspecting repository/)).not.toBeNull();
    expect(view.queryByText(/README\.md/)).toBeNull();

    // Layer 2b: click tool row → reveals command and output panel.
    const toolBtn = stepButtons.find((btn) => btn.textContent?.includes("ls -la"));
    expect(toolBtn).toBeDefined();
    fireEvent.click(toolBtn!);
    expect(view.queryByText(/README\.md/)).not.toBeNull();
  });

  it("avoids duplicating the active step label in the header while expanded, showing it when collapsed", () => {
    const view = render(
      <ReactWorkCollapse
        toolCount={1}
        summary="搜索了 1 次"
        activeLabel="搜索 Workbuddy AICC"
        durationSeconds={5}
        active={true}
      >
        <div>搜索 Workbuddy AICC</div>
      </ReactWorkCollapse>,
    );
    const expandedToggle = view.getByRole("button", { expanded: true });
    expect(expandedToggle.textContent).toContain("搜索了 1 次");
    expect(expandedToggle.textContent).not.toContain("搜索 Workbuddy AICC");

    fireEvent.click(expandedToggle);
    const collapsedToggle = view.getByRole("button", { expanded: false });
    expect(collapsedToggle.textContent).toContain("搜索 Workbuddy AICC");
  });
});
