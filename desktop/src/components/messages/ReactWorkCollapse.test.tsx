// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { i18n } from "../../i18n/i18n";
import { ReactWorkCollapse } from "./ReactWorkCollapse";

afterEach(cleanup);

it("keeps a failed step visible in the summary when a multi-step turn finishes", () => {
  const trace = (active: boolean) => (
    <ReactWorkCollapse toolCount={3} failedCount={1} active={active}>
      <span>step details</span>
    </ReactWorkCollapse>
  );
  const view = render(trace(true));
  expect(view.queryByText("step details")).not.toBeNull();
  view.rerender(trace(false));
  expect(view.queryByText("step details")).toBeNull();
  const toggle = view.getByRole("button", { expanded: false });
  expect(toggle.textContent).toContain(i18n.t("chat:tool.failedCount", { count: 1 }));
  fireEvent.click(toggle);
  expect(view.queryByText("step details")).not.toBeNull();
});
