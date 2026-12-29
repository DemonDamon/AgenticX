/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it } from "vitest";
import {
  PRV_OVERLAY_ATTR,
  browserPrvClearHighlightJs,
  browserPrvHighlightJs,
  parsePrvHighlightResult,
} from "./browser-prv-overlay";

function runGuest(script: string): unknown {
  return new Function(`return ${script}`)();
}

function mockRect(
  el: HTMLElement,
  rect: { x: number; y: number; width: number; height: number },
): void {
  el.getBoundingClientRect = () =>
    ({
      x: rect.x,
      y: rect.y,
      left: rect.x,
      top: rect.y,
      width: rect.width,
      height: rect.height,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
      toJSON() {
        return this;
      },
    }) as DOMRect;
}

describe("browserPrvHighlightJs", () => {
  beforeEach(() => {
    document.documentElement.innerHTML = "<head></head><body></body>";
  });

  it("highlights element by data-near-agent-idx without mutating target", () => {
    const button = document.createElement("button");
    button.className = "submit-btn";
    button.setAttribute("style", "color: rgb(10, 20, 30);");
    button.setAttribute("data-near-agent-idx", "4");
    button.textContent = "提交审批";
    document.body.appendChild(button);
    mockRect(button, { x: 320, y: 240, width: 120, height: 40 });

    const beforeStyle = button.getAttribute("style");
    const beforeClass = button.className;
    const beforeHtml = button.outerHTML;

    const parsed = parsePrvHighlightResult(
      runGuest(
        browserPrvHighlightJs({
          index: 4,
          stepIndex: 1,
          label: "提交审批",
        }),
      ),
    );

    expect(parsed.ok).toBe(true);
    expect(parsed.bbox).toEqual({ x: 320, y: 240, width: 120, height: 40 });

    const overlays = document.querySelectorAll(`[${PRV_OVERLAY_ATTR}="1"]`);
    expect(overlays).toHaveLength(1);
    const overlay = overlays[0] as HTMLElement;
    expect(overlay.getAttribute(PRV_OVERLAY_ATTR)).toBe("1");
    expect(overlay.style.pointerEvents).toBe("none");
    expect(overlay.style.position).toBe("fixed");
    expect(overlay.style.zIndex).toBe("2147483646");
    expect(overlay.parentElement).toBe(document.documentElement);

    expect(button.getAttribute("style")).toBe(beforeStyle);
    expect(button.className).toBe(beforeClass);
    expect(button.outerHTML).toBe(beforeHtml);
  });

  it("falls back to explicit bbox and returns error when missing", () => {
    const fallback = parsePrvHighlightResult(
      runGuest(
        browserPrvHighlightJs({
          index: 99,
          bbox: { x: 12, y: 34, width: 56, height: 78 },
          stepIndex: 2,
          label: "兜底区域",
        }),
      ),
    );
    expect(fallback.ok).toBe(true);
    expect(fallback.bbox).toEqual({ x: 12, y: 34, width: 56, height: 78 });
    expect(document.querySelectorAll(`[${PRV_OVERLAY_ATTR}="1"]`)).toHaveLength(1);

    document.documentElement.innerHTML = "<head></head><body></body>";

    const missing = parsePrvHighlightResult(
      runGuest(
        browserPrvHighlightJs({
          stepIndex: 3,
          label: "无目标",
        }),
      ),
    );
    expect(missing).toEqual({ ok: false, error: "target_not_found" });
    expect(document.querySelectorAll(`[${PRV_OVERLAY_ATTR}="1"]`)).toHaveLength(0);
  });

  it("replaces previous overlay and clears cleanly", () => {
    const button = document.createElement("button");
    button.setAttribute("data-near-agent-idx", "0");
    document.body.appendChild(button);
    mockRect(button, { x: 8, y: 16, width: 64, height: 24 });

    for (let i = 1; i <= 3; i += 1) {
      const parsed = parsePrvHighlightResult(
        runGuest(
          browserPrvHighlightJs({
            index: 0,
            stepIndex: i,
            label: `步骤${i}`,
          }),
        ),
      );
      expect(parsed.ok).toBe(true);
    }
    expect(document.querySelectorAll(`[${PRV_OVERLAY_ATTR}="1"]`)).toHaveLength(1);

    const cleared = parsePrvHighlightResult(runGuest(browserPrvClearHighlightJs()));
    expect(cleared.ok).toBe(true);
    expect(cleared.removed).toBe(1);
    expect(document.querySelectorAll(`[${PRV_OVERLAY_ATTR}="1"]`)).toHaveLength(0);
  });
});
