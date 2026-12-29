/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { ProjectOnboardingCard } from "./ProjectOnboardingCard";

const getTeamMock = vi.hoisted(() => vi.fn());
const updateTeamMock = vi.hoisted(() => vi.fn());

vi.mock("../teams/api", () => ({
  getTeam: (...args: unknown[]) => getTeamMock(...args),
  updateTeam: (...args: unknown[]) => updateTeamMock(...args),
}));

describe("ProjectOnboardingCard", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    getTeamMock.mockReset();
    updateTeamMock.mockReset();
    getTeamMock.mockResolvedValue({
      team: {
        id: "team1",
        name: "test",
        repo_bindings: [{ path: "/existing/repo", kind: "local" }],
      },
      members: [],
    });
    updateTeamMock.mockResolvedValue({ id: "team1", name: "test" });
    vi.stubGlobal("agenticxDesktop", {
      chooseDirectory: vi.fn(async () => ({ ok: true, path: "/tmp/my-repo" })),
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders bind-repo action, hint, and skip button", () => {
    render(
      <ProjectOnboardingCard teamId="team1" teamName="test" apiToken="tok-1" />,
    );
    expect(screen.getByRole("button", { name: /关联代码仓库/ })).toBeTruthy();
    expect(screen.getByText(/有别的想法/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "跳过" })).toBeTruthy();
  });

  it("binds chosen directory via updateTeam (deduped) and fires onBoundRepo", async () => {
    const onBoundRepo = vi.fn();
    render(
      <ProjectOnboardingCard
        teamId="team1"
        teamName="test"
        apiToken="tok-1"
        onBoundRepo={onBoundRepo}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /关联代码仓库/ }));

    await waitFor(() => expect(onBoundRepo).toHaveBeenCalledWith("/tmp/my-repo"));
    expect(window.agenticxDesktop.chooseDirectory).toHaveBeenCalledTimes(1);
    expect(getTeamMock).toHaveBeenCalledWith("tok-1", "team1");
    expect(updateTeamMock).toHaveBeenCalledWith("tok-1", "team1", {
      repo_bindings: [
        { path: "/existing/repo", kind: "local" },
        { path: "/tmp/my-repo", kind: "local" },
      ],
    });
    expect(await screen.findByText(/已关联目录/)).toBeTruthy();
    expect(screen.getByText(/\/tmp\/my-repo/)).toBeTruthy();
  });

  it("hides card and fires onDismiss when skip is clicked", async () => {
    const onDismiss = vi.fn();
    render(
      <ProjectOnboardingCard
        teamId="team1"
        teamName="test"
        apiToken="tok-1"
        onDismiss={onDismiss}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "跳过" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /关联代码仓库/ })).toBeNull();
    });
  });
});
