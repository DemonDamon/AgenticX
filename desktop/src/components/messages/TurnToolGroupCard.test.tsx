// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/i18n";
import type { Message, ToolCallStatus } from "../../store";
import { TurnToolGroupCard } from "./TurnToolGroupCard";

afterEach(cleanup);

function tool(name: string, status: ToolCallStatus): Message {
  return { id: name, role: "tool", toolName: name, toolStatus: status, content: "result", toolElapsedSec: 68 };
}

describe("single-chat activity summary", () => {
  it("shows the current operation and its own clock, then reveals earlier calls on demand", () => {
    const view = render(<TurnToolGroupCard flat messages={[tool("first_tool", "done"), tool("latest_tool", "running")]} />);
    const toggle = view.getByRole("button", { expanded: false });
    expect(toggle.textContent).toContain("latest_tool");
    expect(toggle.textContent).toContain("+1");
    expect(toggle.textContent).toContain("1m 08s");
    expect(view.container.textContent).not.toContain("first_tool");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(view.container.textContent).toContain("first_tool");
    fireEvent.click(toggle);
    expect(view.container.textContent).not.toContain("first_tool");
  });

  it("summarizes a finished batch without listing all names or summing parallel durations", () => {
    const view = render(<TurnToolGroupCard flat messages={[tool("first_tool", "done"), tool("latest_tool", "done")]} />);
    const text = view.getByRole("button").textContent;
    expect(text).toContain(i18n.t("chat:tool.calledCount", { count: 2 }));
    expect(text).not.toContain("first_tool");
    expect(text).not.toContain("2m 16s");
  });

  it("keeps errors and cancellations visible in a collapsed batch", () => {
    const view = render(<TurnToolGroupCard flat messages={[tool("first_tool", "error"), tool("latest_tool", "cancelled")]} />);
    const text = view.getByRole("button").textContent;
    expect(text).toContain(i18n.t("chat:tool.failedCount", { count: 1 }));
    expect(text).toContain(i18n.t("chat:tool.cancelled"));
  });

  it("does not claim another tool is running between sequential calls", () => {
    const view = render(<TurnToolGroupCard flat holdProgress messages={[tool("first_tool", "done")]} />);
    expect(view.getByRole("button").textContent).toContain(i18n.t("chat:tool.nextStep"));
    expect(view.container.textContent).not.toContain("1m 08s");
  });

  it("keeps the full name breakdown outside the flat single-chat view", () => {
    const view = render(<TurnToolGroupCard messages={[tool("first_tool", "done"), tool("latest_tool", "done")]} />);
    expect(view.getByRole("button").textContent).toContain("first_tool");
    expect(view.getByRole("button").textContent).toContain("latest_tool");
  });
});
