// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import type { HtmlPreviewElementHit } from "./HtmlPreviewBody";
import { HtmlPreviewShell } from "./HtmlPreviewShell";

type BodyStubProps = {
  content: string;
  documentPath?: string;
  inspectEnabled?: boolean;
  clearSelectionKey?: number;
  reloadKey?: number;
  onElementHitChange?: (hit: HtmlPreviewElementHit | null) => void;
};

const hoisted = vi.hoisted(() => ({
  bodyProps: [] as BodyStubProps[],
  chromeInspect: [] as Array<boolean | undefined>,
  fakeHit: {
    tagName: "button",
    selectorHint: "button.primary",
    outerHTML: '<button class="primary">Go</button>',
    innerText: "Go",
    rect: { top: 1, left: 2, width: 30, height: 40 },
    anchor: { top: 5, left: 6 },
  } satisfies HtmlPreviewElementHit,
}));

vi.mock("./HtmlPreviewBody", () => ({
  HtmlPreviewBody: (props: BodyStubProps) => {
    hoisted.bodyProps.push({ ...props });
    return (
      <div data-testid="body-stub">
        <button
          onClick={() => props.onElementHitChange?.(hoisted.fakeHit)}
        >
          simulate-select
        </button>
      </div>
    );
  },
}));

vi.mock("./HtmlPreviewChrome", () => ({
  HtmlPreviewChrome: (props: {
    inspectEnabled?: boolean;
    onInspectEnabledChange?: (enabled: boolean) => void;
  }) => {
    hoisted.chromeInspect.push(props.inspectEnabled);
    return (
      <button onClick={() => props.onInspectEnabledChange?.(true)}>
        enable-inspect
      </button>
    );
  },
}));

vi.mock("./HtmlElementSelectPopover", () => ({
  HtmlElementSelectPopover: (props: {
    onAddToChat?: () => void;
    onCommentToChat?: (comment: string) => void;
  }) => (
    <div data-testid="popover-stub">
      <button onClick={() => props.onAddToChat?.()}>quote-add</button>
      <button onClick={() => props.onCommentToChat?.("make it blue")}>
        quote-comment
      </button>
    </div>
  ),
}));

const PATH_A = "/tmp/ws/page.html";
const PATH_B = "/tmp/ws/other.html";
const V1 = "<html><body><h1>v1</h1></body></html>";
const V2 = "<html><body><h1>v2</h1></body></html>";

function lastBodyProps(): BodyStubProps {
  return hoisted.bodyProps[hoisted.bodyProps.length - 1]!;
}

const noopQuote = (_payload: unknown) => {};

function renderShell(props: {
  content: string;
  documentPath: string;
  onQuoteHtmlElement?: (payload: unknown) => void;
}) {
  const element = (
    <I18nextProvider i18n={i18n}>
      <HtmlPreviewShell
        content={props.content}
        documentPath={props.documentPath}
        onQuoteHtmlElement={props.onQuoteHtmlElement ?? noopQuote}
      />
    </I18nextProvider>
  );
  const view = render(element);
  return {
    rerender: (next: typeof props) =>
      view.rerender(
        <I18nextProvider i18n={i18n}>
          <HtmlPreviewShell
            content={next.content}
            documentPath={next.documentPath}
            onQuoteHtmlElement={next.onQuoteHtmlElement ?? noopQuote}
          />
        </I18nextProvider>,
      ),
  };
}

function selectCurrentElement() {
  fireEvent.click(screen.getByText("simulate-select"));
}

beforeEach(() => {
  hoisted.bodyProps.length = 0;
  hoisted.chromeInspect.length = 0;
});

afterEach(() => {
  cleanup();
});

describe("HtmlPreviewShell selection lifetime", () => {
  it("test_selection_cleared_on_content_change_same_path", () => {
    const { rerender } = renderShell({ content: V1, documentPath: PATH_A });
    selectCurrentElement();
    expect(screen.getByTestId("popover-stub")).toBeTruthy();
    const keyBefore = lastBodyProps().clearSelectionKey ?? 0;

    rerender({ content: V2, documentPath: PATH_A });

    expect(screen.queryByTestId("popover-stub")).toBeNull();
    expect(lastBodyProps().content).toBe(V2);
    expect(lastBodyProps().clearSelectionKey ?? 0).toBeGreaterThan(keyBefore);
  });

  it("selection_cleared_on_path_change", () => {
    const { rerender } = renderShell({ content: V1, documentPath: PATH_A });
    selectCurrentElement();
    expect(screen.getByTestId("popover-stub")).toBeTruthy();
    const keyBefore = lastBodyProps().clearSelectionKey ?? 0;

    rerender({ content: V1, documentPath: PATH_B });

    expect(screen.queryByTestId("popover-stub")).toBeNull();
    expect(lastBodyProps().documentPath).toBe(PATH_B);
    expect(lastBodyProps().clearSelectionKey ?? 0).toBeGreaterThan(keyBefore);
  });

  it("same_content_rerender_preserves_selection", () => {
    const { rerender } = renderShell({ content: V1, documentPath: PATH_A });
    selectCurrentElement();
    expect(screen.getByTestId("popover-stub")).toBeTruthy();
    const keyBefore = lastBodyProps().clearSelectionKey ?? 0;

    rerender({ content: V1, documentPath: PATH_A });

    expect(screen.getByTestId("popover-stub")).toBeTruthy();
    expect(lastBodyProps().clearSelectionKey ?? 0).toBe(keyBefore);
  });

  it("content_change_preserves_inspect_mode", () => {
    const { rerender } = renderShell({ content: V1, documentPath: PATH_A });
    fireEvent.click(screen.getByText("enable-inspect"));
    selectCurrentElement();
    expect(screen.getByTestId("popover-stub")).toBeTruthy();

    rerender({ content: V2, documentPath: PATH_A });

    expect(lastBodyProps().inspectEnabled).toBe(true);
    expect(hoisted.chromeInspect[hoisted.chromeInspect.length - 1]).toBe(true);
    expect(screen.queryByTestId("popover-stub")).toBeNull();
  });

  it("test_quote_payload_shape", () => {
    const onQuote = vi.fn();
    renderShell({ content: V1, documentPath: PATH_A, onQuoteHtmlElement: onQuote });
    selectCurrentElement();

    fireEvent.click(screen.getByText("quote-add"));
    expect(onQuote).toHaveBeenCalledTimes(1);
    expect(onQuote.mock.calls[0]![0]).toMatchObject({
      kind: "html-element",
      absolutePath: PATH_A,
      path: "page.html",
      tagName: "button",
      selectorHint: "button.primary",
      outerHTML: '<button class="primary">Go</button>',
      innerText: "Go",
      label: "button",
      intent: "add",
    });
  });

  it("quote_payload_carries_comment_and_label", () => {
    const onQuote = vi.fn();
    renderShell({ content: V1, documentPath: PATH_A, onQuoteHtmlElement: onQuote });
    selectCurrentElement();

    fireEvent.click(screen.getByText("quote-comment"));
    expect(onQuote.mock.calls[0]![0]).toMatchObject({
      kind: "html-element",
      comment: "make it blue",
      label: "button · make it blue",
      intent: "comment",
    });
  });
});
