import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, ChevronDown, Folder, Plus, Settings, UserPlus, Users, Workflow } from "lucide-react";
import { useAppStore } from "../../store";
import type { RoomMember } from "../../utils/collab-room-view";
import { CollabRoomConversation } from "../collab/CollabRoomConversation";
import { Modal } from "../ds/Modal";
import { FLOW_CANVAS_ENTRY_ENABLED } from "./flows/flow-flags";
import { SharedFlowDetail } from "./flows/FlowSharing";
import { readTeamPreference, saveTeamPreference } from "./workspace-preferences";
import {
  FIELD_CLASS, MODAL_PANEL_CLASS, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS, SMALL_BUTTON_CLASS,
} from "./styles";

type Team = { id: string; title: string };
type Command = Parameters<Window["agenticxDesktop"]["teamWorkspaceCommand"]>[0];
type Result<T> = { ok: boolean; data?: T; error?: string };
const centered = "flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-[13px] text-text-muted";
const menuRow = "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-surface-hover";

function useBridgeData<T>(request: () => Promise<Result<T>>, delay = 0) {
  const [version, setVersion] = useState(0);
  const [snapshot, setSnapshot] = useState<{ request: typeof request; version: number; result: Result<T> }>();
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const result = await request();
        if (!cancelled) setSnapshot({ request, version, result });
      } catch {
        if (!cancelled) setSnapshot({ request, version, result: { ok: false } });
      }
    };
    const timer = delay ? window.setTimeout(load, delay) : undefined;
    if (!delay) void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [request, delay, version]);
  // Preserve the same team's conversation during a member refresh, never across queries.
  const result = snapshot?.request === request ? snapshot.result : undefined;
  return {
    loading: !result || snapshot?.version !== version,
    data: result?.ok ? result.data : undefined,
    error: result?.error,
    reload: useCallback(() => setVersion((v) => v + 1), []),
  };
}

function useTeamCommand() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function submit(input: Command, onSuccess: (id: string) => void) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const res = await window.agenticxDesktop.teamWorkspaceCommand(input);
      if (!mounted.current) return;
      if (res.ok && res.data?.team_id) onSuccess(res.data.team_id);
      else setError(res.error || "");
    } catch {
      setError("");
    } finally {
      setBusy(false);
    }
  }
  return { submit, busy, error };
}

function Failure({ error, retry }: { error?: string; retry?: () => void }) {
  const { t } = useTranslation("workspace");
  const messages: Record<string, string> = {
    "enterprise-login-required": t("collab.loginFirst"),
    "企业登录已失效，请重新登录": t("collab.loginFirst"),
    "未登录企业账号，无法加载云房间": t("collab.loginFirst"),
    "你已被移出该房间": t("collab.revoked"),
    "无权执行该团队操作": t("teams.shared.denied"),
    "团队操作参数无效": t("teams.shared.invalid"),
    "房间不存在": t("teams.shared.missing"),
    "团队或关联对象不存在": t("teams.shared.missing"),
    "云房间服务暂时不可用": t("collab.unavailable"),
  };
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 py-2 text-[13px]">
      <p role="alert" className="text-status-error">{error ? messages[error] ?? error : t("teams.shared.failed")}</p>
      {retry && <button className={SMALL_BUTTON_CLASS} onClick={retry}>{t("collab.retry")}</button>}
    </div>
  );
}

function preferenceKey(portalUrl?: string, email?: string) {
  return portalUrl && email ? `shared:${portalUrl}:${email}` : null;
}

export function SharedTeamWorkspace({
  initialTeamId,
  onBack,
}: {
  initialTeamId?: string;
  onBack?: () => void;
} = {}) {
  const { t } = useTranslation("workspace");
  const openSettings = useAppStore((s) => s.openSettings);
  const [account, setAccount] = useState<{ signedIn: boolean; version: number; storageKey: string | null }>();
  useEffect(() => {
    let changed = false;
    const off = window.agenticxDesktop?.onEnterpriseAccountChanged?.(({ loggedIn, portalUrl, email }) => {
      changed = true;
      setAccount((prev) => ({
        signedIn: loggedIn, version: (prev?.version ?? 0) + 1, storageKey: preferenceKey(portalUrl, email),
      }));
    });
    void (async () => {
      try {
        const res = await window.agenticxDesktop.loadEnterpriseAccount();
        if (!changed) setAccount({
          signedIn: !!(res.ok && res.loggedIn), version: 0, storageKey: preferenceKey(res.portalUrl, res.email),
        });
      } catch {
        if (!changed) setAccount({ signedIn: false, version: 0, storageKey: null });
      }
    })();
    return () => { changed = true; off?.(); };
  }, []);

  if (!account) return <div className={centered}>{t("teams.loading")}</div>;
  if (!account.signedIn) return (
    <div className={centered}>
      <button className={PRIMARY_BUTTON_CLASS} onClick={() => openSettings("account")}>{t("teams.shared.signIn")}</button>
    </div>
  );
  // Even two consecutive signed-in notifications may refer to different tenants.
  return <AccountTeams key={account.version} storageKey={account.storageKey} initialTeamId={initialTeamId} onBack={onBack} />;
}

