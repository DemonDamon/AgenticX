import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { i18n } from "../../i18n/i18n";
import { X, FolderOpen, ChevronDown } from "lucide-react";
import { FrequencyPicker } from "./FrequencyPicker";
import type { AutomationTask, AutomationFrequency } from "./types";
import { isFlowTask } from "./flow-task";
import { listFlows, type FlowSummary } from "./flow-api";
import { errorDetail, listTeams, type Team } from "../teams/api";
import { deleteAutomationTaskWithConfirm } from "../../utils/automation-delete";
import { useAppStore } from "../../store";
import { collectSelectableModelOptions, isModelSelectable } from "../../utils/model-options";

function encodeLlm(provider: string, model: string): string {
  return `${provider}:${model}`;
}

function decodeLlm(value: string): { provider: string; model: string } | null {
  const i = value.indexOf(":");
  if (i <= 0) return null;
  const provider = value.slice(0, i).trim();
  const model = value.slice(i + 1).trim();
  if (!provider || !model) return null;
  return { provider, model };
}

interface Props {
  initial?: AutomationTask | null;
  onSave: (task: AutomationTask) => Promise<{ ok: boolean; error?: string }>;
  onCancel: () => void;
  /** 删除成功后回调（刷新列表、关闭表单等） */
  onAfterDelete?: () => void | Promise<void>;
}

