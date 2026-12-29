import { ChevronLeft, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TeamFlowShare, TeamFlowShareInput } from "../../../../electron/collab-room-client";
import { Modal } from "../../ds/Modal";
import type { TeamMember } from "../api";
import { FIELD_CLASS, MODAL_PANEL_CLASS, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS, SMALL_BUTTON_CLASS } from "../styles";
import type { Flow, FlowTrigger } from "./flow-types";

type Result<T> = { ok: boolean; data?: T; error?: string };

function useShareError(error?: string) {
  const { t } = useTranslation("workspace");
  if (error === undefined) return "";
  switch (error) {
    case "enterprise-login-required":
    case "企业登录已失效，请重新登录":
    case "未登录企业账号，无法加载云房间": return t("collab.loginFirst");
    case "无权执行该团队操作": return t("teams.shared.denied");
    case "你已被移出该房间": return t("collab.revoked");
    case "房间不存在":
    case "团队或关联对象不存在": return t("teams.shared.missing");
    case "流程分享参数无效": return t("teams.flows.sharing.invalid");
    case "云房间服务暂时不可用": return t("collab.unavailable");
    default: return error || t("teams.shared.failed");
  }
}

function useShareList<T>(request: (() => Promise<Result<T>>) | undefined, accountVersion = 0) {
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const [response, setResponse] = useState<{ accountVersion: number; revision: number; result: Result<T> }>();
  useEffect(() => {
    if (!request) {
      setResponse(undefined);
      return;
    }
    let cancelled = false;
    const receive = (result: Result<T>) => {
      if (!cancelled) setResponse({ accountVersion, revision, result });
    };
    void request().then(receive, () => receive({ ok: false }));
    return () => { cancelled = true; };
  }, [request, accountVersion, revision]);

  // Never render a previous account's data, even before the new effect runs.
  const current = request && response?.accountVersion === accountVersion ? response : undefined;
  const loading = !!request && current?.revision !== revision;
  const result = current?.result;
  const error = useShareError(!loading && result && !result.ok ? result.error ?? "" : undefined);
  return { data: result?.ok ? result.data : undefined, loading, error, reload };
}

export function useFlowShares() {
  const [{ loggedIn, accountVersion }, setAccount] = useState({ loggedIn: false, accountVersion: 0 });
  const bridge = window.agenticxDesktop;
  useEffect(() => {
    let changed = false;
    const off = bridge?.onEnterpriseAccountChanged?.(({ loggedIn }) => {
      changed = true;
      setAccount((prev) => ({ loggedIn, accountVersion: prev.accountVersion + 1 }));
    });
    void bridge?.loadEnterpriseAccount?.().then((account) => {
      if (!changed && account.ok && account.loggedIn) setAccount({ loggedIn: true, accountVersion: 0 });
    }, () => { /* Local flows remain available without an enterprise account. */ });
    return () => { changed = true; off?.(); };
  }, [bridge]);
  const { data, loading, error, reload } = useShareList(loggedIn ? bridge?.listTeamFlowShares : undefined, accountVersion);
  return { shares: data?.shares ?? [], loading, error, loggedIn, reload, accountVersion };
}

