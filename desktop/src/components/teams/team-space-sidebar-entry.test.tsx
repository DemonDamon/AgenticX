/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import { AvatarSidebar } from "../AvatarSidebar";
import { TeamApiError } from "./api";

const { listTeamsMock, teamSpaceFlags } = vi.hoisted(() => ({
  listTeamsMock: vi.fn(),
  // Mutable holder so a single test can switch the entry flag off and restore it afterwards.
  teamSpaceFlags: { TEAM_SPACE_ENTRY_ENABLED: true },
}));

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  listTeams: (...args: unknown[]) => listTeamsMock(...args),
}));

vi.mock("./team-space-flags", () => teamSpaceFlags);

vi.mock("../../hooks/usePaneNavigation", () => ({
  usePaneNavigation: () => ({
    openMetaOrAvatarPane: () => undefined,
    newMetaTask: () => undefined,
  }),
}));

vi.mock("../sidebar/SidebarSessionHistory", () => ({
  SidebarSessionHistory: () => null,
}));

vi.mock("../SidebarAccountBar", () => ({
  SidebarAccountBar: () => null,
}));

vi.mock("../AvatarSettingsPanel", () => ({
  AvatarSettingsPanel: () => null,
}));

vi.mock("../TopbarLeftControls", () => ({
  TopbarLeftControls: () => null,
}));

vi.mock("../quick-compose/SidebarCreateButton", () => ({
  SidebarCreateButton: () => null,
}));

function renderSidebar() {
  return render(<AvatarSidebar onToggleSidebar={() => undefined} />);
}

describe("team space sidebar entry", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    teamSpaceFlags.TEAM_SPACE_ENTRY_ENABLED = true;
    useAppStore.setState({ mainView: "chat" });
    Object.defineProperty(window, "agenticxDesktop", {
      configurable: true,
      value: {
        listAvatars: async () => ({ ok: true, avatars: [] }),
        listGroups: async () => ({ ok: true, groups: [] }),
      },
    });
    listTeamsMock.mockReset();
    listTeamsMock.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it("sidebarShowsTeamsEntryWhenTeamApiIsAvailable", async () => {
    listTeamsMock.mockResolvedValue([]);
    renderSidebar();
    const button = await screen.findByRole("button", { name: "团队空间" });
    expect(button.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button);
    expect(useAppStore.getState().mainView).toBe("teams");
    for (const name of ["数字专家", "项目协作", "定时任务", "Wiki", "插件市场"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "专家群聊" })).toBeNull();
  });

  it("sidebarGreysOutTeamsEntryWhenTeamApiIsMissing", async () => {
    listTeamsMock.mockRejectedValue(new TeamApiError(404, "Not Found"));
    renderSidebar();
    const button = await screen.findByRole("button", { name: "团队空间" });
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    expect(button.getAttribute("title")).toBe(
      "团队空间不可用：Studio 没有提供团队接口（团队空间开关 AGX_TEAM_SPACE 已关闭，或当前 Studio 版本不包含团队接口）。",
    );
    fireEvent.click(button);
    expect(useAppStore.getState().mainView).toBe("chat");
  });

  it("sidebarHidesTeamsEntryWhenEntryFlagIsOff", async () => {
    teamSpaceFlags.TEAM_SPACE_ENTRY_ENABLED = false;
    listTeamsMock.mockClear();
    renderSidebar();
    await screen.findByRole("button", { name: "数字专家" });
    expect(screen.queryByRole("button", { name: "团队空间" })).toBeNull();
    expect(listTeamsMock).toHaveBeenCalledTimes(0);
  });

  it("wiresTeamsMainViewIntoStoreAndApp", () => {
    // jsdom's global URL class is not Node's, so fs rejects URL objects built here; use plain paths.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const storeSource = readFileSync(path.join(here, "../../store.ts"), "utf8");
    const appSource = readFileSync(path.join(here, "../../App.tsx"), "utf8");
    const collabAt = storeSource.indexOf('  | "collab"');
    const teamsAt = storeSource.indexOf('  | "teams"');
    const automationAt = storeSource.indexOf('  | "automation"');
    expect(collabAt).toBeGreaterThan(-1);
    expect(teamsAt).toBeGreaterThan(collabAt);
    expect(automationAt).toBeGreaterThan(teamsAt);

    expect(appSource).toContain('import { TeamSpaceView } from "./components/teams/TeamSpaceView";');
    expect(appSource).toContain(
      'import { TEAM_SPACE_ENTRY_ENABLED } from "./components/teams/team-space-flags";',
    );
    expect(appSource).toContain('{mainView === "teams" && TEAM_SPACE_ENTRY_ENABLED ? <TeamSpaceView /> : null}');
    expect(appSource).toContain('{mainView === "automation" ? <AutomationView /> : null}');
  });

  it("sidebarKeepsExistingNavEntriesInOrder", async () => {
    renderSidebar();
    await screen.findByRole("button", { name: "团队空间" });
    const labels = Array.from(document.querySelectorAll("nav button")).map(
      (button) => button.textContent?.trim() ?? "",
    );
    expect(labels).toEqual(["新建任务", "数字专家", "项目协作", "团队空间", "定时任务", "Wiki", "插件市场"]);
    expect(labels).not.toContain("专家群聊");
  });
});
