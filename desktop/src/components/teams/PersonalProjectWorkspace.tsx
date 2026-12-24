import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Bot,
  Camera,
  Cloud,
  FileText,
  FolderGit2,
  FolderOpen,
  Kanban,
  LayoutGrid,
  MessageSquare,
  Pencil,
  Settings,
  Users,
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
  updateTeamAssistant,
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
import { ProjectAvatar } from "./ProjectAvatar";
import { PROJECT_AVATAR_PRESETS } from "./project-avatars";
import { ProjectSwitcherMenu } from "./ProjectSwitcherMenu";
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
type SettingsNav = "overview" | "norms" | "repos" | "env";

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
  const { openGroupPane, openTeamAssistantPane } = usePaneNavigation();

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
  const [settingsNav, setSettingsNav] = useState<SettingsNav>("overview");
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const [assistantNameDraft, setAssistantNameDraft] = useState("团队助理");
  const [savingAssistant, setSavingAssistant] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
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
    setSettingsNav("overview");
    void loadDetail();
  }, [teamId, initialTab, loadDetail]);

  const currentTeam = detail?.team ?? null;
  const switcherTeam = currentTeam ?? teams.find((item) => item.id === teamId) ?? teams[0] ?? null;

  const currentTeamId = currentTeam?.id ?? null;
  const currentAssistantName = currentTeam?.assistant?.name ?? "";
  const currentTeamName = currentTeam?.name ?? "";
  useEffect(() => {
    if (!currentTeamId) return;
    setAssistantNameDraft(currentAssistantName.trim() || "团队助理");
    setDraftName(currentTeamName);
    setEditingName(false);
    setShowAvatarPicker(false);
    // Only a team switch resets these drafts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTeamId]);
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

  const handleSelectAvatar = async (avatarUrl: string) => {
    if (!currentTeam || currentTeam.avatar_url === avatarUrl) {
      setShowAvatarPicker(false);
      return;
    }
    try {
      const updated = await updateTeam(apiToken, currentTeam.id, { avatar_url: avatarUrl });
      setDetail((prev) => (prev ? { ...prev, team: updated } : prev));
      setShowAvatarPicker(false);
      void onTeamsChanged();
    } catch (err) {
      handleError(err);
    }
  };

  const handleAvatarFile = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 350 * 1024) {
      setNotice({
        kind: "error",
        text: t("teams.projectSpace.create.avatarTooLarge", {
          defaultValue: "头像图片不能超过 350KB，请换一张更小的图片",
        }),
      });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        void handleSelectAvatar(reader.result);
      }
    };
    reader.onerror = () => {
      setNotice({
        kind: "error",
        text: t("teams.projectSpace.create.avatarReadFailed", {
          defaultValue: "头像图片读取失败，请重试",
        }),
      });
    };
    reader.readAsDataURL(file);
  };

  const saveInlineName = async () => {
    if (!currentTeam || savingName) return;
    const name = draftName.trim();
    if (!name || name === currentTeam.name) {
      setEditingName(false);
      return;
    }
    setSavingName(true);
    try {
      const updated = await updateTeam(apiToken, currentTeam.id, { name });
      setDetail((prev) => (prev ? { ...prev, team: updated } : prev));
      setEditingName(false);
      void onTeamsChanged();
    } catch (err) {
      if (isTeamNameConflict(err)) {
        setNotice({ kind: "error", text: t("teams.error.nameConflict") });
      } else {
        handleError(err);
      }
    } finally {
      setSavingName(false);
    }
  };

  const saveAssistantName = async () => {
    if (!currentTeam || savingAssistant) return;
    const name = assistantNameDraft.trim() || "团队助理";
    setSavingAssistant(true);
    try {
      await updateTeamAssistant(apiToken, currentTeam.id, { name });
      setAssistantNameDraft(name);
      setNotice({
        kind: "ok",
        text: t("teams.projectSpace.settings.assistantSaved", { defaultValue: "团队助理称呼已保存" }),
      });
      await loadDetail();
      void onTeamsChanged();
    } catch (err) {
      handleError(err);
    } finally {
      setSavingAssistant(false);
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

  const renderSettingsContent = () => {
    switch (settingsNav) {
      case "overview":
        return currentTeam && detail ? (
          <>
            <section className="rounded-2xl border border-border bg-surface-cardSolid p-5">
              <div className="flex items-start gap-4">
                <div className="shrink-0">
                  <button
                    type="button"
                    aria-label={t("teams.projectSpace.settings.changeAvatar", { defaultValue: "更换项目头像" })}
                    title={t("teams.projectSpace.settings.changeAvatar", { defaultValue: "更换项目头像" })}
                    onClick={() => setShowAvatarPicker((value) => !value)}
                    className="rounded-xl outline-none transition hover:opacity-90 focus-visible:ring-2 focus-visible:ring-emerald-400"
                  >
                    <ProjectAvatar
                      avatarUrl={currentTeam.avatar_url}
                      name={currentTeam.name}
                      seed={currentTeam.id}
                      size="lg"
                    />
                  </button>
                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    aria-hidden
                    tabIndex={-1}
                    onChange={(e) => {
                      handleAvatarFile(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  {editingName ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        aria-label={t("teams.projectSpace.settings.projectName", { defaultValue: "项目名称" })}
                        className={`${FIELD_CLASS} mt-0 max-w-[260px]`}
                        value={draftName}
                        autoComplete="off"
                        onChange={(e) => setDraftName(e.target.value)}
                      />
                      <button
                        type="button"
                        className={SMALL_BUTTON_CLASS}
                        disabled={savingName || !draftName.trim()}
                        aria-label={t("teams.projectSpace.settings.saveProjectName", {
                          defaultValue: "保存项目名称",
                        })}
                        onClick={() => void saveInlineName()}
                      >
                        {tCommon("save")}
                      </button>
                      <button
                        type="button"
                        className={SMALL_BUTTON_CLASS}
                        disabled={savingName}
                        aria-label={t("teams.projectSpace.settings.cancelEditProjectName", {
                          defaultValue: "取消编辑项目名称",
                        })}
                        onClick={() => {
                          setDraftName(currentTeam.name);
                          setEditingName(false);
                        }}
                      >
                        {tCommon("cancel")}
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <h3 className="min-w-0 truncate text-[16px] font-semibold text-text-strong">
                        {currentTeam.name}
                      </h3>
                      {admin ? (
                        <button
                          type="button"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-text-muted transition hover:bg-surface-hover hover:text-text-strong"
                          aria-label={t("teams.projectSpace.settings.editProjectName", {
                            defaultValue: "编辑项目名称",
                          })}
                          title={t("teams.projectSpace.settings.editProjectName", {
                            defaultValue: "编辑项目名称",
                          })}
                          onClick={() => {
                            setDraftName(currentTeam.name);
                            setEditingName(true);
                          }}
                        >
                          <Pencil size={14} aria-hidden />
                        </button>
                      ) : null}
                    </div>
                  )}
                  {currentTeam.description ? (
                    <p className="mt-1.5 text-[13px] leading-relaxed text-text-muted">{currentTeam.description}</p>
                  ) : null}
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-text-subtle">
                      {t("teams.projectSpace.settings.assistantNameTitle", { defaultValue: "团队助理称呼" })}
                    </span>
                    <input
                      aria-label={t("teams.projectSpace.settings.assistantNameTitle", {
                        defaultValue: "团队助理称呼",
                      })}
                      className={`${FIELD_CLASS} mt-0 max-w-[180px]`}
                      value={assistantNameDraft}
                      disabled={!admin || savingAssistant}
                      autoComplete="off"
                      onChange={(e) => setAssistantNameDraft(e.target.value)}
                    />
                    <button
                      type="button"
                      className={SMALL_BUTTON_CLASS}
                      disabled={!admin || savingAssistant}
                      aria-label={t("teams.projectSpace.settings.saveAssistantName", {
                        defaultValue: "保存团队助理称呼",
                      })}
                      onClick={() => void saveAssistantName()}
                    >
                      {tCommon("save")}
                    </button>
                  </div>
                </div>
              </div>

              {showAvatarPicker ? (
                <div className="mt-4">
                  <div
                    className="grid max-w-[320px] grid-cols-5 gap-2"
                    role="group"
                    aria-label={t("teams.projectSpace.create.chooseAvatar", { defaultValue: "选择项目头像" })}
                  >
                    {PROJECT_AVATAR_PRESETS.map((preset) => (
                      <button
                        key={preset.key}
                        type="button"
                        aria-label={preset.label}
                        aria-pressed={currentTeam.avatar_url === preset.key}
                        title={preset.label}
                        onClick={() => void handleSelectAvatar(preset.key)}
                        className={`aspect-square overflow-hidden rounded-xl outline-none transition hover:opacity-90 focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                          currentTeam.avatar_url === preset.key
                            ? "ring-2 ring-emerald-400"
                            : "ring-1 ring-border"
                        }`}
                      >
                        <img src={preset.dataUrl} alt="" className="h-full w-full object-cover" draggable={false} />
                      </button>
                    ))}
                    <button
                      type="button"
                      aria-label={t("teams.projectSpace.create.uploadAvatar", { defaultValue: "上传自定义头像" })}
                      title={t("teams.projectSpace.create.uploadAvatar", { defaultValue: "上传自定义头像" })}
                      onClick={() => avatarInputRef.current?.click()}
                      className="flex aspect-square items-center justify-center rounded-xl border border-dashed border-border bg-surface-card text-text-muted outline-none transition hover:border-border-strong hover:text-text-strong focus-visible:ring-2 focus-visible:ring-emerald-400"
                    >
                      <Camera size={18} aria-hidden />
                    </button>
                  </div>
                </div>
              ) : null}
            </section>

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

            <section className="rounded-2xl border border-border bg-surface-cardSolid p-5">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <h3 className="text-[13px] font-medium text-rose-400">
                    {t("teams.projectSpace.settings.deleteProject")}
                  </h3>
                  <p className="mt-1 text-xs text-text-muted">
                    {t("teams.projectSpace.settings.deleteProjectHint", {
                      defaultValue: "删除后该项目及相关数据将不可恢复。",
                    })}
                  </p>
                </div>
                {admin ? (
                  <button
                    type="button"
                    className={`${SMALL_BUTTON_CLASS} shrink-0 text-rose-400`}
                    onClick={() => {
                      setDeleteError("");
                      setConfirmDelete(true);
                    }}
                  >
                    {t("teams.projectSpace.settings.deleteProject")}
                  </button>
                ) : null}
              </div>
            </section>
          </>
        ) : null;
      case "norms":
        return currentTeam ? (
          <ProjectResourcesEditor
            section="norms"
            team={currentTeam}
            canEdit={admin}
            onUpdated={(updated) => {
              setDetail((prev) => (prev ? { ...prev, team: updated } : prev));
              void onTeamsChanged();
            }}
            onNotice={setNotice}
          />
        ) : null;
      case "repos":
        return currentTeam ? (
          <ProjectResourcesEditor
            section="repos"
            team={currentTeam}
            canEdit={admin}
            onUpdated={(updated) => {
              setDetail((prev) => (prev ? { ...prev, team: updated } : prev));
              void onTeamsChanged();
            }}
            onNotice={setNotice}
          />
        ) : null;
      case "env":
        return currentTeam ? (
          <ProjectResourcesEditor
            section="env"
            team={currentTeam}
            canEdit={admin}
            onUpdated={(updated) => {
              setDetail((prev) => (prev ? { ...prev, team: updated } : prev));
              void onTeamsChanged();
            }}
            onNotice={setNotice}
          />
        ) : null;
      default: {
        const _never: never = settingsNav;
        return _never;
      }
    }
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

        {switcherTeam ? (
          <ProjectSwitcherMenu
            currentTeam={switcherTeam}
            teams={teams}
            onSelectTeam={onSelectTeam}
            onOpenSettings={() => {
              setSettingsNav("overview");
              setTab("settings");
            }}
          />
        ) : null}

        <nav className="ml-auto flex flex-wrap items-center gap-1" aria-label={t("teams.projectSpace.title")}>
          <button
            type="button"
            disabled={!currentTeam}
            onClick={() => {
              if (currentTeam) openTeamAssistantPane(currentTeam);
            }}
            aria-label={t("teams.projectSpace.settings.teamAssistant", { defaultValue: "团队助理" })}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-text-muted transition hover:bg-surface-hover hover:text-text-strong disabled:opacity-50"
          >
            <Bot size={14} aria-hidden />
            <span>{t("teams.projectSpace.settings.teamAssistant", { defaultValue: "团队助理" })}</span>
          </button>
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
                setSettingsNav("overview");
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
                    {
                      id: "overview",
                      label: t("teams.projectSpace.settings.navOverview", { defaultValue: "项目概览" }),
                      icon: Users,
                    },
                    {
                      id: "norms",
                      label: t("teams.projectSpace.settings.navNormsTitle", { defaultValue: "项目工作规范" }),
                      icon: FileText,
                    },
                    {
                      id: "repos",
                      label: t("teams.projectSpace.settings.navRepos", { defaultValue: "代码仓库 / 目录" }),
                      icon: FolderGit2,
                    },
                    {
                      id: "env",
                      label: t("teams.projectSpace.settings.navEnv", { defaultValue: "云端开发环境" }),
                      icon: Cloud,
                    },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={settingsNav === item.id}
                      onClick={() => setSettingsNav(item.id)}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-text-muted hover:bg-surface-hover aria-pressed:bg-surface-cardStrong aria-pressed:font-medium aria-pressed:text-text-strong"
                    >
                      <Icon size={14} aria-hidden className="shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </aside>

              <div className="min-w-0 space-y-5">{renderSettingsContent()}</div>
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
