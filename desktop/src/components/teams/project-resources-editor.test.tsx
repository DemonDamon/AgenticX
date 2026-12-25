/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import { useAppStore } from "../../store";
import type { Team } from "./api";
import { ProjectResourcesEditor } from "./ProjectResourcesEditor";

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
  repo_bindings: [{ path: "/workspace/app", kind: "git" }],
  cloud_env: { region: "cn-north", image: "python:3.12" },
  created_by: "local-owner",
  created_at: "2026-12-20T08:00:00+00:00",
  updated_at: "2026-12-20T08:00:00+00:00",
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

function errJson(status: number, detail: string) {
  return {
    ok: false,
    status,
    statusText: detail,
    json: async () => ({ detail }),
    text: async () => JSON.stringify({ detail }),
  };
}

function bodyOf(call: Call): Record<string, unknown> {
  return JSON.parse(String(call[1]?.body)) as Record<string, unknown>;
}

function patchCalls(): Call[] {
  return (studioFetchMock.mock.calls as Call[]).filter(
    (call) => call[0] === "/api/teams/t1" && call[1]?.method === "PATCH",
  );
}

function repoRow(path: string): HTMLElement {
  const item = screen.getByText(path).closest("li") as HTMLElement;
  expect(item).toBeTruthy();
  return item;
}

