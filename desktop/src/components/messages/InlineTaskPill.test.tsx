// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaskDetailRef, TaskDetailStatus } from "../../utils/task-detail";
import { InlineTaskPill } from "./InlineTaskPill";

vi.mock("./ImBubble", () => ({
  ChatImAvatar: ({ label, avatarId }: { label: string; avatarId?: string }) => (
    <span data-testid="chat-im-avatar" data-avatar-id={avatarId ?? ""}>
      {label.slice(0, 1)}
    </span>
  ),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

function makeRef(status: TaskDetailStatus): TaskDetailRef {
  return {
    source: "expert_session",
    id: "run-1",
    title: "撰写调研提纲",
    status,
    rawStatus: status,
    ownerKind: "avatar",
    ownerId: "avatar-1",
    ownerName: "小研",
    initiatorName: "Near",
    groupId: "",
    groupName: "",
    groupKind: "",
    sessionId: "session-1",
    artifactPaths: [],
    createdAtTs: 0,
    updatedAtTs: 0,
  };
}

describe("InlineTaskPill", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders expert name, task title and avatar without graph-task wording", () => {
    render(<InlineTaskPill taskRef={makeRef("in_progress")} onOpenTask={vi.fn()} />);
    expect(screen.getByRole("button").getAttribute("data-component")).toBe("inline-task-pill");
    expect(screen.getByText("小研：")).toBeTruthy();
    expect(screen.getByText("撰写调研提纲")).toBeTruthy();
    expect(screen.getByTestId("chat-im-avatar").getAttribute("data-avatar-id")).toBe("avatar-1");
    expect(document.body.textContent).not.toContain("图任务");
  });

  it("renders the status dot class for each task status", () => {
    const cases: Array<{ status: TaskDetailStatus; dotClass: string }> = [
      { status: "in_progress", dotClass: "bg-sky-400" },
      { status: "done", dotClass: "bg-emerald-400" },
      { status: "review", dotClass: "bg-amber-400" },
      { status: "stopped", dotClass: "bg-rose-400" },
    ];
    for (const { status, dotClass } of cases) {
      const { unmount } = render(
        <InlineTaskPill taskRef={makeRef(status)} onOpenTask={vi.fn()} />,
      );
      const pill = screen.getByRole("button");
      const dot = pill.querySelector("span[aria-hidden='true']");
      expect(dot?.className).toContain(dotClass);
      if (status === "in_progress") {
        expect(dot?.className).toContain("animate-pulse");
      }
      unmount();
    }
  });

  it("calls onOpenTask with the task ref when clicked", () => {
    const onOpenTask = vi.fn();
    const ref = makeRef("done");
    render(<InlineTaskPill taskRef={ref} onOpenTask={onOpenTask} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onOpenTask).toHaveBeenCalledTimes(1);
    expect(onOpenTask).toHaveBeenCalledWith(ref);
  });

  it("renders metaLabel as trailing secondary info when provided", () => {
    render(
      <InlineTaskPill taskRef={makeRef("done")} metaLabel="3 步 · 12s" onOpenTask={vi.fn()} />,
    );
    expect(screen.getByTestId("inline-task-pill-meta").textContent).toContain("3 步 · 12s");
  });

  it("constrains width and truncates long titles instead of overflowing", () => {
    render(<InlineTaskPill taskRef={makeRef("done")} onOpenTask={vi.fn()} />);
    const pill = screen.getByRole("button");
    expect(pill.className).toContain("overflow-hidden");
    expect(pill.className).toContain("min-w-0");
    expect(pill.className).toMatch(/max-w-/);
  });
});
