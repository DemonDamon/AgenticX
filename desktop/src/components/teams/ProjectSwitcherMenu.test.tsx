/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import type { Team } from "./api";
import { ProjectSwitcherMenu } from "./ProjectSwitcherMenu";

function makeTeam(id: string, name: string): Team {
  return {
    id,
    scope: "local",
    name,
    description: "",
    norms: "",
    repo_bindings: [],
    cloud_env: {},
    created_by: "local-owner",
    created_at: "2026-12-20T08:00:00+00:00",
    updated_at: "2026-12-20T08:00:00+00:00",
  };
}

const teamA = makeTeam("t1", "研发交付项目");
const teamB = makeTeam("t2", "市场增长项目");

describe("ProjectSwitcherMenu", () => {
  const onSelectTeam = vi.fn();
  const onOpenSettings = vi.fn();

  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    onSelectTeam.mockReset();
    onOpenSettings.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  function renderMenu() {
    return render(
      <ProjectSwitcherMenu
        currentTeam={teamA}
        teams={[teamA, teamB]}
        onSelectTeam={onSelectTeam}
        onOpenSettings={onOpenSettings}
      />,
    );
  }

  it("shows current project avatar and name on trigger", () => {
    renderMenu();
    const trigger = screen.getByRole("button", { name: /研发交付项目/ });
    expect(trigger).toBeTruthy();
    const img = trigger.querySelector("img");
    expect(img).toBeTruthy();
    expect(img?.getAttribute("alt")).toBe("研发交付项目");
    // Menu closed initially: other project and settings entry not visible.
    expect(screen.queryByText("市场增长项目")).toBeNull();
    expect(screen.queryByText("项目配置")).toBeNull();
  });

  it("lists all projects when expanded and selects another project", () => {
    renderMenu();
    fireEvent.click(screen.getByRole("button", { name: /研发交付项目/ }));

    expect(screen.getAllByText("研发交付项目").length).toBeGreaterThan(0);
    expect(screen.getByText("市场增长项目")).toBeTruthy();
    expect(screen.getByText("项目配置")).toBeTruthy();

    fireEvent.click(screen.getByText("市场增长项目"));
    expect(onSelectTeam).toHaveBeenCalledTimes(1);
    expect(onSelectTeam).toHaveBeenCalledWith("t2");
    // Menu closes after selection.
    expect(screen.queryByText("市场增长项目")).toBeNull();
  });

  it("triggers onOpenSettings from bottom settings row and closes", () => {
    renderMenu();
    fireEvent.click(screen.getByRole("button", { name: /研发交付项目/ }));
    fireEvent.click(screen.getByText("项目配置"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("项目配置")).toBeNull();
  });

  it("closes on Escape", () => {
    renderMenu();
    fireEvent.click(screen.getByRole("button", { name: /研发交付项目/ }));
    expect(screen.getByText("市场增长项目")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("市场增长项目")).toBeNull();
  });
});
