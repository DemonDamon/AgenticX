/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import type { GroupChat } from "../../store";
import { useAppStore } from "../../store";
import type { Team } from "./api";
import { LegacyGroupsDrawer, type LegacyGroupsDrawerProps } from "./LegacyGroupsDrawer";

const { studioFetchMock } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
}));

vi.mock("../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

const teamT1: Team = {
  id: "t1",
  scope: "local",
  name: "研发交付项目",
  description: "核心版本研发与发布",
  norms: "先写测试再写代码",
  repo_bindings: [],
  cloud_env: {},
  created_by: "local-owner",
  created_at: "2026-12-20T08:00:00+00:00",
  updated_at: "2026-12-20T08:00:00+00:00",
  group_id: "g-main",
};

const legacyGroup: GroupChat = {
  id: "old-1",
  name: "旧群聊一",
  avatarIds: ["av-dev", "av-designer"],
  routing: "smart",
};

const promotedTeam: Team = {
  ...teamT1,
  id: "t-promoted",
  name: "旧群聊一",
  group_id: "old-1",
};

type Call = [string, (RequestInit & { headers?: Record<string, string> })?];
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

function errJson(status: number, detail: string) {
  return {
    ok: false,
    status,
    statusText: detail,
    json: async () => ({ detail }),
    text: async () => JSON.stringify({ detail }),
  };
}

function callsTo(method: string, path: string): Call[] {
  return (studioFetchMock.mock.calls as Call[]).filter(
    (call) => call[0] === path && (call[1]?.method ?? "GET") === method,
  );
}

function baseProps(overrides: Partial<LegacyGroupsDrawerProps> = {}): LegacyGroupsDrawerProps {
  return {
    groups: [legacyGroup],
    teams: [teamT1],
    onOpenGroup: vi.fn(),
    onAdopted: vi.fn(async () => undefined),
    onPromoted: vi.fn(async () => undefined),
    onNotice: vi.fn(),
    ...overrides,
  };
}

function expandDrawer() {
  fireEvent.click(screen.getByRole("button", { name: /未归属的历史群聊（1）/ }));
}

describe("LegacyGroupsDrawer", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    routes.clear();
    studioFetchMock.mockReset();
    useAppStore.setState({ apiBase: "http://studio.test", apiToken: "tok", avatars: [] });
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const handler = routes.get(`${method} ${path}`);
      if (handler) return handler(init);
      return errJson(500, `unexpected ${method} ${path}`);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("returnsNullWhenGroupListIsEmpty", () => {
    const { container } = render(<LegacyGroupsDrawer {...baseProps({ groups: [] })} />);
    expect(container.firstChild).toBeNull();
  });

  it("isCollapsedByDefaultAndHidesLegacyRows", () => {
    render(<LegacyGroupsDrawer {...baseProps()} />);

    const toggle = screen.getByRole("button", { name: /未归属的历史群聊（1）/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("旧群聊一")).toBeNull();
    expect(
      screen.queryByText("这些群聊建于项目空间之前。你可以一键把它们归入已有项目，或直接升级为独立个人项目。"),
    ).toBeNull();
  });

  it("expandsAndOpensLegacyGroup", () => {
    const props = baseProps();
    render(<LegacyGroupsDrawer {...props} />);

    expandDrawer();

    expect(screen.getByRole("button", { name: /未归属的历史群聊（1）/ }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(
      screen.getByText("这些群聊建于项目空间之前。你可以一键把它们归入已有项目，或直接升级为独立个人项目。"),
    ).toBeTruthy();
    expect(screen.getByText("旧群聊一")).toBeTruthy();
    expect(screen.getByText("2 位成员")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "打开群聊" }));

    expect(props.onOpenGroup).toHaveBeenCalledWith(legacyGroup);
  });

  it("adoptsGroupIntoSelectedTeamAndCallsOnAdopted", async () => {
    route("POST", "/api/teams/t1/groups/adopt", () =>
      okJson({
        group: {
          id: "old-1",
          name: "旧群聊一",
          avatar_ids: ["av-dev", "av-designer"],
          routing: "smart",
          team_id: "t1",
          group_kind: "sub",
        },
      }),
    );
    const props = baseProps();
    render(<LegacyGroupsDrawer {...props} />);
    expandDrawer();

    const adoptButton = screen.getByRole("button", { name: "归入" });
    expect((adoptButton as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("归入项目…"), { target: { value: "t1" } });
    expect((adoptButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(adoptButton);

    await waitFor(() => {
      expect(props.onAdopted).toHaveBeenCalledWith("old-1", "t1");
    });

    const postCalls = callsTo("POST", "/api/teams/t1/groups/adopt");
    expect(postCalls).toHaveLength(1);
    expect(JSON.parse(String(postCalls[0][1]?.body))).toEqual({
      group_id: "old-1",
      actor: "local-owner",
    });
    expect(props.onNotice).toHaveBeenCalledWith({
      kind: "ok",
      text: "已将「旧群聊一」归入项目「研发交付项目」",
    });
  });

  it("promotesGroupToTeamAndCallsOnPromoted", async () => {
    route("POST", "/api/teams/from-group", () =>
      okJson({
        team: promotedTeam,
        group: {
          id: "old-1",
          name: "旧群聊一",
          avatar_ids: ["av-dev", "av-designer"],
          routing: "smart",
          team_id: "t-promoted",
          group_kind: "main",
        },
      }),
    );
    const props = baseProps();
    render(<LegacyGroupsDrawer {...props} />);
    expandDrawer();

    fireEvent.click(screen.getByRole("button", { name: "升级为项目" }));

    await waitFor(() => {
      expect(props.onPromoted).toHaveBeenCalledWith(promotedTeam);
    });

    const postCalls = callsTo("POST", "/api/teams/from-group");
    expect(postCalls).toHaveLength(1);
    expect(JSON.parse(String(postCalls[0][1]?.body))).toEqual({
      group_id: "old-1",
      actor: "local-owner",
    });
    expect(props.onNotice).toHaveBeenCalledWith({
      kind: "ok",
      text: "已将「旧群聊一」升级为个人项目",
    });
  });
});