function AccountTeams({
  storageKey,
  initialTeamId,
  onBack,
}: {
  storageKey: string | null;
  initialTeamId?: string;
  onBack?: () => void;
}) {
  const { t } = useTranslation("workspace");
  const list = useBridgeData(window.agenticxDesktop.collabRoomList);
  const [selected, setSelected] = useState(() => initialTeamId || (storageKey ? readTeamPreference(storageKey) ?? "" : ""));
  const teams = list.data?.rooms.filter((r) => r?.id && r.room_kind === "team" && r.project_id === null && !r.archived_at) ?? [];
  const team = teams.find((r) => r.id === selected) ?? teams[0];
  useEffect(() => {
    // The server orders rooms by activity. A refresh must not move an open conversation.
    if (!list.loading && team && team.id !== selected) setSelected(team.id);
  }, [list.loading, selected, team?.id]);
  useEffect(() => {
    window.addEventListener("focus", list.reload);
    return () => window.removeEventListener("focus", list.reload);
  }, [list.reload]);
  function select(id: string) {
    setSelected(id);
    if (storageKey) saveTeamPreference(storageKey, id);
  }
  if (list.loading && (!list.data || (selected && selected !== team?.id))) {
    return <div className={centered}>{t("teams.loading")}</div>;
  }
  if (!list.data) return <Failure error={list.error} retry={list.reload} />;
  return (
    <TeamHome key={team?.id} team={team} teams={teams} select={select} onBack={onBack}
      refresh={(id) => { select(id); list.reload(); }} />
  );
}

function activeMember(value: unknown): value is RoomMember {
  const m = value as Partial<RoomMember> & { left_at?: string };
  return !!m && !m.left_at && typeof m.member_id === "string" && !!m.member_id
    && typeof m.display_name === "string" && typeof m.member_type === "string" && typeof m.room_role === "string";
}

type Dialog = "create" | "invite" | "settings" | "dissolve" | RoomMember;

