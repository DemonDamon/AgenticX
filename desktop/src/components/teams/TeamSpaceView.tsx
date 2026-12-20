import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderKanban, Plus, Users } from "lucide-react";
import { MainViewShell } from "../ds/MainViewShell";
import { Modal } from "../ds/Modal";
import { Toast } from "../ds/Toast";
import { useAppStore } from "../../store";
import {
  TEAM_SPACE_ACTOR,
  createTeam,
  deleteTeam,
  errorDetail,
  getTeam,
  isCardVersionNotFound,
  isMemberNotFound,
  isTeamApiError,
  isTeamForbidden,
  isTeamNameConflict,
  isTeamNotFound,
  isTeamRouteMissing,
  listTeams,
  updateTeam,
  type AvatarSync,
  type Team,
  type TeamDetail,
  type TeamMember,
} from "./api";
import { avatarSyncNoticeKey } from "./card-utils";
import { isAdmin } from "./permissions";
import { TeamMembersPanel, type TeamNotice } from "./TeamMembersPanel";
import { SharedTeamWorkspace } from "./SharedTeamWorkspace";
import { readTeamPreference, saveTeamPreference } from "./workspace-preferences";
import { TeamFlowsPanel } from "./flows/TeamFlowsPanel";
import { FLOW_CANVAS_ENTRY_ENABLED } from "./flows/flow-flags";
import {
  DANGER_BUTTON_CLASS,
  FIELD_CLASS,
  MODAL_PANEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
  SMALL_BUTTON_CLASS,
} from "./styles";

type ListStatus = "loading" | "ready" | "unavailable" | "error";
type DetailStatus = "idle" | "loading" | "ready" | "missing" | "error";

type TeamForm = {
  mode: "create" | "edit";
  team: Team | null;
  name: string;
  description: string;
  norms: string;
  /** 表单里唯一的错误；`name` 显示在名称输入框下方（重名），`form` 显示在表单末尾。 */
  error: { field: "name" | "form"; text: string } | null;
};

const EMPTY_FORM = { name: "", description: "", norms: "", error: null };

function cloudEnvText(cloudEnv: Record<string, unknown>): string {
  try {
    return JSON.stringify(cloudEnv, null, 2);
  } catch {
    return "";
  }
}

export function TeamSpaceView() {
  const { t } = useTranslation("workspace");
  const openProject = useAppStore((s) => s.openProject);
  const [shared, setShared] = useState(() => readTeamPreference("view") === "shared");

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="mx-2 flex shrink-0 flex-wrap items-center gap-1 px-3 py-2 text-[13px]">
        {(["shared", "local"] as const).map((view) => (
          <button
            type="button"
            key={view}
            aria-pressed={shared === (view === "shared")}
            className="rounded-lg px-3 py-1.5 text-text-muted hover:bg-surface-hover aria-pressed:bg-surface-card-strong aria-pressed:font-medium aria-pressed:text-text-strong"
            onClick={() => {
              setShared(view === "shared");
              saveTeamPreference("view", view);
            }}
          >
            {view === "shared" ? t("teams.shared.cloudTab") : t("teams.shared.localTab")}
          </button>
        ))}
        <button
          type="button"
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-text-muted hover:bg-surface-hover hover:text-text-strong"
          onClick={() => openProject(null)}
        >
          <FolderKanban size={15} aria-hidden />
          {t("teams.shared.projectsTab")}
        </button>
      </div>
      {shared ? (
        <div className="agx-landing-panel mx-2 mb-2 flex min-h-0 flex-1 flex-col">
          <SharedTeamWorkspace />
        </div>
      ) : (
        <div className="min-h-0 flex-1"><LocalTeamWorkspace /></div>
      )}
    </div>
  );
}

