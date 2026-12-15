// @vitest-environment jsdom

import { createElement } from "react";
import { render, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { prepareLocalHtmlSrcDoc } from "../../utils/html-preview-assets";
import { HtmlPreviewBody, isHtmlPreviewPath } from "./HtmlPreviewBody";

vi.mock("../../utils/html-preview-assets", () => ({
  prepareLocalHtmlSrcDoc: vi.fn(async (_path: string, content: string) => content),
}));

describe("isHtmlPreviewPath", () => {
  it("matches .html and .htm case-insensitively", () => {
    expect(isHtmlPreviewPath("report.html")).toBe(true);
    expect(isHtmlPreviewPath("Report.HTML")).toBe(true);
    expect(isHtmlPreviewPath("/tmp/a.htm")).toBe(true);
  });

  it("rejects non-html paths", () => {
    expect(isHtmlPreviewPath("main.py")).toBe(false);
    expect(isHtmlPreviewPath("readme.md")).toBe(false);
    expect(isHtmlPreviewPath("page.html.bak")).toBe(false);
  });
});

describe("HtmlPreviewBody content-change reprepare", () => {
  it("re-prepares srcDoc and re-injects the inspect bridge when content changes at the same path", async () => {
    const mockedPrepare = vi.mocked(prepareLocalHtmlSrcDoc);
    mockedPrepare.mockClear();
    const path = "/tmp/ws/page.html";
    const v1 = "<html><body><h1>v1 text</h1></body></html>";
    const v2 = "<html><body><h1>v2 text</h1></body></html>";
    const elementFor = (content: string) =>
      createElement(
        I18nextProvider,
        { i18n },
        createElement(HtmlPreviewBody, { content, documentPath: path, title: "Page" }),
      );
    const { container, rerender } = render(elementFor(v1));
    const iframe = () => container.querySelector("iframe");
    await waitFor(() => expect(iframe()?.getAttribute("srcdoc")).toContain("v1 text"));
    expect(iframe()!.getAttribute("srcdoc")).toContain("__agxHtmlInspectInstalled");

    rerender(elementFor(v2));

    await waitFor(() => expect(iframe()?.getAttribute("srcdoc")).toContain("v2 text"));
    expect(iframe()!.getAttribute("srcdoc")).toContain("__agxHtmlInspectInstalled");
    expect(mockedPrepare).toHaveBeenCalledWith(path, v2);
  });
});