function generateId(): string {
  return `atask_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function TaskFormPanel({ initial, onSave, onCancel, onAfterDelete }: Props) {
  const { t } = useTranslation("workspace");
  const [name, setName] = useState(initial?.name ?? "");
  const [prompt, setPrompt] = useState(initial?.prompt ?? "");
  const [workspace, setWorkspace] = useState(initial?.workspace ?? "");
  const [frequency, setFrequency] = useState<AutomationFrequency>(
    initial?.frequency ?? { type: "daily", time: "09:00", days: [1, 2, 3, 4, 5, 6, 7] },
  );
  const [dateRangeEnabled, setDateRangeEnabled] = useState(!!initial?.effectiveDateRange?.start || !!initial?.effectiveDateRange?.end);
  const [dateStart, setDateStart] = useState(initial?.effectiveDateRange?.start ?? "");
  const [dateEnd, setDateEnd] = useState(initial?.effectiveDateRange?.end ?? "");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const editingId = initial?.id?.trim() ?? "";
  const canDelete = Boolean(editingId);

  // 执行内容：发送提示词（默认）或运行团队流程。流程模式下不渲染工作空间、执行模型与提示词。
  const [mode, setMode] = useState<"prompt" | "flow">(isFlowTask(initial ?? {}) ? "flow" : "prompt");
  const [flowTeamId, setFlowTeamId] = useState(initial?.action?.team_id ?? "");
  const [flowId, setFlowId] = useState(initial?.action?.flow_id ?? "");
  const [flowName, setFlowName] = useState(initial?.action?.flow_name ?? "");
  // null = 还没读取完，用来区分「读取中」与「列表为空」。
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [flows, setFlows] = useState<FlowSummary[] | null>(null);
  const [flowLoadError, setFlowLoadError] = useState("");

  const [workspaceDirs, setWorkspaceDirs] = useState<string[]>([]);
  const [wsDropdown, setWsDropdown] = useState(false);
  const [wsFilter, setWsFilter] = useState("");
  const [wsHint, setWsHint] = useState("");
  const dropdownRef = useRef<HTMLDivElement>(null);
  const settings = useAppStore((s) => s.settings);
  const [llmValue, setLlmValue] = useState(() => {
    const p = (initial?.provider ?? "").trim();
    const m = (initial?.model ?? "").trim();
    return p && m ? encodeLlm(p, m) : "";
  });

  const llmOptions = useMemo(() => {
    return collectSelectableModelOptions(settings.providers).map((row) => ({
      value: encodeLlm(row.provider, row.model),
      label: row.label,
    }));
  }, [settings.providers]);

  useEffect(() => {
    const decoded = decodeLlm(llmValue.trim());
    if (!decoded) return;
    if (isModelSelectable(decoded.provider, decoded.model, settings.providers)) return;
    setLlmValue("");
  }, [llmValue, settings.providers]);

  const pickWorkspaceFolder = useCallback(async () => {
    setWsHint("");
    try {
      const r = await window.agenticxDesktop.chooseDirectory();
      if (r?.ok && r.path) {
        setWorkspace(r.path);
        setWsDropdown(false);
        setWsFilter("");
        return;
      }
      if (r?.canceled) return;
      setWsHint(r?.error ? String(r.error) : i18n.t("automation.noDirSelected", { ns: "workspace" }));
    } catch (e) {
      setWsHint(e instanceof Error ? e.message : i18n.t("automation.pickDirFailed", { ns: "workspace" }));
    }
  }, []);

  useEffect(() => {
    const load = async () => {
      try {
        const base = await window.agenticxDesktop.getApiBase();
        const token = await window.agenticxDesktop.getApiAuthToken();
        const resp = await fetch(`${base}/api/taskspace/workspaces`, {
          headers: token ? { "x-agx-desktop-token": token } : {},
        });
        if (resp.ok) {
          const data = (await resp.json()) as { workspaces?: Array<{ path: string; label?: string }> };
          if (data.workspaces) {
            setWorkspaceDirs(data.workspaces.map((w) => w.path));
          }
        }
      } catch { /* silent */ }
    };
    void load();
  }, []);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setWsDropdown(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  useEffect(() => {
    if (mode !== "flow") return;
    let disposed = false;
    const load = async () => {
      try {
        const listed = await listTeams("");
        if (disposed) return;
        setTeams(listed);
        setFlowLoadError("");
      } catch (err) {
        if (!disposed) setFlowLoadError(errorDetail(err));
      }
    };
    void load();
    return () => { disposed = true; };
  }, [mode]);

  // 只在进入流程模式或更换团队时读取流程；flowId 不作为依赖，避免每次选流程都重新请求。
  useEffect(() => {
    if (mode !== "flow" || !flowTeamId) return;
    let disposed = false;
    const load = async () => {
      try {
        const listed = await listFlows("", flowTeamId);
        if (disposed) return;
        setFlows(listed);
        setFlowLoadError("");
        const selected = listed.find((f) => f.flow_id === flowId);
        if (selected) setFlowName(selected.name);
      } catch (err) {
        if (!disposed) setFlowLoadError(errorDetail(err));
      }
    };
    void load();
    return () => { disposed = true; };
  }, [mode, flowTeamId]);

  const selectFlowTeam = (teamId: string) => {
    setFlowTeamId(teamId);
    setFlowId("");
    setFlowName("");
    setFlows(null);
  };

  const selectFlow = (id: string) => {
    setFlowId(id);
    setFlowName(flows?.find((f) => f.flow_id === id)?.name ?? "");
  };

  const handleSave = useCallback(async () => {
    if (!name.trim()) return;
    const flowMode = mode === "flow";
    if (!flowMode && !prompt.trim()) return;
    if (flowMode && (!flowTeamId || !flowId)) return;
    setSaving(true);
    setSaveError("");
    try {
      const id = initial?.id?.trim() ? initial.id.trim() : generateId();
      const createdAt = initial?.createdAt?.trim() ? initial.createdAt.trim() : new Date().toISOString();
      const sid = (initial?.sessionId ?? "").trim() || undefined;
      const llm = decodeLlm(llmValue.trim());
      // 流程任务不改写 prompt / workspace：沿用编辑前的值，新建的流程任务 prompt 为空串。
      const task: AutomationTask = {
        id,
        name: name.trim(),
        prompt: flowMode ? (initial?.prompt ?? "") : prompt.trim(),
        workspace: flowMode ? initial?.workspace : (workspace || undefined),
        // 流程任务不续用提示词任务的会话：否则运行结束后会打开旧的聊天窗格。
        sessionId: flowMode ? undefined : sid,
        frequency,
        effectiveDateRange: dateRangeEnabled ? { start: dateStart || undefined, end: dateEnd || undefined } : undefined,
        enabled: initial?.enabled ?? true,
        createdAt,
        lastRunAt: initial?.lastRunAt,
        lastRunStatus: initial?.lastRunStatus,
        lastRunError: initial?.lastRunError,
        fromTemplate: initial?.fromTemplate,
        ...(llm ? { provider: llm.provider, model: llm.model } : {}),
      };
      if (!llm) {
        delete (task as { provider?: string }).provider;
        delete (task as { model?: string }).model;
      }
      if (flowMode) {
        // 仍带 action 的任务原样带回运行记录；改回提示词模式保存时不写任何流程字段。
        if (initial?.provider !== undefined) task.provider = initial.provider;
        if (initial?.model !== undefined) task.model = initial.model;
        task.action = { type: "run_flow", team_id: flowTeamId, flow_id: flowId, flow_name: flowName };
        if (initial?.lastFlowRun !== undefined) task.lastFlowRun = initial.lastFlowRun;
        if (initial?.lastFlowFailure !== undefined) task.lastFlowFailure = initial.lastFlowFailure;
      }
      const res = await onSave(task);
      if (!res.ok) setSaveError(res.error?.trim() || i18n.t("automation.saveFailedRetry", { ns: "workspace" }));
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : i18n.t("automation.saveFailedShort", { ns: "workspace" }));
    } finally {
      setSaving(false);
    }
  }, [name, prompt, workspace, frequency, dateRangeEnabled, dateStart, dateEnd, llmValue, initial, onSave, mode, flowTeamId, flowId, flowName]);

  const handleDeleteClick = useCallback(async () => {
    if (!canDelete || !editingId) return;
    setSaving(true);
    setSaveError("");
    try {
      const res = await deleteAutomationTaskWithConfirm(editingId);
      if (res.cancelled) return;
      if (!res.ok) {
        setSaveError(res.error?.trim() || i18n.t("automation.deleteFailedRetry", { ns: "workspace" }));
        return;
      }
      await onAfterDelete?.();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : i18n.t("automation.deleteFailedShort", { ns: "workspace" }));
    } finally {
      setSaving(false);
    }
  }, [canDelete, editingId, onAfterDelete]);

  const filteredDirs = workspaceDirs.filter((d) =>
    d.toLowerCase().includes(wsFilter.toLowerCase()),
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm">
      <div className="agx-task-form-panel relative isolate flex max-h-[85vh] w-full max-w-lg flex-col rounded-xl border border-border bg-[var(--surface-base-fallback)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <h3 className="text-sm font-semibold text-text-strong">
            {initial?.id?.trim() ? t("automation.editTitle") : t("automation.addTitle")}
          </h3>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md p-1 text-text-faint transition hover:bg-surface-card hover:text-text-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Name */}
          <label className="block">
            <span className="text-sm font-medium text-text-strong">{t("automation.name")}</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("automation.namePlaceholder")}
              className="mt-1 w-full rounded-md border border-border bg-surface-card px-3 py-2 text-sm text-text-primary placeholder:text-text-faint focus:border-text-subtle focus:outline-none"
            />
          </label>

          {/* 执行内容 */}
          <div>
            <span className="text-sm font-medium text-text-strong">{t("automation.flow.modeLabel")}</span>
            <div className="mt-1 flex gap-1">
              {(["prompt", "flow"] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={mode === item}
                  onClick={() => setMode(item)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                    mode === item
                      ? "bg-surface-card text-text-strong"
                      : "text-text-muted hover:bg-surface-card hover:text-text-primary"
                  }`}
                >
                  {item === "prompt" ? t("automation.flow.modePrompt") : t("automation.flow.modeFlow")}
                </button>
              ))}
            </div>
          </div>

          {mode === "flow" ? (
            <div className="space-y-3">
              <label className="block">
                <span className="text-sm font-medium text-text-strong">{t("automation.flow.teamLabel")}</span>
                <select
                  value={flowTeamId}
                  onChange={(e) => selectFlowTeam(e.target.value)}
                  className="mt-1 w-full rounded-md border border-border bg-surface-card px-3 py-2 text-sm text-text-primary focus:border-text-subtle focus:outline-none"
                >
                  <option value="">{t("automation.flow.teamPlaceholder")}</option>
                  {(teams ?? []).map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
                </select>
              </label>
              {teams && teams.length === 0 ? (
                <p className="text-xs text-amber-400/90">{t("automation.flow.noTeams")}</p>
              ) : null}
              <label className="block">
                <span className="text-sm font-medium text-text-strong">{t("automation.flow.flowLabel")}</span>
                <select
                  value={flowId}
                  disabled={!flowTeamId}
                  onChange={(e) => selectFlow(e.target.value)}
                  className="mt-1 w-full rounded-md border border-border bg-surface-card px-3 py-2 text-sm text-text-primary focus:border-text-subtle focus:outline-none disabled:opacity-50"
                >
                  <option value="">
                    {flowTeamId ? t("automation.flow.flowPlaceholder") : t("automation.flow.pickTeamFirst")}
                  </option>
                  {(flows ?? []).map((flow) => (
                    <option key={flow.flow_id} value={flow.flow_id}>
                      {flow.name}
                    </option>
                  ))}
                </select>
              </label>
              {flowTeamId && flows && flows.length === 0 ? (
                <p className="text-xs text-amber-400/90">{t("automation.flow.noFlows")}</p>
              ) : null}
              {flowLoadError ? (
                <p className="text-xs text-rose-400">{t("automation.flow.loadFailed", { error: flowLoadError })}</p>
              ) : null}
            </div>
          ) : (
            <>
              {/* Workspace */}
              <div className="relative" ref={dropdownRef}>
                <span className="text-sm font-medium text-text-strong">{t("automation.workspace")}</span>
                <span className="ml-1 text-xs text-text-faint">
                  {t("automation.workspaceHint")}
                </span>
                <div className="mt-1 flex gap-2">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-surface-card px-3 py-2 text-left text-sm transition hover:border-text-faint"
                    onClick={() => setWsDropdown(!wsDropdown)}
                  >
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-text-faint" />
                    <span className={`min-w-0 flex-1 truncate ${workspace ? "text-text-primary" : "text-text-faint"}`}>
                      {workspace || t("automation.pickWorkspace")}
                    </span>
                    <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-text-faint transition ${wsDropdown ? "rotate-180" : ""}`} />
                  </button>
                  <button
                    type="button"
                    title={t("automation.browseFolderTip")}
                    className="shrink-0 rounded-md border border-border bg-surface-card px-3 py-2 text-xs font-medium text-text-muted transition hover:border-text-faint hover:text-text-primary"
                    onClick={() => void pickWorkspaceFolder()}
                  >
                    {t("automation.browseFolder")}
                  </button>
                </div>
                {wsHint ? <p className="mt-1 text-xs text-rose-400">{wsHint}</p> : null}
                {wsDropdown && (
                  <div className="absolute left-0 top-full z-20 mt-1 w-full rounded-md border border-border bg-[var(--surface-base-fallback)] shadow-xl">
                    <div className="border-b border-border px-2 py-1.5">
                      <input
                        type="text"
                        placeholder={t("automation.searchWorkspace")}
                        value={wsFilter}
                        onChange={(e) => setWsFilter(e.target.value)}
                        className="w-full bg-transparent text-xs text-text-primary placeholder:text-text-faint focus:outline-none"
                        autoFocus
                      />
                    </div>
                    <div className="max-h-40 overflow-y-auto py-1">
                      {workspace && (
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-text-muted hover:bg-surface-card"
                          onClick={() => { setWorkspace(""); setWsDropdown(false); setWsFilter(""); }}
                        >
                          {t("automation.clearSelection")}
                        </button>
                      )}
                      {filteredDirs.length === 0 ? (
                        <div className="px-3 py-2 text-xs text-text-faint">{t("automation.noWorkspace")}</div>
                      ) : (
                        filteredDirs.map((d) => (
                          <button
                            key={d}
                            type="button"
                            className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition hover:bg-surface-card ${
                              d === workspace ? "text-text-strong" : "text-text-muted"
                            }`}
                            onClick={() => { setWorkspace(d); setWsDropdown(false); setWsFilter(""); }}
                          >
                            <FolderOpen className="h-3 w-3 shrink-0" />
                            <span className="truncate">{d.split("/").pop()}</span>
                            <span className="ml-auto truncate text-[10px] text-text-faint">{d}</span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Per-task LLM */}
              <label className="block">
                <span className="text-sm font-medium text-text-strong">{t("automation.execModel")}</span>
                <span className="ml-1 text-xs text-text-faint">
                  {t("automation.execModelHint")}
                </span>
                <select
                  value={llmValue}
                  onChange={(e) => setLlmValue(e.target.value)}
                  className="mt-1 w-full rounded-md border border-border bg-surface-card px-3 py-2 text-sm text-text-primary focus:border-text-subtle focus:outline-none"
                >
                  <option value="">{t("automation.defaultModel")}</option>
                  {llmOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {llmOptions.length === 0 ? (
                  <p className="mt-1 text-xs text-amber-400/90">{t("automation.needApiKey")}</p>
                ) : null}
              </label>

              {/* Prompt */}
              <label className="block">
                <span className="text-sm font-medium text-text-strong">{t("automation.prompt")}</span>
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  rows={4}
                  placeholder={t("automation.promptPlaceholder")}
                  className="mt-1 w-full resize-y rounded-md border border-border bg-surface-card px-3 py-2 text-sm text-text-primary placeholder:text-text-faint focus:border-text-subtle focus:outline-none"
                />
              </label>
            </>
          )}

          {/* Frequency */}
          <FrequencyPicker value={frequency} onChange={setFrequency} />

          {/* Date Range */}
          <div>
            <button
              type="button"
              className="text-xs text-text-muted hover:text-text-primary transition"
              onClick={() => setDateRangeEnabled(!dateRangeEnabled)}
            >
              {dateRangeEnabled ? t("automation.dateRangeOn") : t("automation.dateRangeOff")}
              <span className="ml-1 text-text-faint">{t("automation.dateRangeHint")}</span>
            </button>
            {dateRangeEnabled && (
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="date"
                  value={dateStart}
                  onChange={(e) => setDateStart(e.target.value)}
                  className="rounded-md border border-border bg-surface-card px-2 py-1.5 text-sm text-text-primary"
                  placeholder={t("automation.startDate")}
                />
                <span className="text-xs text-text-faint">{t("automation.to")}</span>
                <input
                  type="date"
                  value={dateEnd}
                  onChange={(e) => setDateEnd(e.target.value)}
                  className="rounded-md border border-border bg-surface-card px-2 py-1.5 text-sm text-text-primary"
                  placeholder={t("automation.endDate")}
                />
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-col gap-2 border-t border-border px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          {saveError ? (
            <p className="order-2 text-xs text-rose-400 sm:order-1 sm:min-w-0 sm:flex-1 sm:pr-2">{saveError}</p>
          ) : (
            <span className="hidden sm:block sm:order-1 sm:flex-1" />
          )}
          <div className="order-1 flex flex-wrap items-center justify-end gap-2 sm:order-2 sm:shrink-0">
            {canDelete ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleDeleteClick()}
                className="mr-auto rounded-md px-3 py-1.5 text-sm text-rose-400 transition hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-40 sm:mr-0"
              >
                {t("automation.deleteTask")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={onCancel}
              disabled={saving}
              className="rounded-md px-4 py-1.5 text-sm text-text-muted transition hover:bg-surface-card hover:text-text-primary disabled:opacity-40"
            >
              {t("cancel", { ns: "common" })}
            </button>
            <button
              type="button"
              disabled={!name.trim() || (mode === "prompt" ? !prompt.trim() : !flowTeamId || !flowId) || saving}
              onClick={() => void handleSave()}
              className="rounded-md bg-text-strong px-4 py-1.5 text-sm font-medium text-surface-panel transition hover:opacity-90 disabled:opacity-40"
            >
              {saving ? t("automation.saving") : t("save", { ns: "common" })}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
