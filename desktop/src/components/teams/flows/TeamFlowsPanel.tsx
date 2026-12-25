import { Bot, ChevronRight, Ellipsis, LockKeyhole, Plus, Share2, Trash2, Workflow } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TeamFlowShare } from "../../../../electron/collab-room-client";
import { useAppStore } from "../../../store";
import type { AutomationTask } from "../../automation/types";
import { Modal } from "../../ds/Modal";
import { ThemedAvatarImage } from "../../ds/ThemedAvatarImage";
import { TEAM_SPACE_ACTOR, type Team, type TeamMember } from "../api";
import { isAdmin } from "../permissions";
import type { TeamNotice } from "../TeamMembersPanel";
import { DANGER_BUTTON_CLASS, MODAL_PANEL_CLASS, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from "../styles";
import { deleteFlow, flowErrorText, isFlowApiError, isFlowRouteMissing, listFlowRuns, listFlows } from "./api";
import { FlowComposer } from "./FlowComposer";
import { FlowDetail } from "./FlowDetail";
import { SharedFlowDetail, ShareFlowDialog, useFlowShares } from "./FlowSharing";
import type { Flow, FlowBuild, FlowRun, FlowTrigger } from "./flow-types";

type Props = { team: Team; members: TeamMember[]; onNotice: (notice: TeamNotice) => void };
type Scope = "all" | "mine" | "received";
type Page =
  | { kind: "list" }
  | { kind: "local"; flow: Flow; build?: FlowBuild }
  | { kind: "received"; id: string; account: number };

function useLibrary(token: string, teamId: string) {
  const [revision, refresh] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable" | "error">("loading");
  const [flows, setFlows] = useState<Flow[]>([]);
  const [latest, setLatest] = useState<Map<string, FlowRun> | null>(new Map());
  const [tasks, setTasks] = useState<AutomationTask[] | null>([]);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    listFlows(token, teamId).then((items) => {
      if (cancelled) return;
      setFlows(items.filter((flow) => flow.team_id === teamId).reverse());
      setStatus("ready");
    }, (error) => {
      if (!cancelled) setStatus(isFlowRouteMissing(error) ? "unavailable" : "error");
    });
    listFlowRuns(token, teamId).then((runs) => {
      if (cancelled) return;
      const byFlow = new Map<string, FlowRun>();
      // Studio orders runs by creation time, newest first.
      for (const run of runs) {
        if (run.team_id === teamId && !byFlow.has(run.flow_id)) byFlow.set(run.flow_id, run);
      }
      setLatest(byFlow);
    }).catch(() => { if (!cancelled) setLatest(null); });
    window.agenticxDesktop?.loadAutomationTasks?.().then((result) => {
      if (cancelled) return;
      setTasks(result.ok ? result.tasks.filter((task) => task.action?.team_id === teamId) : null);
    }).catch(() => { if (!cancelled) setTasks(null); });
    return () => { cancelled = true; };
  }, [token, teamId, revision]);

  return { flows, status, latest, tasks, reload: () => refresh((value) => value + 1) };
}

function AgentStack({ flow, members, share }: { flow?: Flow; members: TeamMember[]; share?: TeamFlowShare }) {
  const { t } = useTranslation("workspace");
  const avatars = useAppStore((s) => s.avatars);
  const agents = new Map<string, { name: string; image?: string }>();
  for (const node of flow?.definition.nodes ?? []) {
    if (node.type !== "role_step") continue;
    const member = members.find((m) => m.member_kind === "agent" && m.member_id === node.config.agent_id);
    if (!member) continue;
    const avatar = avatars.find((a) => a.id === member.avatar_id);
    agents.set(member.member_id, { name: member.role_name || avatar?.name || member.role_key, image: avatar?.avatarUrl });
  }
  for (const { role } of share?.steps ?? []) if (role) agents.set(role, { name: role });
  if (!agents.size && (share || flow?.definition.nodes.some((node) => node.type === "prompt"))) {
    agents.set("assistant", { name: t("teams.flows.library.assistant") });
  }
  const items = Array.from(agents.values());
  if (!items.length) return <>—</>;
  const prefix = items.length > 1 ? items.reduce((prefix, { name }) => {
    while (prefix && !name.startsWith(prefix)) prefix = prefix.slice(0, -1);
    return prefix;
  }, items[0].name) : "";
  return (
    <span className="inline-flex max-w-full items-center align-middle" title={items.map((a) => a.name).join(" · ")}>
      {items.slice(0, 3).map(({ name, image }, i) => (
        <span key={i} className="inline-flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-surface-cardSolid text-[10px] font-medium text-text-primary [&:not(:first-child)]:ml-1">
          {image ? <ThemedAvatarImage src={image} alt={name} className="size-full object-cover" />
            : name ? <span aria-label={name}>{Array.from(name.slice(prefix.length) || name).slice(0, 2).join("")}</span> : <Bot size={14} />}
        </span>
      ))}
      {items.length > 3 && <span className="ml-1 text-xs">+{items.length - 3}</span>}
    </span>
  );
}