function LocalTeamWorkspace() {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const [listStatus, setListStatus] = useState<ListStatus>("loading");
  const [teams, setTeams] = useState<Team[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TeamDetail | null>(null);
  const [detailStatus, setDetailStatus] = useState<DetailStatus>("idle");
  const [detailError, setDetailError] = useState("");
  const [teamForm, setTeamForm] = useState<TeamForm | null>(null);
  const [savingTeam, setSavingTeam] = useState(false);
  const [pendingDeleteTeam, setPendingDeleteTeam] = useState<Team | null>(null);
  const [deletingTeam, setDeletingTeam] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [notice, setNotice] = useState<TeamNotice | null>(null);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const restored = useRef(false);

  const loadList = useCallback(async () => {
    const requestId = ++listRequest.current;
    try {
      const items = await listTeams(apiToken);
      if (requestId !== listRequest.current) return;
      setTeams(items);
      if (!restored.current) {
        restored.current = true;
        const last = readTeamPreference("local");
        if (last && items.some((team) => team.id === last)) setSelectedTeamId(last);
      }
      setListStatus("ready");
    } catch (err) {
      if (requestId !== listRequest.current) return;
      setListStatus(isTeamRouteMissing(err) ? "unavailable" : "error");
    }
  }, [apiToken]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const loadDetail = useCallback(
    async (teamId: string) => {
      const requestId = ++detailRequest.current;
      try {
        const result = await getTeam(apiToken, teamId);
        if (requestId !== detailRequest.current) return;
        setDetail(result);
        setDetailStatus("ready");
        setDetailError("");
      } catch (err) {
        if (requestId !== detailRequest.current) return;
        if (isTeamNotFound(err)) {
          setDetailStatus("missing");
          void loadList();
          return;
        }
        setDetailStatus("error");
        setDetailError(errorDetail(err));
      }
    },
    [apiToken, loadList],
  );

  useEffect(() => {
    if (listStatus === "ready") saveTeamPreference("local", selectedTeamId);
  }, [listStatus, selectedTeamId]);

  useEffect(() => {
    if (!selectedTeamId) {
      ++detailRequest.current;
      setDetail(null);
      setDetailStatus("idle");
      return;
    }
    setDetail(null);
    setDetailStatus("loading");
    void loadDetail(selectedTeamId);
  }, [selectedTeamId, loadDetail]);

  const refreshDetail = useCallback(async () => {
    if (selectedTeamId) await loadDetail(selectedTeamId);
  }, [selectedTeamId, loadDetail]);

  const closeNotice = useCallback(() => setNotice(null), []);

  const handleError = (err: unknown) => {
    const text =
      isTeamForbidden(err)
        ? t("teams.error.forbidden")
        : isCardVersionNotFound(err)
          ? t("teams.error.cardVersionNotFound")
          : isTeamApiError(err) && err.detail === "avatar_sync_failed"
            ? t("teams.card.syncFailed")
            : isMemberNotFound(err)
              ? ""
              : errorDetail(err);
    if (text) setNotice({ kind: "error", text });
    void refreshDetail();
  };

  const handleMemberUpdated = (member: TeamMember, avatarSync?: AvatarSync) => {
    setDetail((current) =>
      current
        ? { ...current, members: current.members.map((item) => (item.member_id === member.member_id ? member : item)) }
        : current,
    );
    if (avatarSync) {
      setNotice({ kind: avatarSync.status === "applied" ? "ok" : "warn", text: t(avatarSyncNoticeKey(avatarSync)) });
    }
  };

  // 规格 D5：服务端返回成员不存在时，先从本地成员列表移除它，再由 handleError 重新拉取团队详情。
  const handleMemberRemoved = (memberId: string) => {
    setDetail((current) =>
      current
        ? { ...current, members: current.members.filter((item) => item.member_id !== memberId) }
        : current,
    );
  };

  const openCreate = () => setTeamForm({ mode: "create", team: null, ...EMPTY_FORM });

  const openEdit = (team: Team) =>
    setTeamForm({ mode: "edit", team, name: team.name, description: team.description, norms: team.norms, error: null });

  const canSaveTeam = teamForm !== null && teamForm.name.trim() !== "" && !savingTeam;

  const saveTeam = async () => {
    if (!teamForm || !canSaveTeam) return;
    setSavingTeam(true);
    setTeamForm({ ...teamForm, error: null });
    const payload = {
      name: teamForm.name.trim(),
      description: teamForm.description.trim(),
      norms: teamForm.norms.trim(),
    };
    try {
      if (teamForm.mode === "create") {
        const created = await createTeam(apiToken, payload);
        setTeamForm(null);
        setSelectedTeamId(created.id);
      } else {
        const updated = await updateTeam(apiToken, teamForm.team?.id ?? "", payload);
        setTeamForm(null);
        setDetail((current) => (current && current.team.id === updated.id ? { ...current, team: updated } : current));
      }
      await loadList();
    } catch (err) {
      if (isTeamNameConflict(err)) {
        setTeamForm({ ...teamForm, error: { field: "name", text: t("teams.error.nameConflict") } });
      } else if (isTeamForbidden(err)) {
        // 权限与本地预判不一致：保留已填内容，并以服务端数据为准重新拉取。
        setTeamForm({ ...teamForm, error: { field: "form", text: t("teams.error.forbidden") } });
        void refreshDetail();
      } else {
        setTeamForm({ ...teamForm, error: { field: "form", text: errorDetail(err) } });
      }
    } finally {
      setSavingTeam(false);
    }
  };

  const confirmDeleteTeam = async () => {
    if (!pendingDeleteTeam || deletingTeam) return;
    setDeletingTeam(true);
    setDeleteError("");
    try {
      await deleteTeam(apiToken, pendingDeleteTeam.id);
    } catch (err) {
      if (isTeamForbidden(err)) {
        // 本地数据不变；权限以服务端为准，随后重新拉取团队详情。
        setDeleteError(t("teams.error.forbidden"));
        void refreshDetail();
      } else {
        setDeleteError(isTeamNotFound(err) ? t("teams.teamMissing") : t("teams.error.deleteFailed"));
      }
      return;
    } finally {
      setDeletingTeam(false);
    }
    setPendingDeleteTeam(null);
    setSelectedTeamId(null);
    await loadList();
  };

  const retryList = () => {
    setListStatus("loading");
    void loadList();
  };

  const renderRetry = (onClick: () => void) => (
    <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={onClick}>
      {tCommon("retry")}
    </button>
  );

  const currentTeam = detail?.team ?? null;

  return (
    <MainViewShell>
      <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-text-strong">{t("teams.title")}</h1>
          <p className="mt-1.5 text-[13px] leading-relaxed text-text-muted">{t("teams.subtitle")}</p>
        </div>
        {listStatus === "ready" ? (
          <button type="button" className={`${PRIMARY_BUTTON_CLASS} shrink-0`} onClick={openCreate}>
            <Plus className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
            <span>{t("teams.newTeam")}</span>
          </button>
        ) : null}
      </div>

      {listStatus === "loading" ? (
        <div className="flex items-center justify-center py-20 text-[13px] text-text-faint">{t("teams.loading")}</div>
      ) : null}
      {listStatus === "unavailable" ? (
        <div className="flex flex-col items-start gap-3 rounded-2xl border border-border bg-surface-card p-6">
          <p className="text-[13px] leading-relaxed text-text-muted">{t("teams.unavailable")}</p>
          {renderRetry(retryList)}
        </div>
      ) : null}
      {listStatus === "error" ? (
        <div className="flex flex-col items-start gap-3 rounded-2xl border border-rose-500/25 bg-rose-500/[0.06] p-6">
          <p className="text-[13px] text-rose-400">{t("teams.error.loadFailed")}</p>
          {renderRetry(retryList)}
        </div>
      ) : null}

      {listStatus === "ready" && teams.length === 0 ? (
        <div className="flex min-h-[340px] flex-col items-center justify-center rounded-2xl border border-border bg-surface-card px-8 py-14 text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-border bg-surface-cardSolid text-text-muted shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
            <Users className="h-5 w-5" strokeWidth={1.65} aria-hidden />
          </div>
          <div className="text-[15px] font-medium tracking-[-0.01em] text-text-strong">{t("teams.listTitle")}</div>
          <p className="mt-2 max-w-md text-[13px] leading-relaxed text-text-muted">{t("teams.empty")}</p>
        </div>
      ) : null}

      {listStatus === "ready" && teams.length > 0 ? (
        <div className="grid gap-6 lg:grid-cols-[248px_minmax(0,1fr)]">
          <aside className="min-w-0">
            <div className="mb-2.5 flex items-center justify-between px-1">
              <h3 className="text-[12px] font-medium text-text-subtle">{t("teams.listTitle")}</h3>
              <span className="text-[11px] tabular-nums text-text-faint">{teams.length}</span>
            </div>
            <ul className="space-y-1">
              {teams.map((team) => {
                const selected = team.id === selectedTeamId;
                const initial = (team.name.trim()[0] || "T").toUpperCase();
                return (
                  <li key={team.id}>
                    <button
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      className={`group flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                        selected
                          ? "border-border-strong bg-surface-cardSolid shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                          : "border-transparent hover:bg-surface-hover"
                      }`}
                      onClick={() => setSelectedTeamId(team.id)}
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[12px] font-semibold transition ${
                          selected
                            ? "bg-[rgba(var(--theme-color-rgb,59,130,246),0.16)] text-[rgb(var(--theme-color-rgb,59,130,246))]"
                            : "bg-surface-cardStrong text-text-muted group-hover:text-text-strong"
                        }`}
                        aria-hidden
                      >
                        {initial}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium text-text-strong">{team.name}</span>
                        {team.description ? (
                          <span className="mt-0.5 block truncate text-[11.5px] text-text-muted">{team.description}</span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>

          <section className="min-w-0">
            {detailStatus === "idle" ? (
              <div className="flex min-h-[300px] flex-col items-center justify-center rounded-2xl border border-border bg-surface-card px-6 py-12 text-center">
                <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-surface-cardSolid text-text-faint">
                  <Users className="h-4 w-4" strokeWidth={1.65} aria-hidden />
                </div>
                <p className="text-[13px] text-text-muted">{t("teams.selectPrompt")}</p>
              </div>
            ) : null}
            {detailStatus === "loading" ? (
              <div className="flex min-h-[200px] items-center justify-center text-[13px] text-text-faint">
                {t("teams.loading")}
              </div>
            ) : null}
            {detailStatus === "missing" ? (
              <div className="space-y-3 rounded-2xl border border-border bg-surface-card p-6">
                <p className="text-[13px] text-text-muted">{t("teams.teamMissing")}</p>
                <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => setSelectedTeamId(null)}>
                  {t("teams.backToList")}
                </button>
              </div>
            ) : null}
            {detailStatus === "error" ? (
              <div className="space-y-3 rounded-2xl border border-rose-500/25 bg-rose-500/[0.06] p-6">
                <p className="text-[13px] text-rose-400">{detailError}</p>
                {renderRetry(() => void refreshDetail())}
              </div>
            ) : null}
            {detailStatus === "ready" && detail && currentTeam ? (
              <div className="space-y-5">
                <section className="rounded-2xl border border-border bg-surface-cardSolid p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-[16px] font-semibold tracking-[-0.015em] text-text-strong">{currentTeam.name}</h3>
                      {currentTeam.description ? (
                        <p className="mt-1.5 text-[13px] leading-relaxed text-text-primary">{currentTeam.description}</p>
                      ) : null}
                      {currentTeam.norms ? (
                        <div className="mt-4 border-t border-border pt-3.5">
                          <p className="text-[11.5px] font-medium text-text-subtle">{t("teams.form.norms")}</p>
                          <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-text-muted">
                            {currentTeam.norms}
                          </p>
                        </div>
                      ) : null}
                      {currentTeam.repo_bindings.length > 0 ? (
                        <div className="mt-4 border-t border-border pt-3.5">
                          <p className="text-[11.5px] font-medium text-text-subtle">{t("teams.repoBindings")}</p>
                          <ul className="mt-1.5 space-y-1 font-mono text-[12px] text-text-muted">
                            {currentTeam.repo_bindings.map((binding) => (
                              <li key={`${binding.path}·${binding.kind}`}>{binding.path} · {binding.kind}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {Object.keys(currentTeam.cloud_env).length > 0 ? (
                        <div className="mt-4 border-t border-border pt-3.5">
                          <p className="text-[11.5px] font-medium text-text-subtle">{t("teams.cloudEnv")}</p>
                          <pre className="mt-1.5 overflow-x-auto rounded-lg border border-border bg-surface-card p-3 font-mono text-[12px] text-text-muted">
                            {cloudEnvText(currentTeam.cloud_env)}
                          </pre>
                        </div>
                      ) : null}
                    </div>
                    {isAdmin(currentTeam, TEAM_SPACE_ACTOR) ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button type="button" className={SMALL_BUTTON_CLASS} onClick={() => openEdit(currentTeam)}>
                          {t("teams.editTeam")}
                        </button>
                        <button
                          type="button"
                          className={SMALL_BUTTON_CLASS}
                          onClick={() => {
                            setDeleteError("");
                            setPendingDeleteTeam(currentTeam);
                          }}
                        >
                          {t("teams.deleteTeam")}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </section>
                <TeamMembersPanel
                  key={currentTeam.id}
                  team={currentTeam}
                  members={detail.members}
                  onChanged={refreshDetail}
                  onError={handleError}
                  onNotice={setNotice}
                  onMemberUpdated={handleMemberUpdated}
                  onMemberRemoved={handleMemberRemoved}
                />
                {FLOW_CANVAS_ENTRY_ENABLED ? (
                  <TeamFlowsPanel
                    key={`flows·${currentTeam.id}`}
                    team={currentTeam}
                    members={detail.members}
                    onNotice={setNotice}
                  />
                ) : null}
              </div>
            ) : null}
          </section>
        </div>
      ) : null}

      <Modal
        open={teamForm !== null}
        title={teamForm?.mode === "edit" ? t("teams.editTeam") : t("teams.newTeam")}
        onClose={() => {
          if (!savingTeam) setTeamForm(null);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={savingTeam}
              onClick={() => setTeamForm(null)}
            >
              {tCommon("cancel")}
            </button>
            <button
              type="button"
              className={PRIMARY_BUTTON_CLASS}
              disabled={!canSaveTeam}
              onClick={() => void saveTeam()}
            >
              {tCommon("save")}
            </button>
          </div>
        }
      >
        {teamForm ? (
          <div className="space-y-3">
            <label className="block text-sm text-text-muted">
              {t("teams.form.name")}
              <input
                className={FIELD_CLASS}
                value={teamForm.name}
                autoComplete="off"
                placeholder={t("teams.form.namePlaceholder")}
                onChange={(event) => setTeamForm({ ...teamForm, name: event.target.value, error: null })}
              />
            </label>
            {teamForm.name.trim() === "" ? (
              <p className="text-[11px] text-text-faint">{t("teams.error.nameRequired")}</p>
            ) : null}
            {teamForm.error?.field === "name" ? (
              <p className="text-[11px] leading-relaxed text-rose-400">{teamForm.error.text}</p>
            ) : null}
            <label className="block text-sm text-text-muted">
              {t("teams.form.description")}
              <input
                className={FIELD_CLASS}
                value={teamForm.description}
                autoComplete="off"
                onChange={(event) => setTeamForm({ ...teamForm, description: event.target.value, error: null })}
              />
            </label>
            <label className="block text-sm text-text-muted">
              {t("teams.form.norms")}
              <textarea
                className={`${FIELD_CLASS} min-h-[72px] resize-y`}
                value={teamForm.norms}
                onChange={(event) => setTeamForm({ ...teamForm, norms: event.target.value, error: null })}
              />
            </label>
            {teamForm.error?.field === "form" ? (
              <p className="text-[11px] leading-relaxed text-rose-400">{teamForm.error.text}</p>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={pendingDeleteTeam !== null}
        title={t("teams.deleteTeam")}
        onClose={() => {
          if (!deletingTeam) setPendingDeleteTeam(null);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={deletingTeam}
              onClick={() => setPendingDeleteTeam(null)}
            >
              {tCommon("cancel")}
            </button>
            <button
              type="button"
              className={DANGER_BUTTON_CLASS}
              disabled={deletingTeam}
              onClick={() => void confirmDeleteTeam()}
            >
              {tCommon("delete")}
            </button>
          </div>
        }
      >
        <div className="space-y-2 text-sm leading-relaxed text-text-muted">
          <p>{t("teams.deleteBody", { name: pendingDeleteTeam?.name ?? "" })}</p>
          {deleteError ? <p className="text-[11px] text-rose-400">{deleteError}</p> : null}
        </div>
      </Modal>

      <Toast
        open={notice !== null}
        message={notice?.text ?? ""}
        onClose={closeNotice}
        variant={notice?.kind === "ok" ? "default" : "warning"}
      />
    </MainViewShell>
  );
}
