import { ChevronLeft, ChevronRight, Play, Search, Trash2, Workflow } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../../store";
import { Modal } from "../../ds/Modal";
import type { TeamMember } from "../api";
import { DANGER_BUTTON_CLASS, FIELD_CLASS, MODAL_PANEL_CLASS, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS, SMALL_BUTTON_CLASS } from "../styles";
import type { TeamNotice } from "../TeamMembersPanel";
import {
  cancelFlowRun, decideFlowRun, deleteFlow, flowErrorText, getFlowRun, isFlowNotFound, isFlowRunNotActive,
  isFlowRunNotFound, isFlowRunNotWaiting, listFlowRuns, startFlowRun,
} from "./api";
import type { Flow, FlowRun, FlowRunStatus } from "./flow-types";
import { FlowPreview } from "./FlowPreview";
import { isFlowRunTerminal } from "./run-poller";
import { useFlowRun } from "./useFlowRun";

const FlowCanvas = lazy(() => import("./FlowCanvas").then((module) => ({ default: module.FlowCanvas })));
const STATUSES: FlowRunStatus[] = ["running", "waiting_human", "succeeded", "failed", "returned", "cancelled"];
const ROW = "grid grid-cols-2 items-center gap-x-3 gap-y-1 px-2 py-3 text-left text-xs [@container(min-width:560px)]:grid-cols-[minmax(0,1fr)_80px_94px_150px]";

type Props = {
  flow: Flow;
  members: TeamMember[];
  canEdit: boolean;
  onBack: () => void;
  onDeleted: () => void;
  onNotice: (notice: TeamNotice) => void;
  triggerLabel: string;
  build?: { summary: string; mode: "model" | "rules"; warning?: string };
};

