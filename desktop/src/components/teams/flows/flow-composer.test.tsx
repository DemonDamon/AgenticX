/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../i18n/i18n";
import { useAppStore } from "../../../store";
import type { Team, TeamMember } from "../api";
import * as flowApi from "./api";
import { FlowComposer } from "./FlowComposer";
import type { Flow, FlowDefinition } from "./flow-types";

const { composeFlow, createFlow } = vi.hoisted(() => ({ composeFlow: vi.fn(), createFlow: vi.fn() }));
vi.mock("./api", async (original) => ({ ...await original<typeof flowApi>(), composeFlow, createFlow }));

const team: Team = {
  id: "t1", name: "编辑部", scope: "local", description: "", norms: "", repo_bindings: [], cloud_env: {},
  created_by: "local-owner", created_at: "", updated_at: "",
};
const writer: TeamMember = {
  team_id: team.id, member_id: "w", member_kind: "agent", avatar_id: "av-w", user_id: "",
  role_name: "编辑", role_key: "writer", mentor_user_id: "local-owner", co_mentors: [],
  card_version: 1, card: { prompt: "", tools: [], skills: [], brains: [] }, card_history: [],
};
const members: TeamMember[] = [
  writer,
  { ...writer, member_id: "r", role_name: "调研员", role_key: "research" },
  { ...writer, member_id: "h", role_name: "主管", member_kind: "human" },
  { ...writer, member_id: "s", role_name: "外部", team_id: "other" },
];
const definition: FlowDefinition = {
  version: "1.1.0", nodes: [{ id: "start", type: "prompt", config: { instruction: "整理" } }], edges: [],
};
const draft = { name: "周报", summary: "整理本周进展", definition, mode: "rules" };
const flow: Flow = {
  flow_id: "f1", team_id: team.id, name: draft.name, description: "整理周报", definition,
  created_by: "local-owner", created_at: "", updated_at: "",
};
const saveAutomationTask = vi.fn();
const onCreated = vi.fn();
const onClose = vi.fn();
const props = { team, members, onCreated, onClose };
const description = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "流程描述" });
const build = () => screen.getByRole<HTMLButtonElement>("button", { name: "开始构建" });
const enter = (value: string) => fireEvent.change(description(), { target: { value } });

