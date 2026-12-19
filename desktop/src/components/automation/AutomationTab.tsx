import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { i18n } from "../../i18n/i18n";
import { Plus, SlidersHorizontal, ChevronDown } from "lucide-react";
import { TemplateGrid } from "./TemplateGrid";
import { TaskFormPanel } from "./TaskFormPanel";
import { deleteAutomationTaskWithConfirm } from "../../utils/automation-delete";
import { TaskList } from "./TaskList";
import { runNowHintKey } from "./flow-task";
import type { AutomationTask, AutomationTemplate } from "./types";

function PreventSleepToggle() {
  const { t } = useTranslation("workspace");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let disposed = false;
    const load = async () => {
      setLoading(true);
      setMessage("");
      try {
        const result = await window.agenticxDesktop.loadAutomationConfig();
        if (!disposed && result?.ok && result.config) {
          setEnabled(Boolean(result.config.prevent_sleep));
        }
      } catch {
        if (!disposed) setMessage(i18n.t("automation.loadConfigFailed", { ns: "workspace" }));
      } finally {
        if (!disposed) setLoading(false);
      }
    };
    void load();
    return () => { disposed = true; };
  }, []);

  const persist = async (next: boolean) => {
    setSaving(true);
    setMessage("");
    try {
      const result = await window.agenticxDesktop.saveAutomationConfig({ prevent_sleep: next });
      if (!result?.ok) {
        setMessage(result?.error ? String(result.error) : i18n.t("automation.saveFailed", { ns: "workspace" }));
        setEnabled(!next);
        return;
      }
      setEnabled(next);
      setMessage(i18n.t("automation.saved", { ns: "workspace" }));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : i18n.t("automation.saveFailed", { ns: "workspace" }));
      setEnabled(!next);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-3 rounded-xl border border-border bg-surface-card px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold text-text-strong">{t("automation.preventSleep")}</div>
        <p className="mt-1 text-xs leading-relaxed text-text-muted">
          {t("automation.preventSleepHint")}
        </p>
        {message ? (
          <div className={`mt-1 text-xs ${message === t("automation.saved") ? "text-text-faint" : "text-rose-400"}`}>
            {message}
          </div>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={enabled ? t("automation.sleepOn") : t("automation.sleepOff")}
        disabled={saving || loading}
        onClick={() => { if (!saving && !loading) void persist(!enabled); }}
        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--settings-accent-focus,rgba(59,130,246,0.5))] ${
          enabled ? "bg-[var(--ui-btn-primary-bg)] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]" : "bg-text-muted/35"
        } ${saving || loading ? "cursor-not-allowed opacity-50" : ""}`}
      >
        <span
          className={`pointer-events-none absolute left-0.5 top-0.5 h-4 w-4 rounded-full shadow-sm ring-1 ring-black/5 transition-transform duration-200 ease-out ${
            enabled ? "bg-[var(--ui-btn-primary-text)]" : "bg-white"
          } ${enabled ? "translate-x-4" : ""}`}
        />
      </button>
    </div>
  );
}

function AutomationFlagToggle({
  field,
  titleKey,
  hintKey,
  onKey,
  offKey,
}: {
  field: "desktop_notify" | "desktop_sound" | "open_at_login";
  titleKey: string;
  hintKey: string;
  onKey: string;
  offKey: string;
}) {
  const { t } = useTranslation("workspace");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let disposed = false;
    const load = async () => {
      setLoading(true);
      setMessage("");
      try {
        const result = await window.agenticxDesktop.loadAutomationConfig();
        if (!disposed && result?.ok && result.config) {
          setEnabled(result.config[field] !== false);
        }
      } catch {
        if (!disposed) setMessage(i18n.t("automation.loadConfigFailed", { ns: "workspace" }));
      } finally {
        if (!disposed) setLoading(false);
      }
    };
    void load();
    return () => { disposed = true; };
  }, [field]);

  const persist = async (next: boolean) => {
    setSaving(true);
    setMessage("");
    try {
      const result = await window.agenticxDesktop.saveAutomationConfig({ [field]: next });
      if (!result?.ok) {
        setMessage(result?.error ? String(result.error) : i18n.t("automation.saveFailed", { ns: "workspace" }));
        setEnabled(!next);
        return;
      }
      setEnabled(next);
      setMessage(i18n.t("automation.saved", { ns: "workspace" }));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : i18n.t("automation.saveFailed", { ns: "workspace" }));
      setEnabled(!next);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-3 rounded-xl border border-border bg-surface-card px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold text-text-strong">{t(titleKey)}</div>
        <p className="mt-1 text-xs leading-relaxed text-text-muted">
          {t(hintKey)}
        </p>
        {message ? (
          <div className={`mt-1 text-xs ${message === t("automation.saved") ? "text-text-faint" : "text-rose-400"}`}>
            {message}
          </div>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={enabled ? t(onKey) : t(offKey)}
        disabled={saving || loading}
        onClick={() => { if (!saving && !loading) void persist(!enabled); }}
        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--settings-accent-focus,rgba(59,130,246,0.5))] ${
          enabled ? "bg-[var(--ui-btn-primary-bg)] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]" : "bg-text-muted/35"
        } ${saving || loading ? "cursor-not-allowed opacity-50" : ""}`}
      >
        <span
          className={`pointer-events-none absolute left-0.5 top-0.5 h-4 w-4 rounded-full shadow-sm ring-1 ring-black/5 transition-transform duration-200 ease-out ${
            enabled ? "bg-[var(--ui-btn-primary-text)]" : "bg-white"
          } ${enabled ? "translate-x-4" : ""}`}
        />
      </button>
    </div>
  );
}