function Snapshot({ description, steps }: Pick<TeamFlowShareInput, "description" | "steps">) {
  const { t } = useTranslation("workspace");
  return (
    <div className="space-y-3">
      <div>
        <p className="mb-1 text-xs text-text-muted">{t("teams.flows.composer.description")}</p>
        <p className="whitespace-pre-wrap leading-relaxed">{description.trim() ? description : t("teams.flows.sharing.noDescription")}</p>
      </div>
      <div>
        <p className="mb-1 text-xs text-text-muted">{t("teams.flows.detail.step")}</p>
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface-card">
          {steps.map(({ name, role }, index) => (
            <li key={index} className="flex items-baseline justify-between gap-3 px-3 py-2">
              <span>{name}</span>
              {role && <span className="text-xs text-text-muted">{role}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function ShareFlowDialog({ flow, members, trigger, onClose, onShared }: {
  flow: Flow; members: TeamMember[]; trigger: FlowTrigger; onClose: () => void; onShared: () => void;
}) {
  const { t } = useTranslation("workspace");
  const { t: common } = useTranslation("common");
  const title = useId();
  const list = useShareList(window.agenticxDesktop?.collabRoomList);
  const teams = list.data?.rooms.filter((room) =>
    room?.id && room.room_kind === "team" && room.project_id === null && !room.archived_at) ?? [];
  const [teamId, setTeamId] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const error = useShareError(failure);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const snapshot: TeamFlowShareInput = {
    team_id: teamId, name: flow.name, description: flow.description, trigger_type: trigger,
    steps: flow.definition.nodes.map((node) => {
      const member = node.type === "role_step" && members.find((item) => item.team_id === flow.team_id
        && item.member_kind === "agent" && item.member_id === node.config.agent_id);
      const name = node.name?.trim();
      return {
        name: name && name !== node.id ? name : t(`teams.flows.node.typeNames.${node.type}`),
        role: member ? member.role_name.trim() : "",
      };
    }),
  };
  const canShare = !busy && teams.some((team) => team.id === teamId);
  async function submit() {
    if (!canShare) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await window.agenticxDesktop.shareTeamFlow(snapshot);
      if (!result.ok || !result.data?.id) throw new Error(result.error);
    } catch (err) {
      if (!mounted.current) return;
      setFailure(err instanceof Error ? err.message : "");
      setBusy(false);
      return;
    }
    if (mounted.current) onShared();
  }

  return (
    <Modal open panelClassName={MODAL_PANEL_CLASS}>
      <div role="dialog" aria-modal="true" aria-labelledby={title}
        className="flex max-h-[calc(100vh-4rem)] flex-col gap-4 text-[13px] text-text-primary [overflow-wrap:anywhere]"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            if (!busy) onClose();
          }
        }}>
        <header className="flex items-center justify-between">
          <h2 id={title} className="text-base font-semibold text-text-strong">{t("teams.flows.sharing.title")}</h2>
          <button type="button" aria-label={common("close")} className="agx-topbar-btn agx-topbar-btn--icon-only"
            disabled={busy} onClick={onClose}><X size={16} /></button>
        </header>
        <div className="min-h-0 space-y-4 overflow-y-auto">
          {list.loading ? <p role="status">{t("teams.loading")}</p> : list.error ? (
            <div className="flex items-center gap-2">
              <p role="alert" className="text-status-error">{list.error}</p>
              <button type="button" className={SMALL_BUTTON_CLASS} onClick={list.reload}>{common("retry")}</button>
            </div>
          ) : teams.length ? (
            <label className="block">{t("teams.flows.sharing.team")}
              <select className={FIELD_CLASS} value={teamId} disabled={busy}
                onChange={(event) => { setTeamId(event.target.value); setFailure(undefined); }}>
                <option value="" disabled>{t("teams.flows.sharing.choose")}</option>
                {teams.map((team) => <option key={team.id} value={team.id}>{team.title}</option>)}
              </select>
            </label>
          ) : <p className="text-text-muted">{t("teams.flows.sharing.empty")}</p>}
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="font-medium text-text-strong">{snapshot.name}</h3>
            <span className="text-xs text-text-muted">{t(`teams.flows.detail.${trigger}`)}</span>
          </div>
          <Snapshot description={snapshot.description} steps={snapshot.steps} />
        </div>
        <p className="text-xs text-text-muted">{t("teams.flows.sharing.scope")}</p>
        {error && <p role="alert" className="text-status-error">{error}</p>}
        <footer className="flex justify-end gap-2">
          <button type="button" className={SECONDARY_BUTTON_CLASS} disabled={busy} onClick={onClose}>{common("cancel")}</button>
          <button type="button" className={PRIMARY_BUTTON_CLASS} disabled={!canShare} onClick={submit}>
            {busy ? t("teams.flows.sharing.sending") : t("teams.flows.sharing.confirm")}
          </button>
        </footer>
      </div>
    </Modal>
  );
}

export function SharedFlowDetail({ share, onBack, onReuse }: {
  share: TeamFlowShare; onBack: () => void; onReuse?: (description: string) => void;
}) {
  const { t } = useTranslation("workspace");
  return (
    <section className="min-w-0 space-y-4 text-[13px] text-text-primary [overflow-wrap:anywhere]">
      <button type="button" className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text-strong"
        onClick={onBack}><ChevronLeft size={14} />{t("teams.flows.canvas.back")}</button>
      <header className="flex flex-wrap items-center gap-2">
        <h4 className="text-base font-semibold text-text-strong">{share.name}</h4>
        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-text-muted">{t("teams.flows.sharing.readOnly")}</span>
        {onReuse && share.description.trim() && (
          <button type="button" className={`${PRIMARY_BUTTON_CLASS} ml-auto`} onClick={() => onReuse(share.description)}>
            {t("teams.flows.sharing.reuse")}
          </button>
        )}
      </header>
      <p className="text-xs text-text-muted">{t("teams.flows.sharing.source", { author: share.author_name, team: share.team_name })}</p>
      <Snapshot description={share.description} steps={share.steps} />
    </section>
  );
}
