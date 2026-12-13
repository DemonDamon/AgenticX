import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, "../..");

function readCss(rel: string): string {
  return readFileSync(resolve(srcRoot, rel), "utf8");
}

function ruleBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  expect(start, `missing selector ${selector}`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(start, close + 1);
}

describe("IM bubble tokens", () => {
  const indexCss = readCss("index.css");

  it("uses solid theme-color fill and on-color text for user bubbles", () => {
    const block = ruleBlock(indexCss, ":root[data-theme-color] {");
    expect(block).toContain("--chat-im-user-bg: rgb(var(--theme-color-rgb))");
    expect(block).toContain("--chat-im-user-text: var(--theme-color-text)");
    expect(indexCss).not.toContain("--chat-im-user-bg: rgba(var(--theme-color-rgb), 0.15)");
    expect(indexCss).not.toContain("--chat-im-user-bg: rgba(var(--theme-color-rgb), 0.22)");
    expect(indexCss).not.toContain("--chat-im-user-bg: rgba(var(--theme-color-rgb), 0.4)");
  });

  it("clusters group bubbles by sender continue, not left-side adjacency", () => {
    expect(indexCss).not.toContain(
      "[data-im-align=\"start\"] + [data-im-align=\"start\"] .agx-im-group-bubble",
    );
    expect(indexCss).toContain('.agx-group-thread [data-im-cluster="continue"] .agx-im-group-bubble');
    expect(indexCss).toContain(".agx-group-thread [data-im-cluster=\"continue\"] .agx-im-user-bubble");
  });

  it("keeps received assistant capsules on a neutral solid gray", () => {
    expect(readCss("styles/themes/dark.css")).toContain("--chat-im-assistant-bg: #3b3b3d");
    expect(readCss("styles/themes/dim.css")).toContain("--chat-im-assistant-bg: #3b3b3d");
    expect(readCss("styles/themes/light.css")).toContain("--chat-im-assistant-bg: #e9e9eb");
  });

  it("mixes in-bubble chips against user-text only", () => {
    const start = indexCss.indexOf(".agx-im-user-bubble .agx-composer-inline-chip");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = indexCss.indexOf(".agx-im-user-stack", start);
    const chipBlock = indexCss.slice(start, end);
    expect(chipBlock).not.toContain("var(--text-faint)");
    expect(chipBlock).not.toContain("var(--text-muted)");
  });

  it("caps bubble file-chip names with a definite width so bubbles hug content", () => {
    // Shrink-to-fit bubble sizing ignores the chip's percentage max-width
    // (indefinite containing block), so a long @dir label would balloon the
    // bubble while the chip itself renders truncated — empty fill on the right.
    const block = ruleBlock(
      indexCss,
      ".agx-im-user-bubble .agx-composer-inline-chip .agx-file-ref-chip-name {",
    );
    expect(block).toContain("max-width: 240px");
    expect(block).not.toContain("max-width: min(100%");
  });

  it("fills the model chip with theme color only, no ring or sparkle", () => {
    const block = ruleBlock(indexCss, ".agx-liquid-glass-chip {");
    expect(block).toContain("rgb(var(--theme-color-rgb, 59, 130, 246)) 36%");
    expect(block).toContain("var(--surface-popover)");
    expect(block).toContain("var(--text-strong)");
    expect(block).toContain("border: none");
    expect(indexCss).not.toContain("--agx-chip-spin");
    expect(indexCss).not.toContain("agx-chip-sparkle");
    expect(indexCss).not.toContain(".agx-liquid-glass-chip::before");
    expect(indexCss).not.toContain("background: #0a0a0c");
    expect(indexCss).not.toContain("#5b4dff");
    expect(indexCss).not.toContain("#00ff94");
    expect(indexCss).not.toContain("#22d3ee");
  });

  it("paints user-bubble links with on-color text, not the fill color", () => {
    const start = indexCss.indexOf(".agx-im-user-bubble .msg-content a");
    expect(start).toBeGreaterThanOrEqual(0);
    const close = indexCss.indexOf("}", start);
    const block = indexCss.slice(start, close + 1);
    expect(block).toContain("color: var(--chat-im-user-text)");
    expect(block).not.toContain("theme-color-rgb");
  });

  it("keeps user-bubble markdown on the bubble text color", () => {
    const heading = ruleBlock(indexCss, ".agx-im-user-bubble .msg-content :is(h1, h2, h3, strong) {");
    expect(heading).toContain("color: inherit");
    const code = ruleBlock(indexCss, ".agx-im-user-bubble .msg-content :not(pre) > code {");
    expect(code).toContain("color: inherit !important");
    expect(code).toContain("var(--chat-im-user-text)");
    const lists = ruleBlock(indexCss, ".agx-im-user-bubble .msg-content ul,");
    expect(lists).toContain("list-style-position: inside");
  });

  it("keeps locked user-action geometry without margin-left:auto / z-index lifts", () => {
    const actions = ruleBlock(indexCss, ".agx-im-user-actions {");
    expect(actions).toContain("width: 0");
    expect(actions).toContain("min-width: 100%");
    expect(actions).not.toContain("z-index");
    expect(actions).not.toContain("margin-left: auto");
    const icons = ruleBlock(indexCss, ".agx-im-user-actions-icons {");
    expect(icons).toContain("justify-content: flex-end");
    expect(icons).not.toContain("margin-left: auto");
    expect(icons).not.toContain("z-index");
  });

  it("clips assistant action icons so chrome cannot float outside the row", () => {
    const block = ruleBlock(indexCss, ".agx-assistant-action-icons {");
    expect(block).toContain("overflow: hidden");
    expect(block).not.toContain("overflow: visible");
  });

});
