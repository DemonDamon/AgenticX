/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function renderSidebar() {
  return render(<AvatarSidebar onToggleSidebar={() => undefined} />);
}

describe("team space sidebar entry", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    const memoryStorage = createMemoryStorage();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: memoryStorage,
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage,
    });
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
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    const button = await screen.findByRole("button", { name: "项目空间" });
    expect(button.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button);
    expect(useAppStore.getState().mainView).toBe("teams");
    expect(screen.queryByRole("button", { name: "项目协作" })).toBeNull();
    for (const name of ["数字专家", "定时任务", "Wiki", "插件市场"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "专家群聊" })).toBeNull();
  });

  it("keeps shared teams and projects reachable without local Studio teams", async () => {
    listTeamsMock.mockRejectedValue(new TeamApiError(404, "Not Found"));
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    const button = await screen.findByRole("button", { name: "项目空间" });
    expect(button.getAttribute("aria-disabled")).toBeNull();
    expect(listTeamsMock).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(useAppStore.getState().mainView).toBe("teams");
  });

  it("sidebarHidesTeamsEntryWhenEntryFlagIsOff", async () => {
    teamSpaceFlags.TEAM_SPACE_ENTRY_ENABLED = false;
    listTeamsMock.mockClear();
    renderSidebar();
    await screen.findByRole("button", { name: "数字专家" });
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    expect(screen.queryByRole("button", { name: "项目空间" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "项目协作" }));
    expect(useAppStore.getState().mainView).toBe("collab");
    expect(screen.getByRole("button", { name: "Wiki" })).toBeTruthy();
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

  it("sidebarKeepsCoreNavInSingleColumnAndTucksSecondaryUnderMore", async () => {
    renderSidebar();
    await screen.findByRole("button", { name: "数字专家" });
    const primaryLabels = Array.from(document.querySelectorAll("nav button[data-nav-entry]")).map(
      (button) => button.textContent?.trim() ?? "",
    );
    expect(primaryLabels).toEqual(["新建任务", "数字专家", "项目空间", "定时任务", "插件市场"]);

    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    const expandedLabels = Array.from(document.querySelectorAll("nav button[data-nav-entry]")).map(
      (button) => button.textContent?.trim() ?? "",
    );
    expect(expandedLabels).toEqual([
      "新建任务",
      "数字专家",
      "项目空间",
      "定时任务",
      "插件市场",
      "Wiki",
    ]);
    expect(expandedLabels).not.toContain("专家群聊");
  });

  it("drops legacy team pins without duplicating teams or breaking Wiki pinning", async () => {
    localStorage.setItem("agx-sidebar-pinned-nav-v1", '["teams"]');
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    const pinTeams = document.querySelector<HTMLButtonElement>('button[data-nav-pin="teams"]');
    const pinWiki = document.querySelector<HTMLButtonElement>('button[data-nav-pin="wiki"]');
    expect(pinTeams).toBeNull();
    expect(pinWiki).toBeTruthy();

    expect(screen.getAllByRole("button", { name: "项目空间" })).toHaveLength(1);
    expect(localStorage.getItem("agx-sidebar-pinned-nav-v1")).toBe("[]");
    // More still exists because Wiki remains tucked.
    expect(document.querySelector("button[data-nav-more]")).toBeTruthy();

    fireEvent.click(pinWiki!);
    // When all secondary entries are pinned, the empty More row disappears.
    expect(document.querySelector("button[data-nav-more]")).toBeNull();
    expect(localStorage.getItem("agx-sidebar-pinned-nav-v1")).toBe('["wiki"]');
  });
});
