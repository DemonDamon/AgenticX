import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ChevronDown,
  FolderOpen,
  Kanban,
  LayoutGrid,
  MessageSquare,
  Settings,
  Workflow,
} from "lucide-react";
import { usePaneNavigation } from "../../hooks/usePaneNavigation";
import { useAppStore } from "../../store";
import { mapGroupsFromApi } from "../../utils/splash-preload-core";
import { MainViewShell } from "../ds/MainViewShell";
import { Modal } from "../ds/Modal";
import { Toast } from "../ds/Toast";
import {
  TEAM_SPACE_ACTOR,
  deleteTeam,
  ensureTeamGroup,
  errorDetail,
  getTeam,
  isCardVersionNotFound,
  isMemberNotFound,
  isTeamApiError,
  isTeamForbidden,
  isTeamNameConflict,
  isTeamNotFound,
  updateTeam,
  type AvatarSync,
  type Team,
  type TeamDetail,
  type TeamMember,
} from "./api";
import { avatarSyncNoticeKey } from "./card-utils";
import { FLOW_CANVAS_ENTRY_ENABLED } from "./flows/flow-flags";
import { TeamFlowsPanel } from "./flows/TeamFlowsPanel";
import { isAdmin } from "./permissions";
import { ProjectArtifactsPanel } from "./ProjectArtifactsPanel";
import { ProjectOverviewPanel } from "./ProjectOverviewPanel";
import { ProjectDialogueWorkbench } from "./ProjectDialogueWorkbench";
import { ProjectResourcesEditor } from "./ProjectResourcesEditor";
import { ProjectTasksBoard } from "./ProjectTasksBoard";
import {
  DANGER_BUTTON_CLASS,
  FIELD_CLASS,
  MODAL_PANEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
  SMALL_BUTTON_CLASS,
} from "./styles";
import { TeamMembersPanel, type TeamNotice } from "./TeamMembersPanel";

export type PersonalProjectTab = "overview" | "dialogue" | "tasks" | "flows" | "artifacts" | "settings";

type Props = {
  teamId: string;
  teams: Team[];
  initialTab?: PersonalProjectTab;
  onSelectTeam: (teamId: string) => void;
  onBack: () => void;
  onTeamsChanged: () => Promise<void> | void;
};

type DetailStatus = "loading" | "ready" | "missing" | "error";
type SettingsNav = "members" | "norms" | "manage";

type EditForm = {
  name: string;
  description: string;
  norms: string;
  error: { field: "name" | "form"; text: string } | null;
};