export function TeamFlowsPanel({ team, members, onNotice }: Props) {
  const { t } = useTranslation("workspace");
  const { t: common } = useTranslation("common");
  const token = useAppStore((s) => s.apiToken);
  const openSettings = useAppStore((s) => s.openSettings);
  const admin = isAdmin(team, TEAM_SPACE_ACTOR);
  const library = useLibrary(token, team.id);
  const shared = useFlowShares();
  const [scope, setScope] = useState<Scope>("all");
  const [page, setPage] = useState<Page>({ kind: "list" });
  const [composer, setComposer] = useState<string | null>(null);
  const [menu, setMenu] = useState<string>();
  const [sharing, setSharing] = useState<Flow>();
  const [pendingDelete, setPendingDelete] = useState<Flow>();
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    setSharing(undefined);
    setMenu(undefined);
    setPage((current) => current.kind === "received" ? { kind: "list" } : current);
    setComposer(null);
  }, [shared.accountVersion]);

  const schedule = (flow: Flow) => library.tasks?.find((task) => task.enabled && task.action?.flow_id === flow.flow_id)
    ?? library.tasks?.find((task) => task.action?.flow_id === flow.flow_id);
  const trigger = (flow: Flow): FlowTrigger => flow.github ? "github" : schedule(flow) ? "schedule" : "manual";
  const label = (flow: Flow) => {
    const task = schedule(flow);
    if (!flow.github && library.tasks === null) return t("teams.flows.detail.unknown");
    const source = t(`teams.flows.detail.${trigger(flow)}`);
    if (!task || flow.github) return source;
    if (!task.enabled) return `${source} · ${t("teams.flows.library.paused")}`;
    return task.frequency.type === "daily" ? `${source} ${task.frequency.time}` : source;
  };
  const back = () => {
    setPage({ kind: "list" });
    library.reload();
    shared.reload();
  };
  const afterDelete = async (flow: Flow) => {
    const id = `flow-${team.id}-${flow.flow_id}`;
    // Do not remove independently created automations, even for the same flow.
    try {
      const result = await window.agenticxDesktop?.loadAutomationTasks?.();
      if (result && !result.ok) throw new Error();
      if (result?.tasks.some((task) => task.id === id && task.action?.team_id === team.id && task.action.flow_id === flow.flow_id)) {
        if (!(await window.agenticxDesktop.deleteAutomationTask(id)).ok) throw new Error();
      }
    } catch {
      if (mounted.current) onNotice({ kind: "warn", text: t("teams.flows.library.cleanupError") });
    }
    if (mounted.current) back();
  };
  async function remove() {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await deleteFlow(token, team.id, pendingDelete.flow_id);
      if (mounted.current) {
        setPendingDelete(undefined);
        onNotice({ kind: "ok", text: t("teams.flows.deleted") });
      }
      await afterDelete(pendingDelete);
    } catch (err) {
      if (mounted.current) setDeleteError(isFlowApiError(err)
        ? flowErrorText(err, (key) => t(key, { defaultValue: key })) : t("teams.flows.deleteFailed"));
    } finally {
      if (mounted.current) setDeleting(false);
    }
  }

  if (page.kind === "local") {
    return <FlowDetail key={page.flow.flow_id} flow={page.flow} members={members} canEdit={admin}
      triggerLabel={label(page.flow)} build={page.build} onBack={back} onNotice={onNotice}
      onDeleted={() => void afterDelete(page.flow)} />;
  }
  const received = shared.shares.filter((item) => !item.mine);
  const snapshot = page.kind === "received" && page.account === shared.accountVersion
    ? received.find((item) => item.id === page.id) : undefined;
  const local = library.status !== "ready" || scope === "received" ? []
    : library.flows.filter((flow) => scope === "all" || flow.created_by === TEAM_SPACE_ACTOR);
  const incoming = scope === "mine" ? [] : received;
  const canCreate = admin && library.status === "ready";
  const empty = !local.length && !incoming.length;
  const loading = (scope !== "received" && library.status === "loading") || (scope !== "mine" && shared.loading);
  const newButton = canCreate && (
    <button type="button" className={PRIMARY_BUTTON_CLASS} onClick={() => setComposer("")}>
      <Plus size={15} />{t("teams.flows.newFlow")}
    </button>
  );
  const actionClass = "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left hover:bg-surface-hover";
  return (
    <section className="min-w-0 text-[13px] text-text-primary [container-type:inline-size]">
      {snapshot ? (
        <SharedFlowDetail share={snapshot} onBack={back} onReuse={canCreate ? setComposer : undefined} />
      ) : (
        <>
          <header className="mb-3 flex items-center justify-between">
            <h2 className="text-[19px] font-semibold tracking-tight text-text-strong">{t("teams.flows.title")}</h2>
            {newButton}
          </header>
          <div className="mb-5 flex gap-5">
            {(["all", "mine", "received"] as const).map((id) => (
              <button type="button" key={id} aria-pressed={scope === id}
                className="border-b-2 border-transparent py-2 text-text-muted hover:text-text-strong aria-pressed:border-current aria-pressed:font-medium aria-pressed:text-text-strong"
                onClick={() => { setScope(id); if (id !== "mine") shared.reload(); }}>
                {t(`teams.flows.library.${id}`)}
              </button>
            ))}
          </div>
          {!admin && scope !== "received" && <p className="mb-3 text-xs text-text-muted">{t("teams.flows.readOnly")}</p>}
          {scope !== "received" && (library.status === "unavailable" || library.status === "error") && (
            <div className="mb-3 flex items-center gap-2 text-text-muted">
              {library.status === "unavailable" ? t("teams.flows.unavailable") : t("teams.flows.loadFailed")}
              <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={library.reload}>{common("retry")}</button>
            </div>
          )}
          {scope !== "mine" && shared.error && (
            <div className="mb-3 flex items-center gap-2 text-text-muted">
              {shared.error}<button type="button" className={SECONDARY_BUTTON_CLASS} onClick={shared.reload}>{common("retry")}</button>
            </div>
          )}
          {!!local.length && !library.latest && <p className="text-xs text-text-muted">{t("teams.flows.library.historyError")}</p>}
          {!!local.length && !library.tasks && <p className="text-xs text-text-muted">{t("teams.flows.library.scheduleError")}</p>}
          {empty && loading ? <p className="py-10 text-center text-text-muted">{common("loading")}</p>
            : empty && scope === "received" && !shared.loggedIn ? (
              <div className="py-20 text-center">
                <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => openSettings("account")}>
                  {t("teams.flows.library.signIn")}
                </button>
              </div>
            ) : empty && (library.status === "ready" || scope === "received") && !(shared.error && scope === "received") ? (
              <div className="flex min-h-[260px] flex-col items-center justify-center gap-2 py-10 text-center">
                <Workflow className="mb-2 text-text-muted" size={32} strokeWidth={1.4} />
                <p className="font-medium text-text-strong">{scope === "received" ? t("teams.flows.library.emptyReceived")
                  : scope === "mine" ? t("teams.flows.library.emptyMine") : t("teams.flows.empty")}</p>
                {scope !== "received" && canCreate && <p className="text-text-muted">{t("teams.flows.subtitle")}</p>}
              </div>
            ) : null}
          {!empty && (
            <table aria-label={t("teams.flows.listTitle")} className="w-full table-fixed text-left text-xs text-text-muted">
              <thead className="[&_th]:px-2 [&_th]:py-3 [&_th]:font-normal">
                <tr>
                  <th>{t("teams.flows.library.name")}</th>
                  <th className="w-[13%] [@container(max-width:570px)]:hidden">{t("teams.flows.library.agents")}</th>
                  <th className="w-[16%] [@container(max-width:660px)]:hidden">{t("teams.flows.library.scope")}</th>
                  <th className="w-[19%] [@container(max-width:570px)]:w-[108px]">{t("teams.flows.composer.trigger")}</th>
                  <th className="w-[18%] [@container(max-width:480px)]:hidden">{t("teams.flows.library.recent")}</th>
                  <th className="w-12 text-center">{t("teams.flows.library.actions")}</th>
                </tr>
              </thead>
              <tbody className="[&_td]:px-2 [&_td]:py-3">
                {local.map((flow) => {
                  const run = library.latest?.get(flow.flow_id);
                  const open = () => setPage({ kind: "local", flow });
                  return (
                    <tr key={flow.flow_id} className="cursor-pointer border-t border-border hover:bg-surface-hover" onClick={open}>
                      <td>
                        <button type="button" title={flow.name} className="flex w-full items-center gap-2 text-left text-[13px] font-medium text-text-strong">
                          <Workflow size={16} className="shrink-0 text-text-muted" /><span className="truncate">{flow.name}</span>
                        </button>
                      </td>
                      <td className="[@container(max-width:570px)]:hidden"><AgentStack flow={flow} members={members} /></td>
                      <td className="[@container(max-width:660px)]:hidden">
                        <span className="inline-flex items-center gap-1"><LockKeyhole size={12} />{t("teams.flows.library.local")}</span>
                      </td>
                      <td><span title={flow.github_error ?? label(flow)} className={`block truncate ${flow.github_error ? "text-status-warning" : ""}`}>{label(flow)}</span></td>
                      <td className="[@container(max-width:480px)]:hidden">
                        {run ? <><span>{t(`teams.flows.run.statusNames.${run.status}`)}</span>
                          <time dateTime={run.created_at} className="block truncate text-[11px] text-text-faint">{new Date(run.created_at).toLocaleString()}</time></> : "—"}
                      </td>
                      <td className="relative text-center" onClick={(e) => e.stopPropagation()}
                        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMenu(undefined); }}
                        onKeyDown={(e) => { if (e.key === "Escape") setMenu(undefined); }}>
                        {admin ? (
                          <>
                            <button type="button" aria-label={t("teams.flows.library.more")} aria-expanded={menu === flow.flow_id}
                              className="agx-topbar-btn agx-topbar-btn--icon-only"
                              onClick={() => setMenu(menu === flow.flow_id ? undefined : flow.flow_id)}><Ellipsis size={16} /></button>
                            {menu === flow.flow_id && (
                              <div className="absolute right-1 top-[80%] z-20 w-40 rounded-xl border border-border bg-[var(--surface-popover)] p-1 text-[13px] text-text-primary shadow-lg">
                                {shared.loggedIn && <button type="button" className={actionClass}
                                  onClick={() => { setMenu(undefined); setSharing(flow); }}>
                                  <Share2 size={14} />{t("teams.flows.library.share")}
                                </button>}
                                <button type="button" className={`${actionClass} text-status-error`}
                                  onClick={() => { setMenu(undefined); setDeleteError(""); setPendingDelete(flow); }}>
                                  <Trash2 size={14} />{t("teams.flows.delete")}
                                </button>
                              </div>
                            )}
                          </>
                        ) : <ChevronRight size={15} />}
                      </td>
                    </tr>
                  );
                })}
                {incoming.map((share) => (
                  <tr key={`share-${share.id}`} className="cursor-pointer border-t border-border hover:bg-surface-hover"
                    onClick={() => setPage({ kind: "received", id: share.id, account: shared.accountVersion })}>
                    <td><button type="button" className="flex w-full items-center gap-2 text-left text-[13px] text-text-strong">
                      <Share2 size={15} className="shrink-0 text-text-muted" />
                      <span className="min-w-0"><span className="block truncate font-medium">{share.name}</span>
                        <span className="block truncate text-[11px] text-text-muted">{share.author_name} · {share.team_name}</span></span>
                    </button></td>
                    <td className="[@container(max-width:570px)]:hidden"><AgentStack share={share} members={[]} /></td>
                    <td className="truncate [@container(max-width:660px)]:hidden">{t("teams.flows.sharing.readOnly")}</td>
                    <td>{t(`teams.flows.detail.${share.trigger_type}`)}</td>
                    <td className="[@container(max-width:480px)]:hidden">—</td>
                    <td><ChevronRight size={15} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      {composer !== null && canCreate && (
        <FlowComposer team={team} members={members} initialDescription={composer} onClose={() => setComposer(null)}
          onCreated={(flow, build) => {
            setComposer(null);
            setScope("all");
            setPage({ kind: "local", flow, build });
            library.reload();
          }} />
      )}
      {sharing && shared.loggedIn && (
        <ShareFlowDialog key={shared.accountVersion} flow={sharing} members={members} trigger={trigger(sharing)}
          onClose={() => setSharing(undefined)}
          onShared={() => {
            setSharing(undefined);
            shared.reload();
            onNotice({ kind: "ok", text: t("teams.flows.library.shared") });
          }} />
      )}
      <Modal open={!!pendingDelete} title={t("teams.flows.delete")} panelClassName={MODAL_PANEL_CLASS}
        onClose={() => { if (!deleting) setPendingDelete(undefined); }}
        footer={<div className="flex justify-end gap-2">
          <button type="button" className={SECONDARY_BUTTON_CLASS} disabled={deleting} onClick={() => setPendingDelete(undefined)}>{common("cancel")}</button>
          <button type="button" className={DANGER_BUTTON_CLASS} disabled={deleting} onClick={() => void remove()}>{common("delete")}</button>
        </div>}>
        <p>{t("teams.flows.deleteBody", { name: pendingDelete?.name ?? "" })}</p>
        {deleteError && <p role="alert" className="text-status-error">{deleteError}</p>}
      </Modal>
    </section>
  );
}
