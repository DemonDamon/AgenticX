import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Clock, Play, Sparkles, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import githubIcon from "../../../assets/connectors/github.svg";
import { useAppStore } from "../../../store";
import { Modal } from "../../ds/Modal";
import type { Team, TeamMember } from "../api";
import { FIELD_CLASS, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from "../styles";
import { composeFlow, createFlow, flowErrorText } from "./api";
import type { Flow } from "./flow-types";
import { FlowMentions, resolveMentions, teamAgents } from "./FlowMentions";

type Build = { summary: string; mode: "model" | "rules"; warning?: string };
type Props = {
  team: Team;
  members: TeamMember[];
  initialDescription?: string;
  onClose: () => void;
  onCreated: (flow: Flow, build: Build) => void;
};

type Trigger = "manual" | "schedule" | "github";
type GitHubEvent = "pull_request" | "issues" | "both";
type Stage = "idle" | "composing" | "saving" | "scheduling" | "done";
const REPOSITORY = /^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*\/(?!\.{1,2}$)[a-zA-Z0-9._-]+$/;

export function FlowComposer({ team, members, initialDescription, onClose, onCreated }: Props) {
  return <ComposerForm key={team.id} team={team} members={members} initialDescription={initialDescription}
    onClose={onClose} onCreated={onCreated} />;
}

function ComposerForm({ team, members, initialDescription = "", onClose, onCreated }: Props) {
  const { t } = useTranslation("workspace");
  const { t: common } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const uid = useId();
  const [description, setDescription] = useState(initialDescription);
  const [trigger, setTrigger] = useState<Trigger>("manual");
  const [time, setTime] = useState("09:00");
  const [repository, setRepository] = useState("");
  const [event, setEvent] = useState<GitHubEvent>("both");
  const [stage, setStage] = useState<Stage>("idle");
  const [error, setError] = useState("");
  const request = useRef(0);
  const agents = useMemo(() => teamAgents(team.id, members), [team.id, members]);
  const resolved = useMemo(() => resolveMentions(description, agents), [description, agents]);
  const repoValid = REPOSITORY.test(repository.trim());
  const busy = stage !== "idle";
  const canClose = stage === "idle" || stage === "composing";
  const canBuild = !busy && !!description.trim() && !resolved.issue
    && (trigger !== "schedule" || !!time) && (trigger !== "github" || repoValid);

  useLayoutEffect(() => {
    setStage("idle");
    setError("");
    return () => { request.current++; };
  }, [apiToken]);

  function close() {
    if (!canClose) return;
    request.current++;
    onClose();
  }

  async function build() {
    if (!canBuild) return;
    const seq = ++request.current;
    const input = { team_id: team.id, description: description.trim() };
    setError("");
    setStage("composing");
    let flow: Flow;
    let result: Build;
    try {
      const draft = await composeFlow(apiToken, { ...input, agent_ids: resolved.matches.map((m) => m.id) });
      if (seq !== request.current) return;
      result = { mode: draft.mode, summary: draft.summary };
      setStage("saving");
      flow = await createFlow(apiToken, {
        ...input, name: draft.name, definition: draft.definition,
        ...(trigger === "github" ? { github: { repository: repository.trim(), event } } : {}),
      });
    } catch (err) {
      if (seq !== request.current) return;
      setStage("idle");
      setError(flowErrorText(err, (key, options) => t(key, { defaultValue: key, ...options })));
      return;
    }
    if (seq !== request.current) return;
    // 此时流程已落库；调度失败也要交给详情页，不能回到可重复创建的表单。
    if (trigger === "schedule") {
      setStage("scheduling");
      try {
        const saved = await window.agenticxDesktop.saveAutomationTask({
          id: `flow-${team.id}-${flow.flow_id}`,
          name: flow.name,
          prompt: "",
          enabled: true,
          createdAt: new Date().toISOString(),
          frequency: { type: "daily", time, days: [1, 2, 3, 4, 5, 6, 7] },
          action: { type: "run_flow", team_id: team.id, flow_id: flow.flow_id, flow_name: flow.name },
        });
        if (!saved?.ok) throw new Error(saved?.error);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        result.warning = [t("teams.flows.composer.scheduleFailed"), detail].filter(Boolean).join(" ");
      }
    }
    if (seq !== request.current) return;
    setStage("done");
    onCreated(flow, result);
  }

  if (stage === "done") return null;

  const triggers = [
    { id: "manual", icon: <Play size={15} />, title: t("teams.flows.composer.manual"), hint: t("teams.flows.composer.manualHint") },
    { id: "schedule", icon: <Clock size={15} />, title: t("teams.flows.composer.schedule"), hint: t("teams.flows.composer.scheduleHint") },
    {
      id: "github", title: t("teams.flows.composer.github"), hint: t("teams.flows.composer.githubHint"),
      icon: <img alt="" className="size-4 invert [html[data-theme=light]_&]:invert-0" src={githubIcon} />,
    },
  ] as const;

  return (
    <Modal open panelClassName="w-full max-w-[min(94vw,760px)] bg-surface-popover">
      <div role="dialog" aria-modal="true" aria-labelledby={uid} className="flex max-h-[calc(100vh-4rem)] flex-col text-[13px]"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.stopPropagation(); close(); }
        }}>
        <header className="flex items-center justify-between px-1">
          <h2 id={uid} className="text-base font-semibold text-text-strong">{t("teams.flows.composer.title")}</h2>
          <button type="button" aria-label={common("close")} disabled={!canClose} onClick={close}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-text-muted hover:bg-surface-hover hover:text-text-strong disabled:opacity-40">
            <X size={18} />
          </button>
        </header>
        <div className="min-h-0 space-y-5 overflow-y-auto px-1 py-5">
          <FlowMentions agents={agents} resolved={resolved} value={description} disabled={busy}
            onChange={(value) => { setDescription(value); setError(""); }} />
          <fieldset disabled={busy} onChange={() => setError("")}>
            <legend className="mb-2 font-medium text-text-primary">{t("teams.flows.composer.trigger")}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {triggers.map(({ id, title, icon, hint }) => (
                <label key={id} className="min-w-0 cursor-pointer">
                  <input type="radio" className="peer sr-only" name={`${uid}-trigger`} aria-label={title}
                    checked={trigger === id} onChange={() => setTrigger(id)} />
                  <span className="block h-full rounded-xl border border-border px-3 py-2.5 text-text-primary transition hover:bg-surface-hover peer-checked:border-text-strong peer-checked:bg-surface-cardStrong peer-focus-visible:ring-1 peer-focus-visible:ring-text-strong">
                    <span className="flex items-center gap-1.5 font-medium text-text-strong">{icon}{title}</span>
                    <span className="mt-1 block text-xs text-text-muted">{hint}</span>
                  </span>
                </label>
              ))}
            </div>
            {trigger === "schedule" && (
              <label className="mt-3 flex items-center gap-3 text-text-muted">
                {t("teams.flows.composer.time")}
                <input type="time" required value={time} onChange={(e) => setTime(e.target.value)}
                  className="rounded-lg border border-border bg-surface-card px-3 py-1.5 text-text-primary" />
              </label>
            )}
            {trigger === "github" && (
              <div className="mt-3 space-y-2 text-text-muted">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label>{t("teams.flows.composer.repository")}
                    <input required className={FIELD_CLASS} placeholder="owner/repo" value={repository} spellCheck={false}
                      aria-invalid={!!repository && !repoValid} onChange={(e) => setRepository(e.target.value)} />
                  </label>
                  <label>{t("teams.flows.composer.event")}
                    <select className={FIELD_CLASS} value={event} onChange={(e) => setEvent(e.target.value as GitHubEvent)}>
                      <option value="both">{t("teams.flows.composer.both")}</option>
                      <option value="pull_request">{t("teams.flows.composer.pr")}</option>
                      <option value="issues">{t("teams.flows.composer.issues")}</option>
                    </select>
                  </label>
                </div>
                {repository && !repoValid && <p role="alert" className="text-xs text-status-error">{t("teams.flows.composer.invalidRepo")}</p>}
                <p className="text-xs">{t("teams.flows.composer.githubNote")}</p>
              </div>
            )}
          </fieldset>
        </div>
        <footer className="-mx-4 flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 pt-3.5">
          {error && <p role="alert" className="mr-auto max-h-20 overflow-y-auto break-words text-xs text-status-error">{error}</p>}
          <button type="button" className={SECONDARY_BUTTON_CLASS} disabled={!canClose} onClick={close}>{common("cancel")}</button>
          <button type="button" className={PRIMARY_BUTTON_CLASS} disabled={!canBuild} onClick={() => void build()}>
            <Sparkles size={14} />
            <span aria-live="polite">{stage === "idle" ? t("teams.flows.composer.build") : t(`teams.flows.composer.${stage}`)}</span>
          </button>
        </footer>
      </div>
    </Modal>
  );
}
