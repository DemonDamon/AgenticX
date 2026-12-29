/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import { TeamSpaceView } from "./TeamSpaceView";
import type { Team } from "./api";

const { studioFetchMock, flowFlags } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
  flowFlags: { FLOW_CANVAS_ENTRY_ENABLED: true },
}));

vi.mock("./flows/flow-flags", () => flowFlags);

vi.mock("../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...(args as [])),
}));

const teamA: Team = {
  id: "t1",
  scope: "local",
  name: "研发组",
  description: "负责交付",
  norms: "先写测试",
  repo_bindings: [],
  cloud_env: {},
  created_by: "local-owner",
  created_at: "2026-12-18T08:00:00+00:00",
  updated_at: "2026-12-18T08:00:00+00:00",
};

type Handler = (init?: RequestInit) => unknown;
const routes = new Map<string, Handler>();

function route(method: string, path: string, handler: Handler) {
  routes.set(`${method} ${path}`, handler);
}

function okJson(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function errJson(status: number, statusText: string, body: unknown) {
  return {
    ok: false,
    status,
    statusText,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe("TeamSpaceView pending open intent", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    const preferences = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => preferences.get(key) ?? null,
      setItem: (key: string, value: string) => preferences.set(key, value),
      removeItem: (key: string) => preferences.delete(key),
    });
    useAppStore.setState({
      apiBase: "http://studio.test",
      apiToken: "tok",
      avatars: [],
      panes: [],
      activePaneId: "",
      pendingTeamOpen: null,
      projectShellChatActive: false,
      mainView: "teams",
    });
    flowFlags.FLOW_CANVAS_ENTRY_ENABLED = true;
    routes.clear();
    route("GET", "/api/teams", () => okJson({ teams: [teamA] }));
    route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [] }));
    route("GET", "/api/teams/t1/groups", () => okJson({ groups: [] }));
    const overviewBody = {
      team_id: "t1",
      stats: {},
      tasks: [],
      groups: [],
      artifacts: [],
      running: [],
      member_previews: [],
    };
    route("GET", "/api/teams/t1/overview?limit=30", () => okJson(overviewBody));
    route("GET", "/api/teams/t1/overview?limit=100", () => okJson(overviewBody));
    route("POST", "/api/teams/t1/assistant/session", () =>
      okJson({ ok: true, session_id: "sess-pm-1", assistant_name: "团队助理", created: false }),
    );
    route("GET", "/api/flows?team_id=t1", () => okJson({ flows: [] }));
    route("GET", "/api/flows/runs?team_id=t1", () => okJson({ runs: [] }));
    studioFetchMock.mockReset();
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const handler = routes.get(`${init?.method ?? "GET"} ${path}`);
      return handler ? handler(init) : errJson(500, "Error", { detail: `unexpected ${path}` });
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("lands the assistant shortcut in the project-shell chat slot", async () => {
    useAppStore.setState({
      pendingTeamOpen: {
        team_id: "t1",
        tab: "dialogue",
        auto_open_assistant: true,
        nonce: 1,
      },
    });
    render(<TeamSpaceView />);
    expect(await screen.findByTestId("project-shell-chat-slot")).toBeTruthy();
    await waitFor(() => expect(useAppStore.getState().projectShellChatActive).toBe(true));
  });

  it("lands the tasks shortcut on the workbench tasks tab and re-applies on the next nonce", async () => {
    render(<TeamSpaceView />);
    await act(async () => {
      useAppStore.getState().openTeamSpace("t1", "dialogue", { autoOpenAssistant: true });
    });
    expect(await screen.findByTestId("project-shell-chat-slot")).toBeTruthy();

    await act(async () => {
      useAppStore.getState().openTeamSpace("t1", "tasks");
    });
    const tasksTab = await screen.findByRole("button", { name: "任务总览" });
    await waitFor(() => expect(tasksTab.getAttribute("aria-pressed")).toBe("true"));
    expect(screen.queryByTestId("project-shell-chat-slot")).toBeNull();
  });
});
