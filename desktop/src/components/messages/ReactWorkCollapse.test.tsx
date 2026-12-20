// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/i18n";
import type { Message } from "../../store";
import { ProcessToolGroupRow } from "./ProcessToolGroupRow";
import { ReactWorkCollapse } from "./ReactWorkCollapse";
import { ReasoningBlock } from "./ReasoningBlock";
import { ToolCallCard } from "./ToolCallCard";

beforeEach(async () => {
  await i18n.changeLanguage("zh");
});

afterEach(cleanup);

describe("ReactWorkCollapse progressive timeline", () => {
  it("shows elapsed task summary when completed and falls back to completed label without duration", () => {
    const trace = (active: boolean, durationSeconds: number, failedCount = 0) => (
      <ReactWorkCollapse
        toolCount={3}
        summary="执行了 2 条命令，搜索了 1 次"
        durationSeconds={durationSeconds}
        failedCount={failedCount}
        active={active}
      >
        <span>step details</span>
      </ReactWorkCollapse>
    );

    const view = render(trace(true, 238, 1));
    expect(view.queryByText("step details")).not.toBeNull();

    view.rerender(trace(false, 238, 1));
    expect(view.queryByText("step details")).toBeNull();
    const toggle = view.getByRole("button", { expanded: false });
    expect(toggle.textContent).toContain("任务耗时 3m 58s");
    expect(toggle.textContent).toContain(i18n.t("chat:tool.failedCount", { count: 1 }));

    fireEvent.click(toggle);
    expect(view.queryByText("step details")).not.toBeNull();

    view.rerender(trace(false, 0, 0));
    const doneToggle = view.getByRole("button", { expanded: true });
    expect(doneToggle.textContent).toContain("已完成");
  });

  it("reveals grouped batches and expands timeline steps progressively", () => {
    const bashMsgs: Message[] = [
      {
        id: "tool-1",
        role: "tool",
        toolName: "bash_exec",
        toolArgs: { command: "git status" },
        toolStatus: "done",
        toolElapsedSec: 2,
        content: "On branch main\nclean",
      },
      {
        id: "tool-2",
        role: "tool",
        toolName: "bash_exec",
        toolArgs: { command: "git log -n 1" },
        toolStatus: "done",
        toolElapsedSec: 1,
        content: "commit abc123",
      },
    ];

    const view = render(
      <ReactWorkCollapse toolCount={2} durationSeconds={12} active={false}>
        <ReasoningBlock compact text="Inspecting repository root first." seconds={1} />
        <p>先看一下仓库状态。</p>
        <ProcessToolGroupRow category="command" messages={bashMsgs} />
      </ReactWorkCollapse>,
    );

    // Layer 0 (collapsed): nothing inside is rendered.
    expect(view.queryByText(/Inspecting repository/)).toBeNull();
    expect(view.queryByText(/已执行 2 条命令/)).toBeNull();
    expect(view.queryByText(/git status/)).toBeNull();

    // Layer 1: expand task summary → reasoning row, narration, and batch header appear; commands stay hidden.
    fireEvent.click(view.getByRole("button", { expanded: false }));
    expect(view.queryByText(/先看一下仓库状态/)).not.toBeNull();
    expect(view.queryByText(/已执行 2 条命令/)).not.toBeNull();
    expect(view.queryByText(/git status/)).toBeNull();
    expect(view.queryByText(/Inspecting repository/)).toBeNull();

    // Layer 2a: expand reasoning row → thought body only.
    const thinkBtn = view.getAllByRole("button").find((btn) => /思考|Thought/i.test(btn.textContent ?? ""));
    expect(thinkBtn).toBeDefined();
    fireEvent.click(thinkBtn!);
    expect(view.queryByText(/Inspecting repository/)).not.toBeNull();

    // Layer 2b: expand command batch → shows step rows connected by vertical hairline, outputs remain folded.
    const batchBtn = view.getAllByRole("button").find((btn) => btn.textContent?.includes("已执行 2 条命令"));
    expect(batchBtn).toBeDefined();
    fireEvent.click(batchBtn!);
    expect(view.queryByText(/命令已执行 git status/)).not.toBeNull();
    expect(view.queryByText(/On branch main/)).toBeNull();

    // Layer 3: click individual command → reveals $ command and output card.
    const cmdBtn = view.getAllByRole("button").find((btn) => btn.textContent?.includes("命令已执行 git status"));
    expect(cmdBtn).toBeDefined();
    fireEvent.click(cmdBtn!);
    expect(view.queryByText(/On branch main/)).not.toBeNull();
    expect(view.getByTestId("command-copy-button")).toBeTruthy();
  });

  it("avoids duplicating the active step label in the header while expanded, showing it when collapsed", () => {
    const view = render(
      <ReactWorkCollapse
        toolCount={1}
        summary="搜索了 1 次"
        activeLabel="搜索文档"
        durationSeconds={5}
        active={true}
      >
        <div>搜索文档</div>
      </ReactWorkCollapse>,
    );
    const expandedToggle = view.getByRole("button", { expanded: true });
    expect(expandedToggle.textContent).toContain("搜索了 1 次");
    expect(expandedToggle.textContent).not.toContain("搜索文档");

    fireEvent.click(expandedToggle);
    const collapsedToggle = view.getByRole("button", { expanded: false });
    expect(collapsedToggle.textContent).toContain("搜索文档");
  });

  it("uses monochrome currentColor SVG icons inside timeline rows", () => {
    const bashMsg: Message = {
      id: "tool-icon-1",
      role: "tool",
      toolName: "bash_exec",
      toolArgs: { command: "echo hi" },
      toolStatus: "done",
      content: "hi",
    };
    const { container } = render(
      <ReactWorkCollapse toolCount={1} durationSeconds={3} active={false}>
        <ToolCallCard message={bashMsg} variant="timeline" />
      </ReactWorkCollapse>,
    );
    const svgs = [...container.querySelectorAll("svg")];
    expect(svgs.length).toBeGreaterThan(0);
    for (const svg of svgs) {
      expect(svg.getAttribute("aria-hidden")).toBeTruthy();
      expect(svg.getAttribute("stroke")).toBe("currentColor");
      const raw = svg.outerHTML;
      expect(raw).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    }
  });
});
