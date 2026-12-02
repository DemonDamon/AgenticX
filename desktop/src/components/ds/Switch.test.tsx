// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Switch } from "./Switch";

describe("Switch", () => {
  it("renders switch role with inline label and toggles on click", () => {
    const onChange = vi.fn();
    render(
      <Switch
        checked={false}
        onChange={onChange}
        ariaLabel="启用供应商"
        label="启用"
      />,
    );
    const sw = screen.getByRole("switch", { name: "启用供应商" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("启用")).toBeTruthy();

    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("reflects checked state and honors disabled", () => {
    const onChange = vi.fn();
    render(
      <Switch
        checked
        disabled
        onChange={onChange}
        ariaLabel="设为默认"
        label="设为默认"
      />,
    );
    const sw = screen.getByRole("switch", { name: "设为默认" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect((sw as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(sw);
    expect(onChange).not.toHaveBeenCalled();
  });
});