describe("FlowComposer", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    useAppStore.setState({ apiToken: "token" });
    vi.resetAllMocks();
    vi.stubGlobal("agenticxDesktop", { saveAutomationTask });
    composeFlow.mockResolvedValue(draft);
    createFlow.mockResolvedValue(flow);
    saveAutomationTask.mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("opens with just the description, defaults to manual and builds without mentions", async () => {
    render(<FlowComposer {...props} />);
    expect(screen.getByRole("dialog", { name: "新建 Agent Flow" })).toBeTruthy();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(screen.getByRole("radio", { name: "手动触发", checked: true })).toBeTruthy();
    enter("  ");
    expect(build().disabled).toBe(true);
    enter(" 整理周报 ");
    fireEvent.click(build());
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(flow, { summary: draft.summary, mode: "rules" }));
    expect(composeFlow).toHaveBeenCalledWith("token", { team_id: "t1", description: "整理周报", agent_ids: [] });
    expect(createFlow).toHaveBeenCalledWith("token", { team_id: "t1", name: draft.name, description: "整理周报", definition });
    expect(saveAutomationTask).not.toHaveBeenCalled();
  });

  it("inserts only team agents at the caret from + or @, preserving repeats, order and edits", async () => {
    render(<FlowComposer {...props} initialDescription="先搜集信息" />);
    description().setSelectionRange(1, 1);
    fireEvent.click(screen.getByRole("button", { name: "添加 Agent" }));
    const picker = within(screen.getByRole("listbox"));
    expect(picker.getAllByRole("option")).toHaveLength(2);
    fireEvent.click(picker.getByRole("option", { name: "调研员" }));
    expect(description().value.trim()).toBe("先 @调研员 搜集信息");
    enter(`${description().value}，再@编`);
    expect(screen.getByRole("option", { name: "编辑" })).toBeTruthy();
    fireEvent.keyDown(description(), { key: "Enter" });
    expect(description().value).toContain("@编辑 ");
    fireEvent.keyDown(description(), { key: "Backspace" });
    expect(description().value).not.toContain("@编辑");
    enter("先 @调研员 搜集信息，再 @编辑 起草，最后 @调研员 核对。");
    fireEvent.click(build());
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(composeFlow).toHaveBeenCalledWith("token", expect.objectContaining({ agent_ids: ["r", "w", "r"] }));
  });

  it("does not guess unknown or duplicate roles; explicit selection resolves a duplicate", async () => {
    render(<FlowComposer {...props} members={[...members, { ...writer, member_id: "w2" }]} />);
    enter("@主管 审批");
    expect(screen.getByRole("alert").textContent).toContain("@主管");
    expect(build().disabled).toBe(true);
    enter("@编辑 执笔");
    expect(screen.getByRole("alert").textContent).toContain("重名");
    expect(build().disabled).toBe(true);
    enter("@编");
    fireEvent.click(screen.getByRole("option", { name: /编辑.*w2/ }));
    expect(description().value).toContain("@编辑");
    fireEvent.click(build());
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(composeFlow).toHaveBeenCalledWith("token", expect.objectContaining({ agent_ids: ["w2"] }));
  });

  it("appends at a complete mention but replaces a role clicked in the middle", () => {
    render(<FlowComposer {...props} initialDescription="@编辑" />);
    description().setSelectionRange(3, 3);
    fireEvent.click(screen.getByRole("button", { name: "添加 Agent" }));
    fireEvent.click(screen.getByRole("option", { name: "调研员" }));
    expect(description().value).toBe("@编辑 @调研员 ");
    description().setSelectionRange(2, 2);
    fireEvent.click(description());
    fireEvent.click(screen.getByRole("option", { name: "调研员" }));
    expect(description().value).toBe("@调研员 @调研员 ");
  });

  it("lets Escape dismiss the picker first and leaves email addresses alone", async () => {
    await i18n.changeLanguage("en");
    render(<FlowComposer {...props} />);
    const box = screen.getByRole("textbox", { name: "Flow description" });
    fireEvent.change(box, { target: { value: "Send to news@example.org @" } });
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "Send to news@example.org" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each(["pull_request", "issues", "both"])("validates owner/repo and saves the GitHub event %s", async (event) => {
    render(<FlowComposer {...props} initialDescription="整理周报" />);
    fireEvent.click(screen.getByRole("radio", { name: "GitHub 事件" }));
    expect(screen.getByText(/gh.*保持运行/)).toBeTruthy();
    const repo = screen.getByPlaceholderText("owner/repo");
    fireEvent.change(repo, { target: { value: "https://github.com/acme/app" } });
    expect(build().disabled).toBe(true);
    fireEvent.change(repo, { target: { value: " acme/app " } });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: event } });
    fireEvent.click(build());
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(createFlow).toHaveBeenCalledWith("token", expect.objectContaining({ github: { repository: "acme/app", event } }));
    expect(saveAutomationTask).not.toHaveBeenCalled();
  });

  it.each(["ok", "error", "reject"])("binds daily runs once and reports scheduling outcome: %s", async (result) => {
    if (result === "error") saveAutomationTask.mockResolvedValue({ ok: false, error: "disk full" });
    if (result === "reject") saveAutomationTask.mockRejectedValue(new Error("disk full"));
    render(<FlowComposer {...props} initialDescription="整理周报" />);
    fireEvent.click(screen.getByRole("radio", { name: "定时触发" }));
    fireEvent.change(screen.getByLabelText("每日时间"), { target: { value: "18:05" } });
    const button = build();
    fireEvent.click(button);
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(saveAutomationTask).toHaveBeenCalledWith(expect.objectContaining({
      id: "flow-t1-f1", name: flow.name, enabled: true, prompt: "", createdAt: expect.any(String),
      frequency: { type: "daily", time: "18:05", days: [1, 2, 3, 4, 5, 6, 7] },
      action: { type: "run_flow", team_id: "t1", flow_id: "f1", flow_name: flow.name },
    }));
    expect(onCreated).toHaveBeenCalledWith(flow, {
      mode: draft.mode, summary: draft.summary, ...(result === "ok" ? {} : { warning: expect.stringContaining("disk full") }),
    });
    fireEvent.click(button);
    expect(createFlow).toHaveBeenCalledOnce();
    expect(saveAutomationTask).toHaveBeenCalledOnce();
  });

  it("keeps input and exposes API validation details for retry", async () => {
    createFlow.mockRejectedValueOnce(new flowApi.FlowApiError(422, "invalid", "invalid", ["缺少步骤"]));
    composeFlow.mockResolvedValue({ ...draft, mode: "model" });
    render(<FlowComposer {...props} initialDescription="整理周报" />);
    fireEvent.click(build());
    expect((await screen.findByRole("alert")).textContent).toContain("缺少步骤");
    expect(description().value).toBe("整理周报");
    fireEvent.click(build());
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(flow, { mode: "model", summary: draft.summary }));
  });

  it("discards a pending draft on team change before creating anything", async () => {
    let resolve!: (result: typeof draft) => void;
    composeFlow.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const { rerender } = render(<FlowComposer {...props} initialDescription="整理周报" />);
    fireEvent.click(build());
    expect(screen.getByText("正在生成流程…")).toBeTruthy();
    expect(createFlow).not.toHaveBeenCalled();
    rerender(<FlowComposer {...props} team={{ ...team, id: "t2" }} />);
    await act(async () => resolve(draft));
    expect(description().value).toBe("");
    expect(createFlow).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("does not schedule or notify a new team when an earlier save resolves", async () => {
    let resolve!: (value: Flow) => void;
    createFlow.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const { rerender } = render(<FlowComposer {...props} initialDescription="整理周报" />);
    fireEvent.click(screen.getByRole("radio", { name: "定时触发" }));
    fireEvent.click(build());
    expect(await screen.findByText("正在保存流程…")).toBeTruthy();
    rerender(<FlowComposer {...props} team={{ ...team, id: "t2" }} />);
    await act(async () => resolve(flow));
    expect(saveAutomationTask).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });
});
