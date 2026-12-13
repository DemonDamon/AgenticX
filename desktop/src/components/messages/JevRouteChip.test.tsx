// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROVIDER_JEV_FOCUS } from "../../settings-tab";
import { JevRouteChip } from "./JevRouteChip";

const mocks = vi.hoisted(() => ({
  openSettings: vi.fn(),
  typesafe: {
    enabled: true,
    has_key: true,
    model: "jev-latest",
    timeout_sec: 8,
    soft_timeout_sec: 2,
    group_routing: true,
    kb_auto: false,
    show_decision_card: true,
    act_above: 0.8,
    review_above: 0.5,
  },
}));

vi.mock("../../store", () => ({
  useAppStore: (selector: (s: { openSettings: typeof mocks.openSettings }) => unknown) =>
    selector({ openSettings: mocks.openSettings }),
}));

vi.mock("../../hooks/useTypesafeSettings", () => ({
  useTypesafeSettings: () => mocks.typesafe,
}));

describe("JevRouteChip", () => {
  beforeEach(() => {
    mocks.openSettings.mockReset();
    mocks.typesafe.enabled = true;
    mocks.typesafe.has_key = true;
    mocks.typesafe.group_routing = true;
  });

  afterEach(() => {
    cleanup();
  });

  it("opens the provider Jev config page instead of Automation when group routing is off", () => {
    // Screenshot repro: Jev enabled with a key (model-service page) but
    // "用于群聊路由" off — the chip is red and must land on that Jev page.
    mocks.typesafe.group_routing = false;
    render(<JevRouteChip messages={[]} visible />);
    fireEvent.click(screen.getByRole("button", { name: "Jev" }));
    expect(mocks.openSettings).toHaveBeenCalledTimes(1);
    expect(mocks.openSettings).toHaveBeenCalledWith("provider", PROVIDER_JEV_FOCUS);
    expect(mocks.openSettings).not.toHaveBeenCalledWith("automation");
  });

  it("opens the provider Jev config page when no key is configured", () => {
    mocks.typesafe.has_key = false;
    render(<JevRouteChip messages={[]} visible />);
    fireEvent.click(screen.getByRole("button", { name: "Jev" }));
    expect(mocks.openSettings).toHaveBeenCalledWith("provider", PROVIDER_JEV_FOCUS);
    expect(mocks.openSettings).not.toHaveBeenCalledWith("automation");
  });

  it("opens the provider Jev config page when Jev is ready too", () => {
    render(<JevRouteChip messages={[]} visible />);
    fireEvent.click(screen.getByRole("button", { name: "Jev" }));
    expect(mocks.openSettings).toHaveBeenCalledWith("provider", PROVIDER_JEV_FOCUS);
  });

  it("does not render the chip while typesafe is disabled", () => {
    mocks.typesafe.enabled = false;
    render(<JevRouteChip messages={[]} visible />);
    expect(screen.queryByRole("button", { name: "Jev" })).toBeNull();
  });
});
