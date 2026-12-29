// @vitest-environment jsdom
/**
 * Author: Damon Li
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { i18n } from "../../i18n/i18n";
import type { GroupExpertActivity } from "../../utils/group-expert-activity";
import { GroupExpertActivityCard } from "./GroupExpertActivityCard";

const activity: GroupExpertActivity = {
  agentId: "researcher",
  avatarName: "调研",
  avatarUrl: "https://img.example/researcher.png",
  phase: "tool",
  summary: "正在使用网络检索",
  startedAt: 1_000,
  updatedAt: 13_000,
  toolSteps: [
    {
      callId: "c1",
      toolName: "web_search",
      phase: "done",
      updatedAt: 4_000,
      detail: "倒计时 gameState",
      output: "找到 3 条结果",
    },
    {
      callId: "c2",
      toolName: "file_read",
      phase: "calling",
      updatedAt: 13_000,
      detail: "fanshu_game.html",
    },
  ],
};

// jsdom resolves en-US from navigator; pin zh so the static-markup
// assertions below (written against the zh copy) stay deterministic.
beforeAll(async () => {
  await i18n.changeLanguage("zh");
});

afterEach(cleanup);

describe("GroupExpertActivityCard", () => {
  it("renders avatar, Chinese summary, and elapsed time", () => {
    const html = renderToStaticMarkup(
      <GroupExpertActivityCard activity={activity} now={13_000} />,
    );
    expect(html).toContain("https://img.example/researcher.png");
    expect(html).toContain("调研");
    expect(html).toContain("正在使用网络检索");
    expect(html).not.toContain("正在使用网络检索…");
    expect(html).toContain("agx-working-shimmer");
    expect(html).toContain("agx-status-shimmer");
    expect(html).toContain("agx-working-ellipsis");
    expect(html).not.toContain("animate-pulse");
    expect(html).toContain("12s");
    expect(html).not.toContain("is working...");
    expect(html).not.toContain("Answered");
    expect(html).not.toContain("Waiting on follow-up");
    expect(html).not.toContain("(pass)");
    expect(html).not.toContain("web_search");
    expect(html).not.toContain("arguments");
    expect(html).not.toContain("result");
  });

  it("hides tool steps until expanded", () => {
    const collapsed = renderToStaticMarkup(
      <GroupExpertActivityCard activity={activity} now={13_000} />,
    );
    expect(collapsed).toContain("正在使用网络检索");
    expect(collapsed).not.toContain("文件读取");
    expect(collapsed).not.toContain("已完成");
    expect(collapsed).not.toContain("进行中");
    expect(collapsed).not.toContain("fanshu_game.html");
    expect(collapsed).not.toContain("找到 3 条结果");

    const expanded = renderToStaticMarkup(
      <GroupExpertActivityCard activity={activity} now={13_000} defaultExpanded />,
    );
    expect(expanded).toContain("网络检索");
    expect(expanded).toContain("文件读取");
    expect(expanded).toContain("已完成");
    expect(expanded).toContain("进行中");
    expect(expanded).toContain("倒计时 gameState");
    expect(expanded).toContain("找到 3 条结果");
    expect(expanded).toContain("fanshu_game.html");
    expect(expanded).toContain("agx-working-shimmer");
    expect(expanded).not.toContain("web_search");
    expect(expanded).not.toContain("file_read");
  });

  it("caps an expanded tool list at the activity's 6 steps", () => {
    const many: GroupExpertActivity = {
      ...activity,
      toolSteps: Array.from({ length: 6 }, (_, i) => ({
        callId: `c${i}`,
        toolName: "bash_exec",
        phase: i === 5 ? "calling" : "done",
        updatedAt: 2_000 + i,
      })),
    };
    const html = renderToStaticMarkup(
      <GroupExpertActivityCard activity={many} now={13_000} defaultExpanded />,
    );
    expect(html.split("终端").length - 1).toBe(6);
  });

  it("shows allow/deny on the waiting card when a confirm is pending", () => {
    const html = renderToStaticMarkup(
      <GroupExpertActivityCard
        activity={{
          ...activity,
          phase: "waiting",
          summary: "等待你的确认…",
          toolSteps: [
            {
              callId: "c9",
              toolName: "bash_exec",
              phase: "calling",
              updatedAt: 13_000,
              detail: "grep -n include_router app/main.py",
            },
          ],
          pendingConfirm: {
            requestId: "cfm_9",
            question: "grep -n include_router app/main.py",
          },
        }}
        now={13_000}
        defaultExpanded
        onResolveConfirm={() => undefined}
      />,
    );
    expect(html).toContain("等待你的确认…");
    expect(html).toContain("grep -n include_router app/main.py");
    expect(html).toContain("同意");
    expect(html).toContain("拒绝");
    expect(html).toContain("等待确认");
    expect(html).not.toContain("进行中");
  });

  it("uses an amber waiting icon instead of typing dots", () => {
    const html = renderToStaticMarkup(
      <GroupExpertActivityCard
        activity={{
          ...activity,
          phase: "waiting",
          summary: "等待你的确认…",
          toolSteps: [],
        }}
        now={13_000}
      />,
    );
    expect(html).toContain("等待你的确认…");
    expect(html).toContain("text-amber-500");
    expect(html).not.toContain("同意");
    expect(html).not.toContain("拒绝");
    expect(html).not.toContain("animate-pulse");
    expect(html).not.toContain("agx-working-ellipsis");
    expect(html).not.toContain("agx-working-shimmer");
  });

  it("keeps only the typographic working ellipsis, not a trailing ellipsis on the copy", () => {
    const html = renderToStaticMarkup(
      <GroupExpertActivityCard
        activity={{
          ...activity,
          summary: "已完成文件读取，继续处理中…",
        }}
        now={13_000}
      />,
    );
    expect(html).toContain("已完成文件读取，继续处理中");
    expect(html).not.toContain("继续处理中…");
    expect(html).not.toContain("继续处理中...");
    expect(html).toContain("agx-working-shimmer");
    expect(html).toContain("agx-status-shimmer");
    expect(html).toContain("agx-working-ellipsis");
    expect(html).not.toContain("animate-pulse");
    expect(html).toContain("12s");
    expect(html).toContain("agx-group-activity-status");
    expect(html).toContain("w-fit");
    expect(html).not.toMatch(/agx-group-activity-status[^"]*flex-1/);
  });

  it("hugs the copy column like the group Jev row instead of stretching a full-width card", () => {
    const html = renderToStaticMarkup(
      <GroupExpertActivityCard activity={activity} now={13_000} />,
    );
    expect(html).toContain("px-3");
    expect(html).toContain("max-w-[520px]");
    expect(html).toContain("w-fit max-w-full");
    expect(html).not.toContain("max-w-[min(100%,680px)]");
    expect(html).not.toContain("min-w-0 flex-1 rounded-xl");
    expect(html).not.toContain("bg-surface-card/60");
    expect(html).not.toContain("rounded-xl bg-surface-card/60 px-3 py-2");
  });

  it("renders a stop button when onStop is provided and calls it once on click", () => {
    const onStop = vi.fn();
    const view = render(
      <GroupExpertActivityCard activity={activity} now={13_000} onStop={onStop} />,
    );
    const button = view.container.querySelector<HTMLButtonElement>(
      '[data-action="stop-group-agent"]',
    );
    expect(button).not.toBeNull();
    fireEvent.click(button!);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(button!.disabled).toBe(true);
    fireEvent.click(button!);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("does not render the stop button while waiting for confirmation", () => {
    const onStop = vi.fn();
    const view = render(
      <GroupExpertActivityCard
        activity={{ ...activity, phase: "waiting", summary: "等待你的确认…" }}
        now={13_000}
        onStop={onStop}
      />,
    );
    expect(view.container.querySelector('[data-action="stop-group-agent"]')).toBeNull();
  });

  it("does not render the stop button when onStop is omitted", () => {
    const view = render(<GroupExpertActivityCard activity={activity} now={13_000} />);
    expect(view.container.querySelector('[data-action="stop-group-agent"]')).toBeNull();
  });
});