describe("ProjectResourcesEditor", () => {
  const onUpdated = vi.fn();
  const onNotice = vi.fn();

  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    useAppStore.setState({ apiBase: "http://studio.test", apiToken: "tok" });
    onUpdated.mockReset();
    onNotice.mockReset();
    studioFetchMock.mockReset();
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
      errJson(500, `unexpected ${init?.method ?? "GET"} ${path}`),
    );
  });

  afterEach(() => {
    cleanup();
  });

  function renderEditor(team: Team = teamT1, canEdit = true) {
    return render(
      <ProjectResourcesEditor team={team} canEdit={canEdit} onUpdated={onUpdated} onNotice={onNotice} />,
    );
  }

  it("rendersNormsReposAndCloudEnvDraftsFromTeam", () => {
    renderEditor();

    const norms = screen.getByLabelText("团队规范") as HTMLTextAreaElement;
    expect(norms.value).toBe("先写测试再写代码");
    expect(
      screen.getByText("保存后会注入该项目的 Agent Flow 执行上下文，仅对本项目生效。"),
    ).toBeTruthy();
    expect(screen.getByText("代码仓库与工作目录")).toBeTruthy();
    const row = repoRow("/workspace/app");
    expect(within(row).getByText("Git 仓库")).toBeTruthy();
    expect(within(row).getByRole("button", { name: "移除" })).toBeTruthy();

    expect(screen.getByText("云端运行环境配置")).toBeTruthy();
    expect(screen.getByText("region")).toBeTruthy();
    expect(screen.getByText("cn-north")).toBeTruthy();
    expect(screen.getByText("image")).toBeTruthy();
    expect(screen.getByText("python:3.12")).toBeTruthy();
    expect(screen.getByPlaceholderText("输入本地目录或仓库地址，如 /workspace/app")).toBeTruthy();
    expect(screen.getByPlaceholderText("参数名（如 region、image）")).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存规范与环境" })).toBeTruthy();
  });

  it("resetsDraftWhenTeamIdChanges", () => {
    const { rerender } = renderEditor();
    fireEvent.change(screen.getByLabelText("团队规范"), { target: { value: "改过的规范" } });

    const other: Team = {
      ...teamT1,
      id: "t2",
      norms: "另一个项目的规范",
      repo_bindings: [{ path: "/workspace/other", kind: "local" }],
      cloud_env: { runtime: "docker" },
    };
    rerender(
      <ProjectResourcesEditor team={other} canEdit onUpdated={onUpdated} onNotice={onNotice} />,
    );

    expect((screen.getByLabelText("团队规范") as HTMLTextAreaElement).value).toBe(
      "另一个项目的规范",
    );
    expect(screen.getByText("/workspace/other")).toBeTruthy();
    expect(screen.queryByText("/workspace/app")).toBeNull();
    expect(screen.getByText("docker")).toBeTruthy();
  });

  it("addsAndRemovesReposAndRejectsDuplicates", () => {
    renderEditor();

    const pathInput = screen.getByPlaceholderText("输入本地目录或仓库地址，如 /workspace/app");
    const kindSelect = screen.getByLabelText("Git 仓库") as HTMLSelectElement;

    // Duplicate (ignoring surrounding whitespace) is rejected near the form.
    fireEvent.change(pathInput, { target: { value: "  /workspace/app  " } });
    fireEvent.click(screen.getByRole("button", { name: "添加仓库" }));
    expect(screen.getByText("该仓库路径已存在。")).toBeTruthy();
    expect(screen.getAllByText("/workspace/app")).toHaveLength(1);

    // A fresh local directory can be added.
    fireEvent.change(pathInput, { target: { value: "/workspace/api" } });
    fireEvent.change(kindSelect, { target: { value: "local" } });
    fireEvent.click(screen.getByRole("button", { name: "添加仓库" }));
    const row = repoRow("/workspace/api");
    expect(within(row).getByText("本地目录")).toBeTruthy();
    expect((pathInput as HTMLInputElement).value).toBe("");

    // Removing drops it from the draft (no request until save).
    fireEvent.click(within(row).getByRole("button", { name: "移除" }));
    expect(screen.queryByText("/workspace/api")).toBeNull();
    expect(studioFetchMock).toHaveBeenCalledTimes(0);
  });

  it("addsAndRemovesCloudEnvEntries", () => {
    renderEditor();

    fireEvent.change(screen.getByPlaceholderText("参数名（如 region、image）"), {
      target: { value: "runtime" },
    });
    fireEvent.change(screen.getByPlaceholderText("参数值"), { target: { value: "docker" } });
    fireEvent.click(screen.getByRole("button", { name: "添加参数" }));

    expect(screen.getByText("runtime")).toBeTruthy();
    expect(screen.getByText("docker")).toBeTruthy();
    const row = screen.getByText("runtime").closest("li") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "移除" }));
    expect(screen.queryByText("runtime")).toBeNull();
    expect(screen.queryByText("docker")).toBeNull();
    // Pre-existing entries remain untouched.
    expect(screen.getByText("region")).toBeTruthy();
    expect(studioFetchMock).toHaveBeenCalledTimes(0);
  });

  it("rejectsSecretLookingCloudEnvKeysWithoutPatching", () => {
    renderEditor();

    fireEvent.change(screen.getByPlaceholderText("参数名（如 region、image）"), {
      target: { value: "OPENAI_API_KEY" },
    });
    fireEvent.change(screen.getByPlaceholderText("参数值"), { target: { value: "sk-plain-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "添加参数" }));

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("OPENAI_API_KEY");
    expect(alert.textContent).toContain("请勿在项目环境配置中保存明文密钥或令牌");
    expect(screen.queryByText("sk-plain-secret")).toBeNull();
    expect(studioFetchMock).toHaveBeenCalledTimes(0);

    // Saving with the secret key still pending must not PATCH either.
    fireEvent.click(screen.getByRole("button", { name: "保存规范与环境" }));
    expect(screen.getByRole("alert").textContent).toContain("OPENAI_API_KEY");
    expect(patchCalls()).toHaveLength(0);
    expect(onUpdated).toHaveBeenCalledTimes(0);
  });

  it("savesViaPatchAndCallsBackOnUpdatedAndOnNotice", async () => {
    const updated: Team = {
      ...teamT1,
      norms: "输出统一用中文摘要",
      repo_bindings: [
        { path: "/workspace/app", kind: "git" },
        { path: "/workspace/api", kind: "local" },
      ],
      cloud_env: { region: "cn-north", image: "python:3.12", runtime: "docker" },
    };
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
      path === "/api/teams/t1" && init?.method === "PATCH"
        ? okJson({ team: updated })
        : errJson(500, "unexpected"),
    );

    renderEditor();
    fireEvent.change(screen.getByLabelText("团队规范"), {
      target: { value: "输出统一用中文摘要" },
    });
    fireEvent.change(screen.getByPlaceholderText("输入本地目录或仓库地址，如 /workspace/app"), {
      target: { value: "/workspace/api" },
    });
    fireEvent.change(screen.getByLabelText("Git 仓库"), { target: { value: "local" } });
    fireEvent.click(screen.getByRole("button", { name: "添加仓库" }));
    fireEvent.change(screen.getByPlaceholderText("参数名（如 region、image）"), {
      target: { value: "runtime" },
    });
    fireEvent.change(screen.getByPlaceholderText("参数值"), { target: { value: "docker" } });
    fireEvent.click(screen.getByRole("button", { name: "添加参数" }));

    fireEvent.click(screen.getByRole("button", { name: "保存规范与环境" }));

    await waitFor(() => expect(onUpdated).toHaveBeenCalledTimes(1));
    expect(onUpdated.mock.calls[0][0]).toEqual(updated);
    expect(onNotice).toHaveBeenCalledWith({ kind: "ok", text: "项目规范与环境已保存" });

    const calls = patchCalls();
    expect(calls).toHaveLength(1);
    expect(bodyOf(calls[0])).toEqual({
      norms: "输出统一用中文摘要",
      repo_bindings: [
        { path: "/workspace/app", kind: "git" },
        { path: "/workspace/api", kind: "local" },
      ],
      cloud_env: { region: "cn-north", image: "python:3.12", runtime: "docker" },
      actor: "local-owner",
    });
  });

  it("showsSaveErrorAsAlertAndKeepsDraft", async () => {
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
      path === "/api/teams/t1" && init?.method === "PATCH"
        ? errJson(400, "invalid_team_payload")
        : errJson(500, "unexpected"),
    );

    renderEditor();
    fireEvent.change(screen.getByLabelText("团队规范"), { target: { value: "改过的规范" } });
    fireEvent.click(screen.getByRole("button", { name: "保存规范与环境" }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("invalid_team_payload");
    expect((screen.getByLabelText("团队规范") as HTMLTextAreaElement).value).toBe("改过的规范");
    expect(onUpdated).toHaveBeenCalledTimes(0);
    expect(onNotice).toHaveBeenCalledTimes(0);
  });

  it("rendersCleanReadOnlyViewWithoutEditControls", () => {
    renderEditor(teamT1, false);

    expect(screen.getByText("先写测试再写代码")).toBeTruthy();
    expect(screen.getByText("/workspace/app")).toBeTruthy();
    expect(screen.getByText("Git 仓库")).toBeTruthy();
    expect(screen.getByText("region")).toBeTruthy();
    expect(screen.getByText("cn-north")).toBeTruthy();

    for (const name of ["添加仓库", "添加参数", "保存规范与环境", "移除"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByPlaceholderText("输入本地目录或仓库地址，如 /workspace/app")).toBeNull();
    expect(screen.queryByPlaceholderText("参数名（如 region、image）")).toBeNull();
    expect(screen.queryByLabelText("团队规范")).toBeNull();
  });
});