export function PersonalProjectWorkspace({
  teamId,
  teams,
  initialTab = "dialogue",
  onSelectTeam,
  onBack,
  onTeamsChanged,
}: Props) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const setGroups = useAppStore((s) => s.setGroups);
  const { openGroupPane } = usePaneNavigation();

  const syncGroupsStore = useCallback(async () => {
    try {
      const listed = await window.agenticxDesktop?.listGroups?.();
      if (listed?.ok && Array.isArray(listed.groups)) {
        setGroups(mapGroupsFromApi(listed.groups));
      }
    } catch {
      /* best-effort sync */
    }
  }, [setGroups]);

  const [tab, setTab] = useState<PersonalProjectTab>(initialTab);
  const [settingsNav, setSettingsNav] = useState<SettingsNav>("members");
  const [detail, setDetail] = useState<TeamDetail | null>(null);
  const [status, setStatus] = useState<DetailStatus>("loading");
  const [detailError, setDetailError] = useState("");
  const [notice, setNotice] = useState<TeamNotice | null>(null);
  const [enablingGroup, setEnablingGroup] = useState(false);

  const [editForm, setEditForm] = useState<EditForm | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const reqSeq = useRef(0);

  const loadDetail = useCallback(async () => {
    const seq = ++reqSeq.current;
    try {
      const result = await getTeam(apiToken, teamId);
      if (seq !== reqSeq.current) return;
      setDetail(result);
      setStatus("ready");
      setDetailError("");
    } catch (err) {
      if (seq !== reqSeq.current) return;
      if (isTeamNotFound(err)) {
        setStatus("missing");
        void onTeamsChanged();
        return;
      }
      setStatus("error");
      setDetailError(errorDetail(err));
    }
  }, [apiToken, teamId, onTeamsChanged]);

  useEffect(() => {
    setDetail(null);
    setStatus("loading");
    setTab(initialTab);
    void loadDetail();
  }, [teamId, initialTab, loadDetail]);

  const currentTeam = detail?.team ?? null;
  const admin = currentTeam ? isAdmin(currentTeam, TEAM_SPACE_ACTOR) : false;

  const agentMembers = useMemo(
    () => (detail?.members ?? []).filter((m) => m.member_kind === "agent"),
    [detail?.members],
  );

  const tabs = useMemo<Array<{ id: PersonalProjectTab; label: string; icon: typeof MessageSquare }>>(() => {
    const all: Array<{ id: PersonalProjectTab; label: string; icon: typeof MessageSquare }> = [
      { id: "overview", label: t("teams.projectSpace.tabs.overview"), icon: LayoutGrid },
      { id: "dialogue", label: t("teams.projectSpace.tabs.dialogue"), icon: MessageSquare },
      { id: "tasks", label: t("teams.projectSpace.tabs.tasks"), icon: Kanban },
      ...(FLOW_CANVAS_ENTRY_ENABLED
        ? [{ id: "flows" as const, label: t("teams.projectSpace.tabs.flows"), icon: Workflow }]
        : []),
      { id: "artifacts", label: t("teams.projectSpace.tabs.artifacts"), icon: FolderOpen },
      { id: "settings", label: t("teams.projectSpace.tabs.settings"), icon: Settings },
    ];
    return all;
  }, [t]);

  const handleError = (err: unknown) => {
    const text = isTeamForbidden(err)
      ? t("teams.error.forbidden")
      : isCardVersionNotFound(err)
        ? t("teams.error.cardVersionNotFound")
        : isTeamApiError(err) && err.detail === "avatar_sync_failed"
          ? t("teams.card.syncFailed")
          : isMemberNotFound(err)
            ? ""
            : errorDetail(err);
    if (text) setNotice({ kind: "error", text });
    void loadDetail();
  };

  const handleMemberUpdated = (member: TeamMember, avatarSync?: AvatarSync) => {
    setDetail((current) =>
      current
        ? { ...current, members: current.members.map((item) => (item.member_id === member.member_id ? member : item)) }
        : current,
    );
    if (avatarSync) {
      setNotice({
        kind: avatarSync.status === "applied" ? "ok" : "warn",
        text: t(avatarSyncNoticeKey(avatarSync)),
      });
    }
  };

  const handleMemberRemoved = (memberId: string) => {
    setDetail((current) =>
      current ? { ...current, members: current.members.filter((item) => item.member_id !== memberId) } : current,
    );
  };

  const handleEnterGroupChat = () => {
    if (!currentTeam?.group_id) return;
    const avatarIds = agentMembers.map((m) => m.avatar_id).filter(Boolean);
    openGroupPane({ id: currentTeam.group_id, name: currentTeam.name, avatarIds });
  };

  const handleEnableGroupChat = async () => {
    if (!currentTeam || enablingGroup) return;
    setEnablingGroup(true);
    try {
      const res = await ensureTeamGroup(apiToken, currentTeam.id);
      setDetail((prev) => (prev ? { ...prev, team: res.team } : prev));
      void onTeamsChanged();
    } catch (err) {
      handleError(err);
    } finally {
      setEnablingGroup(false);
    }
  };

  const saveEdit = async () => {
    if (!currentTeam || !editForm || !editForm.name.trim() || savingEdit) return;
    setSavingEdit(true);
    setEditForm({ ...editForm, error: null });
    try {
      const updated = await updateTeam(apiToken, currentTeam.id, {
        name: editForm.name.trim(),
        description: editForm.description.trim(),
        norms: editForm.norms.trim(),
      });
      setDetail((prev) => (prev ? { ...prev, team: updated } : prev));
      setEditForm(null);
      await onTeamsChanged();
    } catch (err) {
      if (isTeamNameConflict(err)) {
        setEditForm({ ...editForm, error: { field: "name", text: t("teams.error.nameConflict") } });
      } else if (isTeamForbidden(err)) {
        setEditForm({ ...editForm, error: { field: "form", text: t("teams.error.forbidden") } });
        void loadDetail();
      } else {
        setEditForm({ ...editForm, error: { field: "form", text: errorDetail(err) } });
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const runDelete = async () => {
    if (!currentTeam || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await deleteTeam(apiToken, currentTeam.id);
    } catch (err) {
      if (isTeamForbidden(err)) {
        setDeleteError(t("teams.error.forbidden"));
        void loadDetail();
      } else {
        setDeleteError(isTeamNotFound(err) ? t("teams.teamMissing") : t("teams.error.deleteFailed"));
      }
      setDeleting(false);
      return;
    }
    setDeleting(false);
    setConfirmDelete(false);
    await onTeamsChanged();
    onBack();
  };

  return (
    <MainViewShell>
      {/* Single-row project context bar */}
      <div className="mb-6 flex flex-wrap items-center gap-3 border-b border-border pb-3.5 text-[13px]">
        <button
          type="button"
          onClick={onBack}
          aria-label={t("teams.projectSpace.backToOverview")}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-text-muted transition hover:bg-surface-hover hover:text-text-strong"
        >
          <ArrowLeft size={15} aria-hidden />
          <span>{t("teams.projectSpace.title")}</span>
        </button>

        <span className="text-border-strong" aria-hidden>/</span>

        <div className="relative flex items-center">
          <select
            aria-label={t("teams.projectSpace.switchProject")}
            value={teamId}
            onChange={(e) => onSelectTeam(e.target.value)}
            className="h-8 max-w-[220px] appearance-none truncate rounded-lg bg-transparent pl-2 pr-7 font-semibold text-text-strong hover:bg-surface-hover"
          >
            {teams.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <ChevronDown size={14} className="pointer-events-none absolute right-2 text-text-muted" aria-hidden />
        </div>

        <nav className="ml-auto flex flex-wrap items-center gap-1" aria-label={t("teams.projectSpace.title")}>
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-text-muted transition hover:bg-surface-hover hover:text-text-strong aria-pressed:bg-surface-cardStrong aria-pressed:font-medium aria-pressed:text-text-strong"
            >
              <Icon size={14} aria-hidden />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      </div>

      {status === "loading" ? (
        <div className="flex min-h-[240px] items-center justify-center text-[13px] text-text-faint">
          {t("teams.loading")}
        </div>
      ) : null}

      {status === "missing" ? (
        <div className="space-y-3 rounded-2xl border border-border bg-surface-card p-6">
          <p className="text-[13px] text-text-muted">{t("teams.teamMissing")}</p>
          <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={onBack}>
            {t("teams.projectSpace.backToOverview")}
          </button>
        </div>
      ) : null}

      {status === "error" ? (
        <div className="space-y-3 rounded-2xl border border-rose-500/25 bg-rose-500/[0.06] p-6">
          <p className="text-[13px] text-rose-400">{detailError}</p>
          <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => void loadDetail()}>
            {tCommon("retry")}
          </button>
        </div>
      ) : null}

      {status === "ready" && detail && currentTeam ? (
        <>
          {tab === "overview" ? (
            <ProjectOverviewPanel
              team={currentTeam}
              members={detail.members}
              onOpenGroup={(group) => openGroupPane(group)}
              onOpenTasks={() => setTab("tasks")}
              onOpenArtifacts={() => setTab("artifacts")}
              onNotice={setNotice}
            />
          ) : null}

          {tab === "dialogue" ? (
            <ProjectDialogueWorkbench
              team={currentTeam}
              members={detail.members}
              canEdit={admin}
              enablingGroup={enablingGroup}
              onEnterGroupChat={handleEnterGroupChat}
              onEnableGroupChat={() => void handleEnableGroupChat()}
              onOpenGroup={(group) => openGroupPane(group)}
              onGroupsChanged={() => void syncGroupsStore()}
              onOpenTasks={() => setTab("tasks")}
              onOpenFlows={() => setTab("flows")}
              onOpenArtifacts={() => setTab("artifacts")}
              onManageMembers={() => {
                setSettingsNav("members");
                setTab("settings");
              }}
              onMembersChanged={loadDetail}
              onMemberUpdated={handleMemberUpdated}
              onNotice={setNotice}
            />
          ) : null}

          {tab === "tasks" ? (
            <ProjectTasksBoard
              team={currentTeam}
              canEdit={admin}
              onOpenFlows={() => setTab("flows")}
              onNotice={setNotice}
            />
          ) : null}

          {tab === "flows" && FLOW_CANVAS_ENTRY_ENABLED ? (
            <TeamFlowsPanel
              key={currentTeam.id}
              team={currentTeam}
              members={detail.members}
              onNotice={setNotice}
            />
          ) : null}

          {tab === "artifacts" ? <ProjectArtifactsPanel team={currentTeam} /> : null}

          {tab === "settings" ? (
            <div className="grid gap-6 md:grid-cols-[190px_minmax(0,1fr)]">
              <aside className="space-y-1">
                {(
                  [
                    { id: "members", label: t("teams.projectSpace.settings.navMembers") },
                    { id: "norms", label: t("teams.projectSpace.settings.navNorms") },
                    { id: "manage", label: t("teams.projectSpace.settings.navManage") },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={settingsNav === item.id}
                    onClick={() => setSettingsNav(item.id)}
                    className="flex w-full items-center rounded-lg px-3 py-2 text-left text-[13px] text-text-muted hover:bg-surface-hover aria-pressed:bg-surface-cardStrong aria-pressed:font-medium aria-pressed:text-text-strong"
                  >
                    {item.label}
                  </button>
                ))}
              </aside>

              <div className="min-w-0 space-y-5">
                {settingsNav === "members" ? (
                  <TeamMembersPanel
                    key={currentTeam.id}
                    team={currentTeam}
                    members={detail.members}
                    onChanged={loadDetail}
                    onError={handleError}
                    onNotice={setNotice}
                    onMemberUpdated={handleMemberUpdated}
                    onMemberRemoved={handleMemberRemoved}
                  />
                ) : null}

                {settingsNav === "norms" ? (
                  <ProjectResourcesEditor
                    team={currentTeam}
                    canEdit={admin}
                    onUpdated={(updated) => {
                      setDetail((prev) => (prev ? { ...prev, team: updated } : prev));
                      void onTeamsChanged();
                    }}
                    onNotice={setNotice}
                  />
                ) : null}

                {settingsNav === "manage" ? (
                  <section className="rounded-2xl border border-border bg-surface-cardSolid p-5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <h3 className="text-[16px] font-semibold text-text-strong">{currentTeam.name}</h3>
                        {currentTeam.description ? (
                          <p className="mt-1.5 text-[13px] leading-relaxed text-text-muted">
                            {currentTeam.description}
                          </p>
                        ) : null}
                      </div>
                      {admin ? (
                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            className={SMALL_BUTTON_CLASS}
                            onClick={() =>
                              setEditForm({
                                name: currentTeam.name,
                                description: currentTeam.description,
                                norms: currentTeam.norms,
                                error: null,
                              })
                            }
                          >
                            {t("teams.projectSpace.settings.editProject")}
                          </button>
                          <button
                            type="button"
                            className={SMALL_BUTTON_CLASS}
                            onClick={() => {
                              setDeleteError("");
                              setConfirmDelete(true);
                            }}
                          >
                            {t("teams.projectSpace.settings.deleteProject")}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </section>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      <Modal
        open={editForm !== null}
        title={t("teams.projectSpace.settings.editProject")}
        onClose={() => {
          if (!savingEdit) setEditForm(null);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={savingEdit}
              onClick={() => setEditForm(null)}
            >
              {tCommon("cancel")}
            </button>
            <button
              type="button"
              className={PRIMARY_BUTTON_CLASS}
              disabled={!editForm?.name.trim() || savingEdit}
              onClick={() => void saveEdit()}
            >
              {tCommon("save")}
            </button>
          </div>
        }
      >
        {editForm ? (
          <div className="space-y-3">
            <label className="block text-sm text-text-muted">
              {t("teams.form.name")}
              <input
                className={FIELD_CLASS}
                value={editForm.name}
                autoComplete="off"
                onChange={(e) => setEditForm({ ...editForm, name: e.target.value, error: null })}
              />
            </label>
            {editForm.error?.field === "name" ? (
              <p className="text-[11px] text-rose-400">{editForm.error.text}</p>
            ) : null}
            <label className="block text-sm text-text-muted">
              {t("teams.form.description")}
              <input
                className={FIELD_CLASS}
                value={editForm.description}
                autoComplete="off"
                onChange={(e) => setEditForm({ ...editForm, description: e.target.value, error: null })}
              />
            </label>
            <label className="block text-sm text-text-muted">
              {t("teams.form.norms")}
              <textarea
                className={`${FIELD_CLASS} min-h-[72px] resize-y`}
                value={editForm.norms}
                onChange={(e) => setEditForm({ ...editForm, norms: e.target.value, error: null })}
              />
            </label>
            {editForm.error?.field === "form" ? (
              <p className="text-[11px] text-rose-400">{editForm.error.text}</p>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={confirmDelete}
        title={t("teams.projectSpace.settings.deleteProject")}
        onClose={() => {
          if (!deleting) setConfirmDelete(false);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={deleting}
              onClick={() => setConfirmDelete(false)}
            >
              {tCommon("cancel")}
            </button>
            <button
              type="button"
              className={DANGER_BUTTON_CLASS}
              disabled={deleting}
              onClick={() => void runDelete()}
            >
              {tCommon("delete")}
            </button>
          </div>
        }
      >
        <div className="space-y-2 text-sm text-text-muted">
          <p>{t("teams.deleteBody", { name: currentTeam?.name ?? "" })}</p>
          {deleteError ? <p className="text-[11px] text-rose-400">{deleteError}</p> : null}
        </div>
      </Modal>

      <Toast
        open={notice !== null}
        message={notice?.text ?? ""}
        onClose={() => setNotice(null)}
        variant={notice?.kind === "ok" ? "default" : "warning"}
      />
    </MainViewShell>
  );
}