function TeamHome({ team, teams, select, refresh, onBack }: {
  team?: Team; teams: Team[]; select: (id: string) => void; refresh: (id: string) => void; onBack?: () => void;
}) {
  const { t } = useTranslation("workspace");
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();
  const [section, setSection] = useState<"chat" | "projects" | "flows">("chat");
  const [revoked, setRevoked] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const id = team?.id;
  const detail = useBridgeData(useCallback(async () => {
    if (!id) return { ok: false };
    return window.agenticxDesktop.collabRoomGet(id);
  }, [id]));
  useEffect(() => {
    if (!id) return;
    window.addEventListener("focus", detail.reload);
    return () => window.removeEventListener("focus", detail.reload);
  }, [id, detail.reload]);
  const members = detail.data?.members.filter(activeMember) ?? [];
  const humans = members.filter((m) => m.member_type === "human");
  const self = revoked ? undefined : humans.find((m) => m.member_id === detail.data?.viewer_user_id);
  const owner = !detail.loading && self?.room_role === "owner";
  const admin = owner || (!detail.loading && self?.room_role === "admin");

  useEffect(() => {
    if (!menu) return;
    const outside = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [menu]);

  function show(next: Dialog) {
    setMenu(false);
    setDialog(next);
  }
  const create = <><Plus size={16} />{t("teams.shared.create")}</>;
  return (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col text-[13px] text-text-primary">
      {!team ? (
        <div className={centered}>
          {t("teams.shared.empty")}
          <button className={PRIMARY_BUTTON_CLASS} onClick={() => show("create")}>{create}</button>
        </div>
      ) : (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
            {onBack ? (
              <button
                type="button"
                aria-label={t("teams.projectSpace.backToOverview")}
                onClick={onBack}
                className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-text-muted hover:bg-surface-hover hover:text-text-strong"
              >
                <ArrowLeft size={15} aria-hidden />
                <span>{t("teams.projectSpace.title")}</span>
              </button>
            ) : null}
            <div ref={menuRef} className="relative min-w-0" onKeyDown={(e) => { if (e.key === "Escape") setMenu(false); }}>
              <button className={`${SECONDARY_BUTTON_CLASS} max-w-full`} aria-label={t("teams.shared.switchTeam")}
                aria-expanded={menu} onClick={() => setMenu(!menu)}>
                <Users size={15} /><span className="max-w-[180px] truncate">{team.title}</span><ChevronDown size={14} />
              </button>
              {menu && (
                <div className="absolute left-0 top-full z-50 mt-1 w-60 rounded-xl border border-border bg-surface-popover p-1.5 shadow-md">
                  <button className={menuRow} onClick={() => show("create")}>{create}</button>
                  <div role="listbox" aria-label={t("teams.shared.switchTeam")} className="max-h-[35vh] overflow-y-auto">
                    {teams.map((item) => (
                      <button key={item.id} role="option" aria-selected={item.id === id}
                        className={`${menuRow} aria-selected:bg-surface-card-strong`}
                        onClick={() => { setMenu(false); select(item.id); }}>
                        <Users size={16} /><span className="min-w-0 flex-1 truncate">{item.title}</span>
                        {item.id === id && <Check size={16} className="text-status-success" />}
                      </button>
                    ))}
                  </div>
                  {self && !detail.loading && <div className="mt-1 border-t border-border pt-1">
                    {admin && <button className={menuRow} onClick={() => show("invite")}><UserPlus size={16} />{t("teams.shared.inviteMembers")}</button>}
                    <button className={menuRow} onClick={() => show("settings")}><Settings size={16} />{t("teams.shared.settings")}</button>
                  </div>}
                </div>
              )}
            </div>
            {self && (["chat", "projects", "flows"] as const).map((id) => id === "flows" && !FLOW_CANVAS_ENTRY_ENABLED ? null : (
              <button key={id} aria-pressed={section === id} onClick={() => setSection(id)}
                className="rounded-lg px-2.5 py-1.5 text-text-muted hover:bg-surface-hover aria-pressed:bg-surface-cardStrong aria-pressed:text-text-strong">
                {id === "flows" ? t("teams.flows.title") : t(`teams.shared.${id}`)}
              </button>
            ))}
          </div>
          {detail.loading && !self ? <div className={centered}>{t("teams.loading")}</div> : !self ? (
            <Failure error={detail.error || t("teams.shared.denied")} retry={() => refresh(team.id)} />
          ) : (
            <>
              <div className={section !== "chat" ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
                <CollabRoomConversation key={team.id} roomId={team.id}
                  headerTrailing={<span className="max-w-[30vw] truncate text-xs text-text-faint" title={t("teams.shared.metaHint")}>{t("teams.shared.metaHint")}</span>}
                  onStreamStatus={(status) => { if (status === "revoked") { setRevoked(true); setDialog(undefined); } }} />
              </div>
              {section === "projects" && <TeamProjects teamId={team.id} viewer={self.member_id} admin={admin} />}
              {section === "flows" && <TeamFlowInbox teamId={team.id} />}
            </>
          )}
        </>
      )}
      {dialog && (
        <TeamDialog key={typeof dialog === "string" ? dialog : dialog.member_id}
          dialog={dialog} team={team} members={members} self={self} admin={admin} owner={owner}
          show={show} close={() => setDialog(undefined)}
          done={(teamId) => {
            setDialog(undefined);
            if (dialog === "create" || dialog === "dissolve") refresh(dialog === "create" ? teamId : "");
            else detail.reload();
          }} />
      )}
    </section>
  );
}

function TeamFlowInbox({ teamId }: { teamId: string }) {
  const { t } = useTranslation("workspace");
  const list = useBridgeData(window.agenticxDesktop.listTeamFlowShares);
  const [selected, setSelected] = useState("");
  if (list.loading) return <p className={centered}>{t("collab.loading")}</p>;
  if (!list.data) return <Failure error={list.error} retry={list.reload} />;
  const items = list.data.shares.filter((item) => item.team_id === teamId);
  const share = items.find((item) => item.id === selected);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-5">
      {share ? <SharedFlowDetail share={share} onBack={() => setSelected("")} /> : (
        <>
          <h2 className="mb-3 text-base font-semibold text-text-strong">{t("teams.flows.title")}</h2>
          {!items.length && <p className="py-12 text-center text-text-muted">{t("teams.flows.library.emptyReceived")}</p>}
          {items.map((item) => (
            <button type="button" key={item.id} onClick={() => setSelected(item.id)}
              className="flex w-full items-center gap-3 border-t border-border px-2 py-3 text-left hover:bg-surface-hover">
              <Workflow size={15} className="shrink-0 text-text-muted" />
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              <span className="max-w-[25%] truncate text-xs text-text-muted">{item.author_name}</span>
              <span className="text-xs text-text-muted">{t(`teams.flows.detail.${item.trigger_type}`)}</span>
            </button>
          ))}
        </>
      )}
    </div>
  );
}

function TeamDialog({ dialog, team, members, self, admin, owner, show, close, done }: {
  dialog: Dialog; team?: Team; members: RoomMember[]; self?: RoomMember; admin: boolean; owner: boolean;
  show: (dialog: Dialog) => void; close: () => void; done: (teamId: string) => void;
}) {
  const { t } = useTranslation("workspace");
  const [name, setName] = useState("");
  const { busy, error, submit } = useTeamCommand();
  const transfer = typeof dialog === "object" ? dialog : null;
  const title = dialog === "create" ? t("teams.shared.create")
    : dialog === "invite" ? t("teams.shared.inviteMembers")
    : dialog === "settings" ? t("teams.shared.settings")
    : dialog === "dissolve" ? t("teams.shared.dissolve") : t("teams.shared.transfer");
  const team_id = team?.id;
  const roleLabel = (m: RoomMember) => m.member_type !== "human" ? t("teams.shared.assistant")
    : m.room_role === "owner" ? t("teams.shared.owner")
    : m.room_role === "admin" ? t("teams.shared.admin") : t("teams.shared.member");
  return (
    <Modal open panelClassName={MODAL_PANEL_CLASS} title={title}>
      <div role="dialog" aria-label={title} aria-modal="true" className="text-[13px]"
        onKeyDown={(e) => { if (e.key === "Escape" && !busy) close(); }}>
        <div className="max-h-[55vh] overflow-y-auto">
          {dialog === "create" && (
            <label className="block text-text-muted">
              {t("teams.shared.name")}
              <input autoFocus className={FIELD_CLASS} value={name} disabled={busy}
                onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          {dialog === "invite" && team_id && admin && (
            <Directory members={members} busy={busy} invite={(user_id) => void submit({ action: "invite", team_id, user_id }, done)} />
          )}
          {dialog === "settings" && (
            <>
              <div className="mb-3 flex items-center justify-between gap-2">
                <h4 className="truncate font-semibold text-text-strong">{team?.title}</h4>
                {admin && <button className={SECONDARY_BUTTON_CLASS} onClick={() => show("invite")}>
                  <UserPlus size={15} />{t("teams.shared.inviteMembers")}
                </button>}
              </div>
              <div className="overflow-hidden rounded-lg border border-border">
                <div className="grid grid-cols-3 bg-surface-card px-3 py-2 text-xs text-text-muted">
                  <span>{t("teams.shared.member")}</span><span>{t("teams.shared.role")}</span>
                </div>
                {members.map((m) => (
                  <div key={`${m.member_type}:${m.member_id}`} className="grid min-h-11 grid-cols-3 items-center border-t border-border px-3 py-1">
                    <span className="truncate pr-2">{m.display_name}</span>
                    <span className="text-text-muted">{roleLabel(m)}</span>
                    {owner && m.member_type === "human" && m.member_id !== self?.member_id && (
                      <button className={`${SMALL_BUTTON_CLASS} justify-self-end`} onClick={() => show(m)}>{t("teams.shared.transfer")}</button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          {dialog === "dissolve" && <p>{t("teams.shared.dissolveBody", { team: team?.title })}</p>}
          {transfer && <p>{t("teams.shared.transferBody", { team: team?.title, name: transfer.display_name })}</p>}
        </div>
        {error !== undefined && <Failure error={error} />}
        <div className="mt-4 flex items-center justify-end gap-2">
          {dialog === "settings" && admin && (
            <button className="mr-auto text-status-error hover:underline" onClick={() => show("dissolve")}>{t("teams.shared.dissolve")}</button>
          )}
          <button className={SECONDARY_BUTTON_CLASS} disabled={busy} onClick={close}>
            {dialog === "settings" || dialog === "invite" ? t("close", { ns: "common" }) : t("cancel", { ns: "common" })}
          </button>
          {dialog === "create" && (
            <button className={PRIMARY_BUTTON_CLASS} disabled={busy || !name.trim()}
              onClick={() => void submit({ action: "create", title: name.trim() }, done)}>{t("create", { ns: "common" })}</button>
          )}
          {team_id && dialog === "dissolve" && admin && (
            <button className={PRIMARY_BUTTON_CLASS} disabled={busy}
              onClick={() => void submit({ action: "dissolve", team_id }, done)}>{t("teams.shared.confirmDissolve")}</button>
          )}
          {team_id && transfer && owner && (
            <button className={PRIMARY_BUTTON_CLASS} disabled={busy}
              onClick={() => void submit({ action: "transfer", team_id, user_id: transfer.member_id }, done)}>{t("teams.shared.confirmTransfer")}</button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function Directory({ members, busy, invite }: { members: RoomMember[]; busy: boolean; invite: (id: string) => void }) {
  const { t } = useTranslation("workspace");
  const [query, setQuery] = useState("");
  const directory = useBridgeData(useCallback(() => window.agenticxDesktop.collabDirectorySearch(query.trim()), [query]), 250);
  const joined = new Set(members.filter((m) => m.member_type === "human").map((m) => m.member_id));
  const results = directory.data?.users.filter((u) => u.id && !joined.has(u.id)) ?? [];
  return (
    <>
      <input autoFocus className={FIELD_CLASS} value={query} disabled={busy} onChange={(e) => setQuery(e.target.value)}
        placeholder={t("teams.shared.search")} aria-label={t("teams.shared.search")} />
      {directory.loading ? <p className={centered}>{t("collab.loading")}</p>
        : !directory.data ? <Failure error={directory.error} retry={directory.reload} />
        : results.length === 0 && <p className={centered}>{t("teams.shared.noResults")}</p>}
      {results.map((user) => (
        <div key={user.id} className="flex items-center gap-3 border-b border-border px-1 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="truncate">{user.display_name || user.email}</p>
            <p className="truncate text-xs text-text-muted">{[user.dept_name, user.email].filter(Boolean).join(" · ")}</p>
          </div>
          <button className={SMALL_BUTTON_CLASS} disabled={busy} onClick={() => invite(user.id)}>{t("teams.shared.invite")}</button>
        </div>
      ))}
    </>
  );
}

function TeamProjects({ teamId, viewer, admin }: { teamId: string; viewer: string; admin: boolean }) {
  const { t } = useTranslation("workspace");
  const openProject = useAppStore((s) => s.openProject);
  const list = useBridgeData(window.agenticxDesktop.collabProjectList);
  const { submit, busy, error } = useTeamCommand();
  if (list.loading) return <p className={centered}>{t("collab.loading")}</p>;
  if (!list.data) return <Failure error={list.error} retry={list.reload} />;
  if (list.data.from_cache) return <Failure error={t("teams.shared.offline")} retry={list.reload} />;
  const linked = list.data.projects.filter((p) => p.settings?.team_id === teamId);
  const available = list.data.projects.filter((p) => admin && p.owner_user_id === viewer && !p.settings?.team_id);
  const row = (item: typeof linked[number], isLinked: boolean) => (
    <div key={item.id} className="flex items-center gap-2 border-b border-border py-2">
      <Folder className="shrink-0 text-text-muted" size={16} />
      {isLinked ? (
        <button className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => openProject(item.id)}>{item.name}</button>
      ) : <span className="min-w-0 flex-1 truncate">{item.name}</span>}
      {admin && item.owner_user_id === viewer && (
        <button className={SMALL_BUTTON_CLASS} disabled={busy}
          onClick={() => void submit({ action: isLinked ? "unlink" : "link", team_id: teamId, project_id: item.id }, list.reload)}>
          {isLinked ? t("teams.shared.unlink") : t("teams.shared.link")}
        </button>
      )}
    </div>
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      {error !== undefined && <Failure error={error} />}
      <h3 className="font-medium text-text-strong">{t("teams.shared.linked")}</h3>
      {linked.length === 0 && <p className="py-3 text-text-muted">{t("teams.shared.noProjects")}</p>}
      {linked.map((p) => row(p, true))}
      {available.length > 0 && (
        <>
          <h3 className="mt-5 font-medium text-text-strong">{t("teams.shared.available")}</h3>
          <p className="my-1 text-xs text-text-muted">{t("teams.shared.projectHint")}</p>
          {available.map((p) => row(p, false))}
        </>
      )}
    </div>
  );
}
