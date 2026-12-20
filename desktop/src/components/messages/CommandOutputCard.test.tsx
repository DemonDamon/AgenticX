// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { CommandOutputCard } from "./CommandOutputCard";

describe("CommandOutputCard", () => {
  const writeText = vi.fn(async () => undefined);

  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    writeText.mockClear();
    Object.assign(navigator, {
      clipboard: { writeText },
    });
  });

  afterEach(cleanup);

  it("collapses long output by default, copies command, and toggles full output", async () => {
    const longOutput = Array.from({ length: 12 }, (_, idx) => `output line ${idx + 1}`).join("\n");
    const view = render(
      <CommandOutputCard command="git status" outputText={longOutput} hasOutput>
        <pre>{longOutput}</pre>
      </CommandOutputCard>,
    );

    expect(view.getByText("git status")).toBeTruthy();
    const bottomToggle = view.getByTestId("command-output-fold-toggle");
    expect(bottomToggle.getAttribute("aria-expanded")).toBe("false");

    const copyButton = view.getByTestId("command-copy-button");
    fireEvent.click(copyButton);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("git status");
    });

    fireEvent.click(bottomToggle);
    expect(bottomToggle.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByText(/output line 12/)).toBeTruthy();

    fireEvent.click(view.getByTestId("command-expand-button"));
    expect(bottomToggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("auto-expands when forceExpand is true and hides fold chrome for short output", () => {
    const shortOutput = "On branch main\nnothing to commit";
    const shortView = render(
      <CommandOutputCard command="git status" outputText={shortOutput} hasOutput>
        <pre>{shortOutput}</pre>
      </CommandOutputCard>,
    );
    expect(shortView.queryByTestId("command-output-fold-toggle")).toBeNull();
    expect(shortView.queryByTestId("command-expand-button")).toBeNull();

    cleanup();

    const longOutput = Array.from({ length: 12 }, (_, idx) => `line ${idx + 1}`).join("\n");
    const forcedView = render(
      <CommandOutputCard command="git log" outputText={longOutput} hasOutput forceExpand>
        <pre>{longOutput}</pre>
      </CommandOutputCard>,
    );
    expect(forcedView.getByTestId("command-output-fold-toggle").getAttribute("aria-expanded")).toBe("true");
  });
});