export function AutomationTab({ hideHeaderHint = false }: { hideHeaderHint?: boolean } = {}) {
  const { t } = useTranslation("workspace");
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingTask, setEditingTask] = useState<AutomationTask | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [systemOpen, setSystemOpen] = useState(false);
  const [runHint, setRunHint] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadTasks = useCallback(async () => {
    try {
      const result = await window.agenticxDesktop.loadAutomationTasks();
      if (result?.ok && result.tasks) {
        setTasks(result.tasks as AutomationTask[]);
      }
    } catch { /* silent */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void loadTasks(); }, [loadTasks]);

  useEffect(() => {
    if (!runHint) return;
    const t = window.setTimeout(() => setRunHint(null), 10_000);
    return () => window.clearTimeout(t);
  }, [runHint]);

  const handleSave = useCallback(async (task: AutomationTask) => {
    const toSave: AutomationTask = { ...task };
    const result = await window.agenticxDesktop.saveAutomationTask(toSave);
    if (result?.ok) {
      setShowForm(false);
      setEditingTask(null);
      void loadTasks();
    }
    return {
      ok: Boolean(result?.ok),
      error: result?.error != null ? String(result.error) : undefined,
    };
  }, [loadTasks]);

  const handleDelete = useCallback(async (taskId: string) => {
    const result = await deleteAutomationTaskWithConfirm(taskId);
    if (result.cancelled) return;
    if (result.ok) void loadTasks();
  }, [loadTasks]);

  const handleToggle = useCallback(async (taskId: string, enabled: boolean) => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const updated = { ...task, enabled };
    const result = await window.agenticxDesktop.saveAutomationTask(updated);
    if (result?.ok) void loadTasks();
  }, [tasks, loadTasks]);

  const handleRunNow = useCallback(async (task: AutomationTask) => {
    const r = await window.agenticxDesktop.runAutomationTaskNow({ taskId: task.id });
    setRunHint(
      r.ok
        ? {
            kind: "ok",
            text: i18n.t(runNowHintKey(task), { ns: "workspace" }),
          }
        : { kind: "err", text: r.error ?? i18n.t("automation.runFailed", { ns: "workspace" }) },
    );
    setTimeout(() => void loadTasks(), 1500);
  }, [loadTasks]);

  const handleTemplateSelect = useCallback((tpl: AutomationTemplate) => {
    setEditingTask({
      id: "",
      name: t(`automation.templates.${tpl.id}.name`),
      prompt: tpl.defaultPrompt,
      frequency: { ...tpl.defaultFrequency },
      enabled: true,
      createdAt: "",
      fromTemplate: tpl.id,
    });
    setShowForm(true);
  }, [t]);

  const handleAddManual = useCallback(() => {
    setEditingTask(null);
    setShowForm(true);
  }, []);

  const handleEdit = useCallback((task: AutomationTask) => {
    setEditingTask(task);
    setShowForm(true);
  }, []);

  return (
    <div className="space-y-8">
      {!hideHeaderHint ? (
        <div className="text-[13px] text-text-muted">
          {t("automation.manageHint")}
        </div>
      ) : null}

      {/* My tasks — flat section, no nested box chrome */}
      <section>
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="flex items-baseline gap-2">
            <h2 className="text-[13px] font-medium text-text-muted">{t("automation.myTasks")}</h2>
            {tasks.length > 0 ? (
              <span className="text-[12px] tabular-nums text-text-faint">{tasks.length}</span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={handleAddManual}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--ui-btn-primary-bg)] px-3 text-[12.5px] font-medium text-[var(--ui-btn-primary-text)] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_1px_2px_rgba(0,0,0,0.16)] transition hover:bg-[var(--ui-btn-primary-bg-hover)]"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
            <span>{t("automation.addTask")}</span>
          </button>
        </div>

        {runHint ? (
          <div
            className={`mb-3 rounded-xl border px-3.5 py-2.5 text-[12.5px] ${
              runHint.kind === "ok"
                ? "border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-300"
                : "border-rose-500/25 bg-rose-500/[0.08] text-rose-300"
            }`}
          >
            {runHint.text}
          </div>
        ) : null}

        {loading ? (
          <div className="py-8 text-center text-[13px] text-text-faint">{t("automation.loading")}</div>
        ) : (
          <TaskList
            tasks={tasks}
            onToggle={handleToggle}
            onEdit={handleEdit}
            onDelete={handleDelete}
            onRunNow={handleRunNow}
          />
        )}
      </section>

      {/* Templates */}
      <TemplateGrid onSelect={handleTemplateSelect} />

      {/* System preferences — quiet collapsible footer section */}
      <section className="border-t border-border pt-5">
        <button
          type="button"
          onClick={() => setSystemOpen((v) => !v)}
          aria-expanded={systemOpen}
          className="group flex w-full items-center justify-between rounded-xl px-2 py-2 text-left transition hover:bg-surface-hover"
        >
          <span className="flex items-center gap-2 text-[13px] font-medium text-text-muted transition group-hover:text-text-strong">
            <SlidersHorizontal className="h-3.5 w-3.5 text-text-faint" strokeWidth={1.75} aria-hidden />
            <span>{t("automation.system")}</span>
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 text-text-faint transition-transform ${systemOpen ? "" : "-rotate-90"}`}
            aria-hidden
          />
        </button>
        {systemOpen ? (
          <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <PreventSleepToggle />
            <AutomationFlagToggle
              field="desktop_notify"
              titleKey="automation.desktopNotify"
              hintKey="automation.desktopNotifyHint"
              onKey="automation.desktopNotifyOn"
              offKey="automation.desktopNotifyOff"
            />
            <AutomationFlagToggle
              field="desktop_sound"
              titleKey="automation.desktopSound"
              hintKey="automation.desktopSoundHint"
              onKey="automation.desktopSoundOn"
              offKey="automation.desktopSoundOff"
            />
            <AutomationFlagToggle
              field="open_at_login"
              titleKey="automation.openAtLogin"
              hintKey="automation.openAtLoginHint"
              onKey="automation.openAtLoginOn"
              offKey="automation.openAtLoginOff"
            />
          </div>
        ) : null}
      </section>

      {/* Form modal */}
      {showForm && (
        <TaskFormPanel
          initial={editingTask}
          onSave={handleSave}
          onCancel={() => { setShowForm(false); setEditingTask(null); }}
          onAfterDelete={async () => {
            setShowForm(false);
            setEditingTask(null);
            void loadTasks();
          }}
        />
      )}
    </div>
  );
}
