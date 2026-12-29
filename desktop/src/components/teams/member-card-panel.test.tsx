/** @vitest-environment jsdom */
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useTranslation } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import { avatarSyncNoticeKey } from "./card-utils";
import { MemberCardPanel } from "./MemberCardPanel";
import {
  isCardVersionNotFound,
  isTeamApiError,
  isTeamForbidden,
  type AvatarSync,
  type TeamMember,
} from "./api";

const { studioFetchMock } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
}));

vi.mock("../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

const memberA: TeamMember = {
  team_id: "t1",
  member_id: "m1",
  member_kind: "agent",
  avatar_id: "av-1",
  user_id: "",
  role_key: "dev",
  role_name: "开发",
  mentor_user_id: "local-owner",
  co_mentors: [],
  card_version: 2,
  card: { prompt: "v2", tools: ["a"], skills: [], brains: [] },
  card_history: [
    {
      version: 1,
      card: { prompt: "v1", tools: [], skills: [], brains: [] },
      updated_by: "local-owner",
      updated_at: "2026-12-18T08:00:00+00:00",
    },
    {
      version: 2,
      card: { prompt: "v2", tools: ["a"], skills: [], brains: [] },
      updated_by: "local-owner",
      updated_at: "2026-12-18T09:00:00+00:00",
    },
  ],
};

const diffResponse = {
  from_version: 2,
  to_version: 1,
  changes: [{ field: "prompt", before: "v2", after: "v1" }],
};

type Call = [string, (RequestInit & { headers?: Record<string, string> })?];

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

function bodyOf(call: Call): Record<string, unknown> {
  return JSON.parse(String(call[1]?.body)) as Record<string, unknown>;
}

/** A promise the test resolves by hand, to control the order in which requests answer. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function dataRowsOf(table: HTMLElement): Array<Array<string | null>> {
  return within(table)
    .getAllByRole("row")
    .map((row) => within(row).queryAllByRole("cell").map((cell) => cell.textContent))
    .filter((cells) => cells.length > 0);
}

function historyRow(version: string): HTMLElement {
  const rows = within(screen.getByRole("list", { name: "版本历史" })).getAllByRole("listitem");
  const row = rows.find((candidate) => within(candidate).queryAllByText(version).length > 0);
  if (!row) throw new Error(`no history row for ${version}`);
  return row;
}

function editDraftAndPreview() {
  fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "v3" } });
  fireEvent.change(screen.getByLabelText("工具"), { target: { value: "a, b" } });
  fireEvent.click(screen.getByRole("button", { name: "预览改动" }));
}

/**
 * The view owns the sync notice text (plan 5.9); this harness mirrors that one line of
 * mapping so the panel test can observe the outcome passed through onMemberUpdated.
 */
function SyncNoticeHarness({
  member,
  onMemberUpdated,
  onError,
}: {
  member: TeamMember;
  onMemberUpdated: (member: TeamMember, sync?: AvatarSync) => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useTranslation("workspace");
  const [notice, setNotice] = useState("");
  return (
    <>
      <MemberCardPanel
        teamId="t1"
        member={member}
        canEdit={true}
        onMemberUpdated={(next, sync) => {
          onMemberUpdated(next, sync);
          setNotice(sync ? t(avatarSyncNoticeKey(sync)) : "");
        }}
        onError={onError}
      />
      <p>{notice}</p>
    </>
  );
}

describe("MemberCardPanel", () => {
  const onMemberUpdated = vi.fn();
  const onError = vi.fn();

  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    useAppStore.setState({ apiBase: "http://studio.test", apiToken: "tok" });
    onMemberUpdated.mockReset();
    onError.mockReset();
    studioFetchMock.mockReset();
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
      errJson(500, "Error", { detail: `unexpected ${init?.method ?? "GET"} ${path}` }),
    );
  });

  afterEach(() => {
    cleanup();
  });

  function panelElement(member: TeamMember = memberA, canEdit = true) {
    return (
      <MemberCardPanel
        teamId="t1"
        member={member}
        canEdit={canEdit}
        onMemberUpdated={onMemberUpdated}
        onError={onError}
      />
    );
  }

  function renderPanel(member: TeamMember = memberA, canEdit = true) {
    return render(panelElement(member, canEdit));
  }

  it("previewsDraftDiffWithoutSendingRequests", async () => {
    renderPanel();
    await screen.findByLabelText("提示词");
    editDraftAndPreview();
    expect(studioFetchMock).toHaveBeenCalledTimes(0);
    expect(screen.getByText("发布前差异")).toBeTruthy();
    expect(screen.getByText("发布后 v3")).toBeTruthy();
    expect(screen.getByText("当前 v2")).toBeTruthy();
    const table = screen.getByRole("table");
    expect(dataRowsOf(table)).toEqual([
      ["提示词", "v2", "v3"],
      ["工具", "a", "a, b"],
    ]);
    expect((screen.getByRole("button", { name: "发布新版本" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("publishesNewVersionWithPatchAndReportsAvatarSync", async () => {
    const avatarSync: AvatarSync = { status: "applied", avatar_id: "av-1", card_version: 3 };
    const publishedMember: TeamMember = {
      ...memberA,
      card_version: 3,
      card: { prompt: "v3", tools: ["a", "b"], skills: [], brains: [] },
    };
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/api/teams/t1/members/m1" && init?.method === "PATCH") {
        return okJson({ member: publishedMember, avatar_sync: avatarSync });
      }
      return errJson(500, "Error", { detail: "unexpected" });
    });
    renderPanel();
    await screen.findByLabelText("提示词");
    editDraftAndPreview();
    fireEvent.click(screen.getByRole("button", { name: "发布新版本" }));
    await waitFor(() => expect(onMemberUpdated).toHaveBeenCalledTimes(1));
    const calls = studioFetchMock.mock.calls as Call[];
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("/api/teams/t1/members/m1");
    expect(calls[0][1]?.method).toBe("PATCH");
    expect(bodyOf(calls[0])).toEqual({
      card: { prompt: "v3", tools: ["a", "b"], skills: [], brains: [] },
      actor: "local-owner",
    });
    expect(onMemberUpdated).toHaveBeenCalledTimes(1);
    expect(onMemberUpdated.mock.calls[0][0]).toEqual(publishedMember);
    expect(onMemberUpdated.mock.calls[0][1]).toEqual(avatarSync);
  });

  it("keepsPublishDisabledWithoutAChangedPreview", async () => {
    renderPanel();
    await screen.findByLabelText("提示词");
    const publish = () => screen.getByRole("button", { name: "发布新版本" }) as HTMLButtonElement;
    expect(publish().disabled).toBe(true);
    expect(screen.getByText("先预览改动，确认有差异后才能发布新版本。")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "v3" } });
    expect(publish().disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "预览改动" }));
    expect(publish().disabled).toBe(false);

    fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "v2" } });
    expect(publish().disabled).toBe(true);
    expect(screen.getByText("先预览改动，确认有差异后才能发布新版本。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "预览改动" }));
    expect(screen.getByText("内容没有变化，不会产生新版本。")).toBeTruthy();
    expect(publish().disabled).toBe(true);
    expect(studioFetchMock).toHaveBeenCalledTimes(0);
  });

  it("listsVersionHistoryNewestFirst", async () => {
    const member: TeamMember = {
      ...memberA,
      card_version: 3,
      card_history: [
        ...memberA.card_history,
        {
          version: 3,
          card: { prompt: "v3", tools: ["a"], skills: [], brains: [] },
          updated_by: "carol",
          updated_at: "2026-12-18T10:00:00+00:00",
        },
      ],
    };
    renderPanel(member);
    const history = screen.getByRole("list", { name: "版本历史" });
    // React renders the textarea's initial value as DOM text, so body.textContent carries a
    // stray "v2" before the history; the order claim is checked inside the history list itself.
    const text = history.textContent ?? "";
    const at = (needle: string) => {
      const index = text.indexOf(needle);
      expect(index).toBeGreaterThan(-1);
      return index;
    };
    expect(at("v3")).toBeLessThan(at("v2"));
    expect(at("v2")).toBeLessThan(at("v1"));
    const rows = within(history).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("v3")).toBeTruthy();
    expect(rows[0].textContent).toContain("当前版本");
    expect(rows[0].textContent).toContain("carol");
    expect(screen.getAllByRole("button", { name: "查看差异" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "回滚到此版本" })).toHaveLength(2);
    expect(within(rows[0]).queryByRole("button")).toBeNull();
  });

  it("loadsBackendDiffForHistoricalVersion", async () => {
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
      path === "/api/teams/t1/members/m1/card/diff?version=1" && !init?.method
        ? okJson(diffResponse)
        : errJson(500, "Error", { detail: "unexpected" }),
    );
    renderPanel();
    fireEvent.click(within(historyRow("v1")).getByRole("button", { name: "查看差异" }));
    await screen.findByText("目标 v1");
    const calls = studioFetchMock.mock.calls as Call[];
    expect(calls[0][0]).toBe("/api/teams/t1/members/m1/card/diff?version=1");
    expect(calls[0][1]?.method ?? "GET").toBe("GET");
    expect(calls[0][1]?.headers?.["x-agx-desktop-token"]).toBe("tok");
    expect(screen.getByText("当前 v2")).toBeTruthy();
    expect(screen.getByText("目标 v1")).toBeTruthy();
    const table = within(historyRow("v1")).getByRole("table");
    expect(dataRowsOf(table)).toEqual([["提示词", "v2", "v1"]]);
  });

  it("showsCardVersionNotFoundInHistoryDiffAndReportsError", async () => {
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
      path === "/api/teams/t1/members/m1/card/diff?version=1" && !init?.method
        ? errJson(404, "Not Found", { detail: "card_version_not_found" })
        : errJson(500, "Error", { detail: "unexpected" }),
    );
    renderPanel();
    fireEvent.click(within(historyRow("v1")).getByRole("button", { name: "查看差异" }));

    const row = historyRow("v1");
    expect(await within(row).findByText("该工牌版本不存在。")).toBeTruthy();
    expect(within(row).queryByRole("table")).toBeNull();
    // The panel hands the error to the view, which reloads the team detail.
    expect(onError).toHaveBeenCalledTimes(1);
    expect(isCardVersionNotFound(onError.mock.calls[0][0])).toBe(true);
  });

  it("rollsBackToVersionAfterConfirm", async () => {
    const avatarSync: AvatarSync = { status: "applied", avatar_id: "av-1", card_version: 3 };
    const rolledMember: TeamMember = {
      ...memberA,
      card_version: 3,
      card: { prompt: "v1", tools: [], skills: [], brains: [] },
    };
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith("/api/teams/t1/members/m1/card/diff?version=1")) return okJson(diffResponse);
      if (path === "/api/teams/t1/members/m1/card/rollback" && init?.method === "POST") {
        return okJson({ member: rolledMember, avatar_sync: avatarSync });
      }
      return errJson(500, "Error", { detail: "unexpected" });
    });
    renderPanel();
    fireEvent.click(within(historyRow("v1")).getByRole("button", { name: "回滚到此版本" }));
    const heading = await screen.findByRole("heading", { name: "回滚角色工牌" });
    const dialog = heading.parentElement?.parentElement as HTMLElement;
    expect(await within(dialog).findByText("当前 v2")).toBeTruthy();
    expect(within(dialog).getByText("目标 v1")).toBeTruthy();
    expect(dialog.textContent).toContain("回滚到 v1");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认回滚" }));
    await waitFor(() => expect(onMemberUpdated).toHaveBeenCalledTimes(1));
    const rollbackCall = (studioFetchMock.mock.calls as Call[]).find(
      (call) => call[0] === "/api/teams/t1/members/m1/card/rollback",
    ) as Call;
    expect(rollbackCall[1]?.method).toBe("POST");
    expect(bodyOf(rollbackCall)).toEqual({ version: 1, actor: "local-owner" });
    expect(onMemberUpdated.mock.calls[0][0]).toEqual(rolledMember);
    expect(onMemberUpdated.mock.calls[0][1]).toEqual(avatarSync);
    await waitFor(() => expect(screen.queryByRole("heading", { name: "回滚角色工牌" })).toBeNull());
  });

  it("ignoresStaleRollbackPreviewWhenTargetChanges", async () => {
    const cardV3 = { prompt: "v3", tools: ["c"], skills: [], brains: [] };
    const member: TeamMember = {
      ...memberA,
      card_version: 3,
      card: cardV3,
      card_history: [
        ...memberA.card_history,
        { version: 3, card: cardV3, updated_by: "local-owner", updated_at: "2026-12-18T10:00:00+00:00" },
      ],
    };
    const diffOfV1 = {
      from_version: 3,
      to_version: 1,
      changes: [{ field: "prompt", before: "v3", after: "v1" }],
    };
    const diffOfV2 = {
      from_version: 3,
      to_version: 2,
      changes: [{ field: "tools", before: ["c"], after: ["a"] }],
    };
    const staleResponse = okJson(diffOfV1);
    const staleBodyRead = vi.spyOn(staleResponse, "json");
    const staleRequest = deferred<typeof staleResponse>();
    const currentRequest = deferred<typeof staleResponse>();
    studioFetchMock.mockImplementation(async (path: string) => {
      if (path === "/api/teams/t1/members/m1/card/diff?version=1") return staleRequest.promise;
      if (path === "/api/teams/t1/members/m1/card/diff?version=2") return currentRequest.promise;
      return errJson(500, "Error", { detail: "unexpected" });
    });
    const rollbackDialog = () =>
      screen.getByRole("heading", { name: "回滚角色工牌" }).parentElement?.parentElement as HTMLElement;
    renderPanel(member);

    // Open v1, then close it and open v2 while the first preview request is still in flight.
    fireEvent.click(within(historyRow("v1")).getByRole("button", { name: "回滚到此版本" }));
    expect(rollbackDialog().textContent).toContain("回滚到 v1");
    fireEvent.click(within(rollbackDialog()).getByRole("button", { name: "取消" }));
    fireEvent.click(within(historyRow("v2")).getByRole("button", { name: "回滚到此版本" }));
    expect(rollbackDialog().textContent).toContain("回滚到 v2");

    await act(async () => {
      currentRequest.resolve(okJson(diffOfV2));
    });
    expect(within(rollbackDialog()).getByText("目标 v2")).toBeTruthy();
    expect(dataRowsOf(within(rollbackDialog()).getByRole("table"))).toEqual([["工具", "c", "a"]]);

    // The v1 request answers last; its diff belongs to the version the user is no longer rolling back to.
    await act(async () => {
      staleRequest.resolve(staleResponse);
    });
    expect(staleBodyRead).toHaveBeenCalledTimes(1);
    expect(rollbackDialog().textContent).toContain("回滚到 v2");
    expect(within(rollbackDialog()).queryByText("目标 v1")).toBeNull();
    expect(within(rollbackDialog()).getByText("目标 v2")).toBeTruthy();
    expect(dataRowsOf(within(rollbackDialog()).getByRole("table"))).toEqual([["工具", "c", "a"]]);
    expect((within(rollbackDialog()).getByRole("button", { name: "确认回滚" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("showsAvatarSyncOutcomeAfterPublish", async () => {
    const outcomes: Array<[AvatarSync["status"], string]> = [
      ["avatar_not_found", "工牌已保存为新版本，但没有找到对应的数字专家，未同步。"],
      ["disabled", "工牌已保存为新版本；同步到数字专家的开关已关闭，未同步。"],
      ["applied", "工牌已保存为新版本，并已同步到对应数字专家。"],
    ];
    for (const [status, expected] of outcomes) {
      cleanup();
      const avatarSync: AvatarSync = { status, avatar_id: "av-1", card_version: 3 };
      studioFetchMock.mockReset();
      studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
        path === "/api/teams/t1/members/m1" && init?.method === "PATCH"
          ? okJson({
              member: {
                ...memberA,
                card_version: 3,
                card: { prompt: "v3", tools: ["a", "b"], skills: [], brains: [] },
              },
              avatar_sync: avatarSync,
            })
          : errJson(500, "Error", { detail: "unexpected" }),
      );
      render(<SyncNoticeHarness member={memberA} onMemberUpdated={onMemberUpdated} onError={onError} />);
      await screen.findByLabelText("提示词");
      editDraftAndPreview();
      fireEvent.click(screen.getByRole("button", { name: "发布新版本" }));
      expect(await screen.findByText(expected)).toBeTruthy();
      expect(onMemberUpdated.mock.calls.at(-1)?.[1]).toEqual(avatarSync);
    }
  });

  it("surfacesAvatarSyncFailureWithoutPublishing", async () => {
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
      path === "/api/teams/t1/members/m1" && init?.method === "PATCH"
        ? errJson(500, "Internal Server Error", { detail: "avatar_sync_failed" })
        : errJson(500, "Error", { detail: "unexpected" }),
    );
    renderPanel();
    await screen.findByLabelText("提示词");
    editDraftAndPreview();
    fireEvent.click(screen.getByRole("button", { name: "发布新版本" }));
    expect(await screen.findByText("同步到数字专家失败，本次没有发布新版本。")).toBeTruthy();
    expect(onMemberUpdated).toHaveBeenCalledTimes(0);
    expect(onError).toHaveBeenCalledTimes(1);
    const reported = onError.mock.calls[0][0];
    expect(isTeamApiError(reported) && reported.status === 500 && reported.detail === "avatar_sync_failed").toBe(true);
  });

  it("publishesWithSyncToAvatarOnlyWhenCheckboxChecked", async () => {
    const avatarSync: AvatarSync = { status: "applied", avatar_id: "av-1", card_version: 3 };
    const publishedMember: TeamMember = {
      ...memberA,
      card_version: 3,
      card: { prompt: "v3", tools: ["a", "b"], skills: [], brains: [] },
    };
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/api/teams/t1/members/m1" && init?.method === "PATCH") {
        return okJson({ member: publishedMember, avatar_sync: avatarSync });
      }
      return errJson(500, "Error", { detail: "unexpected" });
    });
    renderPanel();
    await screen.findByLabelText("提示词");
    const checkbox = screen.getByLabelText("同时更新基础分身（对所有项目和单聊生效）") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(screen.getByText("不勾选时仅在当前项目生效")).toBeTruthy();
    editDraftAndPreview();
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "发布新版本" }));
    await waitFor(() => expect(onMemberUpdated).toHaveBeenCalledTimes(1));
    const calls = studioFetchMock.mock.calls as Call[];
    expect(calls).toHaveLength(1);
    expect(bodyOf(calls[0])).toEqual({
      card: { prompt: "v3", tools: ["a", "b"], skills: [], brains: [] },
      sync_to_avatar: true,
      actor: "local-owner",
    });
  });

  it("rollsBackWithSyncToAvatarWhenCheckboxChecked", async () => {
    const avatarSync: AvatarSync = { status: "applied", avatar_id: "av-1", card_version: 3 };
    const rolledMember: TeamMember = {
      ...memberA,
      card_version: 3,
      card: { prompt: "v1", tools: [], skills: [], brains: [] },
    };
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith("/api/teams/t1/members/m1/card/diff?version=1")) return okJson(diffResponse);
      if (path === "/api/teams/t1/members/m1/card/rollback" && init?.method === "POST") {
        return okJson({ member: rolledMember, avatar_sync: avatarSync });
      }
      return errJson(500, "Error", { detail: "unexpected" });
    });
    renderPanel();
    await screen.findByLabelText("提示词");
    fireEvent.click(screen.getByLabelText("同时更新基础分身（对所有项目和单聊生效）"));
    fireEvent.click(within(historyRow("v1")).getByRole("button", { name: "回滚到此版本" }));
    const heading = await screen.findByRole("heading", { name: "回滚角色工牌" });
    const dialog = heading.parentElement?.parentElement as HTMLElement;
    fireEvent.click(within(dialog).getByRole("button", { name: "确认回滚" }));
    await waitFor(() => expect(onMemberUpdated).toHaveBeenCalledTimes(1));
    const rollbackCall = (studioFetchMock.mock.calls as Call[]).find(
      (call) => call[0] === "/api/teams/t1/members/m1/card/rollback",
    ) as Call;
    expect(bodyOf(rollbackCall)).toEqual({
      version: 1,
      sync_to_avatar: true,
      actor: "local-owner",
    });
  });

  it("rendersReadOnlyCardWhenNotMentor", async () => {
    renderPanel(memberA, false);
    const prompt = (await screen.findByLabelText("提示词")) as HTMLTextAreaElement;
    expect(prompt.disabled).toBe(true);
    for (const name of ["工具", "技能", "知识库"]) {
      expect((screen.getByLabelText(name) as HTMLInputElement).disabled).toBe(true);
    }
    expect(screen.getByText("当前操作者不是该成员的导师，角色工牌为只读。")).toBeTruthy();
    for (const name of ["预览改动", "发布新版本", "查看差异", "回滚到此版本"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("showsForbiddenAndReportsErrorOn403", async () => {
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
      path === "/api/teams/t1/members/m1" && init?.method === "PATCH"
        ? errJson(403, "Forbidden", { detail: "mentor_permission_denied" })
        : errJson(500, "Error", { detail: "unexpected" }),
    );
    renderPanel();
    await screen.findByLabelText("提示词");
    editDraftAndPreview();
    fireEvent.click(screen.getByRole("button", { name: "发布新版本" }));
    expect(await screen.findByText("当前操作者没有权限执行此操作（需要团队创建者或导师身份）。")).toBeTruthy();
    expect((screen.getByLabelText("提示词") as HTMLTextAreaElement).value).toBe("v3");
    expect(onMemberUpdated).toHaveBeenCalledTimes(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(isTeamForbidden(onError.mock.calls[0][0])).toBe(true);
  });

  it("hidesDraftPreviewWhenPanelBecomesReadOnly", async () => {
    const { rerender } = renderPanel();
    await screen.findByLabelText("提示词");
    editDraftAndPreview();
    expect(screen.getByText("发布前差异")).toBeTruthy();

    // The view switches the panel to read-only (for example after a 403) while a draft is unsaved.
    rerender(panelElement(memberA, false));

    expect(screen.queryByText("发布前差异")).toBeNull();
    expect(screen.queryByText("发布后 v3")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("当前操作者不是该成员的导师，角色工牌为只读。")).toBeTruthy();
  });
});