function RunResults({ run, canEdit, busy, act }: {
  run: FlowRun;
  canEdit: boolean;
  busy: boolean;
  act: (decision?: { approved: boolean; comment: string }) => void;
}) {
  const { t } = useTranslation("workspace");
  const [comment, setComment] = useState("");
  const name = (id: string) => {
    const node = run.definition.nodes.find((item) => item.id === id);
    if (node?.name?.trim() && node.name.trim() !== id) return node.name.trim();
    return node ? t(`teams.flows.node.typeNames.${node.type}`) : t("teams.flows.detail.step");
  };
  const waiting = run.status === "waiting_human";
  const summary = run.definition.nodes.find((node) => node.id === run.current_node_id)?.config.summary;

  return (
    <div className="space-y-3 rounded-lg bg-surface-card p-3 text-xs leading-relaxed text-text-muted [overflow-wrap:anywhere]">
      {run.event_context && <p className="whitespace-pre-wrap">{run.event_context}</p>}
      {run.error && <p className="text-[var(--status-error)]">{t("teams.flows.run.failed", { message: run.error.message })}</p>}
      {Object.entries(run.node_runs).map(([id, result]) => (
        <div key={id}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-text-strong">{name(id)}</span>
            <span>{t(`teams.flows.run.nodeStatusNames.${result.status}`)}</span>
            {result.attempts > 1 && <span>{t("teams.flows.run.attempts", { count: result.attempts })}</span>}
          </div>
          {result.output_summary && <p className="mt-1 whitespace-pre-wrap text-[13px] text-text-primary">{result.output_summary}</p>}
          {result.decision && <p>{result.decision.approved ? t("teams.flows.run.approve") : t("teams.flows.run.reject")} {result.decision.comment}</p>}
        </div>
      ))}
      {run.returns.length > 0 && (
        <div>
          <h5 className="font-medium text-text-strong">{t("teams.flows.run.returns")}</h5>
          {run.returns.map((item, index) => (
            <p key={index}>
              {name(item.from_node_id)}{item.to_node_id && ` → ${name(item.to_node_id)}`} ·{" "}
              {item.reason === "rejected" ? t("teams.flows.run.nodeStatusNames.rejected") : t("teams.flows.detail.conditionFalse")} {item.comment}
            </p>
          ))}
        </div>
      )}
      {run.artifact_refs.length > 0 ? (
        <div>
          <h5 className="font-medium text-text-strong">{t("teams.flows.run.artifacts")}</h5>
          {run.artifact_refs.map((artifact) => (
            <p key={artifact.artifact_id} className="flex flex-wrap gap-x-3">
              <span>{artifact.title}</span><span className="font-mono">{artifact.path}</span>
            </p>
          ))}
        </div>
      ) : isFlowRunTerminal(run) && <p>{t("teams.flows.run.noArtifacts")}</p>}
      {!isFlowRunTerminal(run) && (
        <div className="space-y-2 border-t border-border pt-2">
          {run.current_node_id && (
            <p className="font-medium text-text-strong">{waiting
              ? t("teams.flows.run.decisionBody", { node: name(run.current_node_id) })
              : `${t("teams.flows.run.currentNode")}: ${name(run.current_node_id)}`}</p>
          )}
          {waiting && typeof summary === "string" && <p>{summary}</p>}
          {canEdit && waiting && (
            <label className="block">
              {t("teams.flows.run.comment")}
              <input className={FIELD_CLASS} value={comment} disabled={busy}
                placeholder={t("teams.flows.run.commentPlaceholder")} onChange={(e) => setComment(e.target.value)} />
            </label>
          )}
          {canEdit && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button type="button" className={`${SMALL_BUTTON_CLASS} mr-auto`} disabled={busy}
                onClick={() => act()}>{t("teams.flows.canvas.cancelRun")}</button>
              {waiting && (
                <>
                  <button type="button" disabled={busy} className={SECONDARY_BUTTON_CLASS}
                    onClick={() => act({ approved: false, comment: comment.trim() })}>{t("teams.flows.run.reject")}</button>
                  <button type="button" disabled={busy} className={PRIMARY_BUTTON_CLASS}
                    onClick={() => act({ approved: true, comment: comment.trim() })}>{t("teams.flows.run.approve")}</button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RunHistory({ flow, canEdit, started, tabs }: Pick<Props, "flow" | "canEdit"> & {
  started: FlowRun | null;
  tabs: ReactNode;
}) {
  const { t } = useTranslation("workspace");
  const { t: common } = useTranslation("common");
  const token = useAppStore((s) => s.apiToken);
  const { run, track, reset, errorKey } = useFlowRun(token);
  const [runs, setRuns] = useState<FlowRun[]>(started ? [started] : []);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const message = (err: unknown) => flowErrorText(err, (key) => t(key, { defaultValue: key }));

  useEffect(() => {
    let cancelled = false;
    const seed = retry === 0 ? started : null;
    if (seed) track(seed);
    else reset();
    setLoading(true);
    setError("");
    listFlowRuns(token, flow.team_id, flow.flow_id).then((items) => {
      if (cancelled) return;
      // A slow list response must not roll back a run already updated by the poller.
      if (seed) {
        setRuns((current) => [...current.filter((r) => r.run_id === seed.run_id), ...items.filter((r) => r.run_id !== seed.run_id)]);
      } else {
        setRuns(items);
        const active = items.find((item) => !isFlowRunTerminal(item));
        if (active) track(active);
      }
    }).catch((err) => {
      if (!cancelled) setError(flowErrorText(err, (key) => t(key, { defaultValue: key })));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [flow.team_id, flow.flow_id, token, started, retry, reset, track, t]);

  const act = async (decision?: { approved: boolean; comment: string }) => {
    if (!run || busy || !canEdit) return;
    setBusy(true);
    setError("");
    try {
      track(await (decision ? decideFlowRun(token, run.run_id, decision) : cancelFlowRun(token, run.run_id)));
    } catch (err) {
      setError(message(err));
      if (isFlowRunNotFound(err)) {
        reset();
        setRuns((items) => items.filter((item) => item.run_id !== run.run_id));
      } else if (isFlowRunNotWaiting(err) || isFlowRunNotActive(err)) {
        try {
          track(await getFlowRun(token, run.run_id));
        } catch (refreshError) {
          setError(message(refreshError));
          reset();
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const status = (value: FlowRunStatus) => t(`teams.flows.run.statusNames.${value}`);
  const source = (item: FlowRun) => t(`teams.flows.detail.${item.trigger_type ?? "unknown"}`);
  const time = (item: FlowRun) => new Date(item.created_at).toLocaleString();
  const term = query.trim().toLowerCase();
  const visible = runs.filter((item) => {
    if (filter && item.status !== filter) return false;
    return !term || [
      flow.name, item.event_context, status(item.status), source(item), time(item), item.created_at, item.error?.message,
      ...Object.values(item.node_runs).map((node) => node.output_summary),
      ...item.artifact_refs.flatMap((artifact) => [artifact.title, artifact.path]),
    ].join("\n").toLowerCase().includes(term);
  });
  const selectedVisible = run && visible.some((item) => item.run_id === run.run_id);

  useEffect(() => {
    if (!run) return;
    if (errorKey === "runMissing") {
      setError(t("teams.flows.error.runMissing"));
      setRuns((items) => items.filter((item) => item.run_id !== run.run_id));
      reset();
      return;
    }
    // Keep the last snapshot for reopening, but never poll a filtered-out row.
    setRuns((items) => items.map((item) => item.run_id === run.run_id ? run : item));
    if (!selectedVisible) reset();
  }, [run, errorKey, selectedVisible, reset, t]);

  return (
    <div className="min-w-0 space-y-2 [container-type:inline-size]">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {tabs}
        <select aria-label={t("teams.flows.detail.filter")} value={filter} onChange={(e) => setFilter(e.target.value)}
          className="h-8 max-w-full rounded-lg border border-border bg-[var(--surface-popover)] pl-2 pr-3 text-xs text-text-muted">
          <option value="">{t("teams.flows.detail.all")}</option>
          {STATUSES.map((value) => <option key={value} value={value}>{status(value)}</option>)}
        </select>
        <label className="flex h-8 min-w-0 max-w-full items-center gap-2 rounded-lg border border-border px-2 text-text-muted focus-within:border-border-strong">
          <Search size={14} />
          <input type="search" aria-label={t("teams.flows.detail.search")} placeholder={t("teams.flows.detail.search")}
            className="w-40 min-w-0 bg-transparent text-xs text-text-primary outline-none" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      {(error || errorKey) && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-[var(--status-error)]">
          {error || (errorKey === "runMissing" ? t("teams.flows.error.runMissing") : t("teams.flows.loadFailed"))}
          <button type="button" disabled={busy || loading} className={SMALL_BUTTON_CLASS}
            onClick={() => setRetry((value) => value + 1)}>{t("teams.flows.reload")}</button>
        </div>
      )}
      <div className={`${ROW} border-b border-border text-text-muted [@container(max-width:559px)]:hidden`}>
        <span>{t("teams.flows.detail.record")}</span><span>{t("teams.flows.detail.status")}</span>
        <span>{t("teams.flows.detail.source")}</span><span>{t("teams.flows.detail.time")}</span>
      </div>
      {!visible.length && !error && (
        <p className="py-8 text-center text-xs text-text-muted">
          {loading ? common("loading") : runs.length ? t("teams.flows.detail.noMatches") : t("teams.flows.detail.empty")}
        </p>
      )}
      {visible.map((item) => {
        const selected = run?.run_id === item.run_id;
        const label = item.event_context || flow.name;
        return (
          <div key={item.run_id} className="border-b border-border pb-1">
            <button type="button" disabled={busy} aria-expanded={selected}
              className={`${ROW} w-full rounded-lg text-text-muted hover:bg-surface-hover`}
              onClick={() => { if (selected) reset(); else track(item); }}>
              <span className="flex min-w-0 items-center gap-1 text-[13px] text-text-strong">
                <ChevronRight size={14} className={`shrink-0 ${selected ? "rotate-90" : ""}`} />
                <span className="truncate" title={label}>{label}</span>
              </span>
              <span className={item.status === "failed" ? "text-[var(--status-error)]" : item.status === "waiting_human" ? "text-[var(--status-warning)]" : ""}>
                {status(item.status)}
              </span>
              <span>{source(item)}</span><time dateTime={item.created_at}>{time(item)}</time>
            </button>
            {selected && run && <RunResults key={`${run.status}:${run.current_node_id}`} run={run} canEdit={canEdit} busy={busy} act={act} />}
          </div>
        );
      })}
    </div>
  );
}

export function FlowDetail(props: Props) {
  return <DetailView key={`${props.flow.team_id}:${props.flow.flow_id}`} {...props} />;
}

function DetailView({ flow, members, canEdit, onBack, onDeleted, onNotice, triggerLabel, build }: Props) {
  const { t } = useTranslation("workspace");
  const { t: common } = useTranslation("common");
  const token = useAppStore((s) => s.apiToken);
  const [view, setView] = useState<"history" | "config" | "editor">(build ? "config" : "history");
  const [started, setStarted] = useState<FlowRun | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const submit = async (action: "delete" | "run") => {
    if (!canEdit || busy) return;
    setBusy(true);
    setError("");
    try {
      if (action === "delete") {
        await deleteFlow(token, flow.team_id, flow.flow_id);
        if (!mounted.current) return;
        onNotice({ kind: "ok", text: t("teams.flows.deleted") });
        onDeleted();
      } else {
        const result = await startFlowRun(token, flow.team_id, flow.flow_id);
        if (!mounted.current) return;
        setStarted(result);
        setView("history");
      }
    } catch (err) {
      if (!mounted.current) return;
      if (action === "delete" && isFlowNotFound(err)) onDeleted();
      else setError(flowErrorText(err, (key) => t(key, { defaultValue: key })));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  if (view === "editor" && canEdit) {
    return (
      <Suspense fallback={<p className="text-xs text-text-muted">{common("loading")}</p>}>
        <FlowCanvas flow={flow} members={members} canEdit={canEdit} onBack={onBack} onDeleted={onDeleted} onNotice={onNotice} />
      </Suspense>
    );
  }

  const tabs = (
    <div className="mr-auto flex gap-5">
      {(["history", "config"] as const).map((id) => (
        <button key={id} type="button" aria-pressed={id === view}
          className={`border-b-2 py-2 ${id === view ? "border-current font-medium text-text-strong" : "border-transparent text-text-muted hover:text-text-strong"}`}
          onClick={() => { setView(id); if (id === "config") setStarted(null); }}>
          {t(`teams.flows.detail.${id}`)}
        </button>
      ))}
    </div>
  );

  return (
    <section className="min-w-0 space-y-4 text-[13px] text-text-primary [overflow-wrap:anywhere]">
      <button type="button" className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text-strong"
        disabled={busy} onClick={onBack}><ChevronLeft size={14} />{t("teams.flows.canvas.back")}</button>
      <div className="flex flex-wrap items-center gap-2">
        <Workflow size={17} className="shrink-0 text-text-muted" />
        <h4 className="min-w-0 text-base font-semibold text-text-strong">{flow.name}</h4>
        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-text-muted">{triggerLabel}</span>
        {canEdit && (
          <div className="ml-auto flex items-center gap-2">
            <button type="button" className="agx-topbar-btn agx-topbar-btn--icon-only" disabled={busy}
              aria-label={t("teams.flows.delete")} title={t("teams.flows.delete")} onClick={() => { setError(""); setConfirm(true); }}>
              <Trash2 size={15} />
            </button>
            <button type="button" className={PRIMARY_BUTTON_CLASS} disabled={busy} onClick={() => void submit("run")}>
              <Play size={14} />{busy && !confirm ? t("teams.flows.detail.starting") : t("teams.flows.detail.run")}
            </button>
          </div>
        )}
      </div>
      {!canEdit && <p className="text-xs text-text-muted">{t("teams.flows.canvas.readOnlyHint")}</p>}
      {!confirm && error && <p role="alert" className="text-[var(--status-error)]">{error}</p>}
      {build?.warning && <p role="alert" className="text-[var(--status-warning)]">{build.warning}</p>}
      {flow.github_error && flow.github_error !== build?.warning && <p role="alert" className="text-[var(--status-warning)]">{flow.github_error}</p>}
      {view === "history" ? (
        <RunHistory key={started?.run_id} flow={flow} started={started} canEdit={canEdit} tabs={tabs} />
      ) : (
        <div className="space-y-3">
          {tabs}
          {build ? (
            <>
              <p className="ml-auto w-fit max-w-[92%] whitespace-pre-wrap rounded-xl rounded-tr-sm bg-[var(--chat-clean-user-bg)] px-3 py-2 text-[15px] leading-relaxed">{flow.description}</p>
              <p className="w-fit max-w-[92%] whitespace-pre-wrap rounded-xl bg-[var(--chat-im-assistant-bg)] px-3 py-2 text-[15px] leading-relaxed">{build.summary}</p>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-text-strong">{t("teams.flows.created")}</span>
                <span className="text-xs text-text-muted">{t(`teams.flows.detail.${build.mode}`)}</span>
              </div>
            </>
          ) : flow.description && <p className="whitespace-pre-wrap leading-relaxed text-text-muted">{flow.description}</p>}
          {flow.github && <p className="text-xs text-text-muted">{flow.github.repository} · {t(`teams.flows.detail.events.${flow.github.event}`)}</p>}
          <FlowPreview definition={flow.definition} members={members} />
          {canEdit && (
            <div className="flex justify-end">
              <button type="button" disabled={busy} className={SMALL_BUTTON_CLASS}
                onClick={() => setView("editor")}>{t("teams.flows.detail.editor")}</button>
            </div>
          )}
        </div>
      )}
      <Modal open={confirm && canEdit} title={t("teams.flows.delete")} panelClassName={MODAL_PANEL_CLASS}>
        <div role="dialog" aria-modal="true" aria-label={t("teams.flows.delete")} className="space-y-3"
          onKeyDown={(event) => { if (event.key === "Escape" && !busy) { setConfirm(false); setError(""); } }}>
          <p>{t("teams.flows.deleteBody", { name: flow.name })}</p>
          {error && <p role="alert" className="text-[var(--status-error)]">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" autoFocus disabled={busy} className={SECONDARY_BUTTON_CLASS}
              onClick={() => { setConfirm(false); setError(""); }}>{common("cancel")}</button>
            <button type="button" disabled={busy} className={DANGER_BUTTON_CLASS}
              onClick={() => void submit("delete")}>{common("delete")}</button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
