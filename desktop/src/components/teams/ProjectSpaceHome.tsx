import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderKanban, Kanban, Plus, Search, Users } from "lucide-react";
import type { CollabProjectSummary, CollabRoomListItem } from "../../../electron/collab-room-client";
import { usePaneNavigation } from "../../hooks/usePaneNavigation";
import { useAppStore } from "../../store";
import { mapGroupsFromApi } from "../../utils/splash-preload-core";
import { MainViewShell } from "../ds/MainViewShell";
import { Modal } from "../ds/Modal";
import { Toast } from "../ds/Toast";
import {
  createTeam,
  errorDetail,
  isTeamNameConflict,
  type Team,
} from "./api";
import { GlobalTasksBoard } from "./GlobalTasksBoard";
import { LegacyGroupsDrawer } from "./LegacyGroupsDrawer";
import type { PersonalProjectTab } from "./PersonalProjectWorkspace";
import {
  FIELD_CLASS,
  MODAL_PANEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
} from "./styles";
import type { TeamNotice } from "./TeamMembersPanel";

type ListStatus = "loading" | "ready" | "unavailable" | "error";
type FilterKind = "all" | "personal" | "collab";
type CreateKind = "personal" | "collab";
type HomeView = "projects" | "globalTasks";

type Props = {
  teams: Team[];
  localStatus: ListStatus;
  onRetryLocal: () => void;
  onOpenPersonal: (teamId: string, initialTab?: PersonalProjectTab) => void;
  onOpenSharedTeam: (roomId: string) => void;
  onCreatedPersonal: (team: Team) => void;
};

const CARD_CLASS =
  "agx-market-card group flex h-full min-h-[132px] w-full min-w-0 cursor-pointer flex-col rounded-xl border border-border bg-surface-cardSolid p-5 text-left outline-none transition hover:border-border-strong focus-visible:ring-1 focus-visible:ring-[rgba(var(--theme-color-rgb,59,130,246),0.35)]";

export function ProjectSpaceHome({
  teams,
  localStatus,
  onRetryLocal,
  onOpenPersonal,
  onOpenSharedTeam,
  onCreatedPersonal,
}: Props) {
  const { t } = useTranslation("workspace");
  const { t: tCommon } = useTranslation("common");
  const apiToken = useAppStore((s) => s.apiToken);
  const groups = useAppStore((s) => s.groups);
  const setGroups = useAppStore((s) => s.setGroups);
  const openProject = useAppStore((s) => s.openProject);
  const openSettings = useAppStore((s) => s.openSettings);
  const { openGroupPane } = usePaneNavigation();

  const [homeView, setHomeView] = useState<HomeView>("projects");
  const [filter, setFilter] = useState<FilterKind>("all");
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<TeamNotice | null>(null);

  const [loggedIn, setLoggedIn] = useState(false);
  const [collabProjects, setCollabProjects] = useState<CollabProjectSummary[]>([]);
  const [sharedTeams, setSharedTeams] = useState<CollabRoomListItem[]>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [createKind, setCreateKind] = useState<CreateKind>("personal");
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [norms, setNorms] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");

  const loadEnterprise = useCallback(async () => {
    const bridge = window.agenticxDesktop;
    if (!bridge?.loadEnterpriseAccount) {
      setLoggedIn(false);
      setCollabProjects([]);
      setSharedTeams([]);
      return;
    }
    try {
      const account = await bridge.loadEnterpriseAccount();
      const signedIn = Boolean(account?.ok && account.loggedIn);
      setLoggedIn(signedIn);
      if (!signedIn) {
        setCollabProjects([]);
        setSharedTeams([]);
        return;
      }
      const [projRes, roomsRes] = await Promise.all([
        bridge.collabProjectList?.().catch(() => ({ ok: false as const })),
        bridge.collabRoomList?.().catch(() => ({ ok: false as const })),
      ]);
      setCollabProjects(projRes?.ok && projRes.data ? projRes.data.projects : []);
      const activeShared =
        roomsRes?.ok && roomsRes.data
          ? roomsRes.data.rooms.filter(
              (room) => room?.id && room.room_kind === "team" && room.project_id === null && !room.archived_at,
            )
          : [];
      setSharedTeams(activeShared);
    } catch {
      setLoggedIn(false);
      setCollabProjects([]);
      setSharedTeams([]);
    }
  }, []);

  useEffect(() => {
    void loadEnterprise();
    const off = window.agenticxDesktop?.onEnterpriseAccountChanged?.(() => {
      void loadEnterprise();
    });
    return () => {
      off?.();
    };
  }, [loadEnterprise]);

  const boundGroupIds = useMemo(
    () => new Set(teams.map((item) => item.group_id).filter((id): id is string => Boolean(id))),
    [teams],
  );

  const legacyGroups = useMemo(
    () =>
      localStatus === "loading"
        ? []
        : groups.filter((group) => !group.teamId && !boundGroupIds.has(group.id)),
    [localStatus, groups, boundGroupIds],
  );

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

  const needle = query.trim().toLowerCase();
  const matches = useCallback(
    (title: string, desc = "") =>
      !needle || title.toLowerCase().includes(needle) || desc.toLowerCase().includes(needle),
    [needle],
  );

  const visiblePersonalTeams = useMemo(
    () => (filter === "collab" ? [] : teams.filter((item) => matches(item.name, item.description))),
    [filter, teams, matches],
  );

  const visibleLegacyGroups = useMemo(
    () => (filter === "collab" ? [] : legacyGroups.filter((item) => matches(item.name))),
    [filter, legacyGroups, matches],
  );

  const visibleCollabProjects = useMemo(
    () =>
      filter === "personal" || !loggedIn
        ? []
        : collabProjects.filter((item) => matches(item.name, item.instructions)),
    [filter, loggedIn, collabProjects, matches],
  );

  const visibleSharedTeams = useMemo(
    () =>
      filter === "personal" || !loggedIn
        ? []
        : sharedTeams.filter((item) => matches(item.title)),
    [filter, loggedIn, sharedTeams, matches],
  );

  const totalVisible =
    visiblePersonalTeams.length +
    visibleCollabProjects.length +
    visibleSharedTeams.length;

  const openCreateDialog = () => {
    setCreateKind(filter === "collab" ? "collab" : "personal");
    setName("");
    setGoal("");
    setNorms("");
    setCreateError("");
    setCreateOpen(true);
  };

  const canSubmit =
    !creating &&
    name.trim().length > 0 &&
    (createKind === "personal" || (loggedIn && name.trim().length <= 15));

  const submitCreate = async () => {
    if (!canSubmit) return;
    setCreating(true);
    setCreateError("");
    try {
      if (createKind === "personal") {
        const created = await createTeam(apiToken, {
          name: name.trim(),
          description: goal.trim(),
          norms: norms.trim(),
          auto_create_group: true,
        });
        setCreateOpen(false);
        void syncGroupsStore();
        window.dispatchEvent(new CustomEvent("agenticx:spaces:changed"));
        onCreatedPersonal(created);
      } else {
        const res = await window.agenticxDesktop.collabProjectCreate({
          name: name.trim(),
          ...(goal.trim() ? { instructions: goal.trim() } : {}),
        });
        if (!res.ok || !res.data?.project?.id) {
          setCreateError(res.error || t("teams.shared.failed"));
          return;
        }
        setCreateOpen(false);
        void loadEnterprise();
        openProject(res.data.project.id);
      }
    } catch (err) {
      if (isTeamNameConflict(err)) {
        setCreateError(t("teams.error.nameConflict"));
      } else {
        setCreateError(errorDetail(err));
      }
    } finally {
      setCreating(false);
    }
  };

  return (
    <MainViewShell>
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-text-strong">
              {t("teams.projectSpace.title")}
            </h1>
            <div className="inline-flex rounded-lg border border-border bg-surface-card p-0.5 text-xs">
              <button
                type="button"
                aria-pressed={homeView === "projects"}
                onClick={() => setHomeView("projects")}
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-text-muted transition hover:text-text-strong aria-pressed:bg-surface-cardSolid aria-pressed:font-medium aria-pressed:text-text-strong"
              >
                <FolderKanban size={13} aria-hidden />
                <span>{t("teams.projectSpace.globalBoard.viewProjects")}</span>
              </button>
              <button
                type="button"
                aria-pressed={homeView === "globalTasks"}
                onClick={() => setHomeView("globalTasks")}
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-text-muted transition hover:text-text-strong aria-pressed:bg-surface-cardSolid aria-pressed:font-medium aria-pressed:text-text-strong"
              >
                <Kanban size={13} aria-hidden />
                <span>{t("teams.projectSpace.globalBoard.viewGlobalTasks")}</span>
              </button>
            </div>
          </div>
          <p className="mt-1.5 text-[13px] leading-relaxed text-text-muted">
            {t("teams.projectSpace.subtitle")}
          </p>
        </div>
        <button
          type="button"
          className={`${PRIMARY_BUTTON_CLASS} shrink-0`}
          onClick={openCreateDialog}
        >
          <Plus size={15} strokeWidth={2} aria-hidden />
          <span>{t("teams.projectSpace.newProject")}</span>
        </button>
      </div>

      {homeView === "globalTasks" ? (
        <GlobalTasksBoard
          teams={teams}
          onOpenProject={(teamId, targetTab) => onOpenPersonal(teamId, targetTab)}
        />
      ) : (
      <>
      {/* Filter & Search bar */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex items-center gap-1 text-[13px]">
          {(
            [
              { id: "all", label: t("teams.projectSpace.filterAll") },
              { id: "personal", label: t("teams.projectSpace.filterPersonal") },
              { id: "collab", label: t("teams.projectSpace.filterCollab") },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
              className="rounded-lg px-3 py-1.5 text-text-muted transition hover:bg-surface-hover hover:text-text-strong aria-pressed:bg-surface-cardStrong aria-pressed:font-medium aria-pressed:text-text-strong"
            >
              {item.label}
            </button>
          ))}
        </div>

        <label className="flex h-8 items-center gap-2 rounded-lg border border-border bg-surface-card px-2.5 text-text-muted focus-within:border-border-strong">
          <Search size={14} aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("teams.projectSpace.searchPlaceholder")}
            aria-label={t("teams.projectSpace.searchPlaceholder")}
            className="w-48 bg-transparent text-xs text-text-primary outline-none placeholder:text-text-faint"
          />
        </label>
      </div>

      {/* Studio local team API error (non-blocking for collaborative projects) */}
      {filter !== "collab" && localStatus === "unavailable" ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-card px-4 py-3 text-xs text-text-muted">
          <span>{t("teams.unavailable")}</span>
          <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={onRetryLocal}>
            {tCommon("retry")}
          </button>
        </div>
      ) : null}

      {filter !== "collab" && localStatus === "error" ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/25 bg-rose-500/[0.06] px-4 py-3 text-xs text-rose-400">
          <span>{t("teams.error.loadFailed")}</span>
          <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={onRetryLocal}>
            {tCommon("retry")}
          </button>
        </div>
      ) : null}

      {/* Sign-in prompt when viewing collaborative filter without enterprise login */}
      {filter === "collab" && !loggedIn ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 rounded-2xl border border-border bg-surface-card px-6 py-12 text-center">
          <Users size={22} className="text-text-muted" aria-hidden />
          <p className="text-[13px] text-text-muted">{t("teams.projectSpace.signInCollab")}</p>
          <button
            type="button"
            className={PRIMARY_BUTTON_CLASS}
            onClick={() => openSettings("account")}
          >
            {t("teams.shared.signIn")}
          </button>
        </div>
      ) : localStatus === "loading" && totalVisible === 0 ? (
        <div className="flex items-center justify-center py-20 text-[13px] text-text-faint">
          {t("teams.loading")}
        </div>
      ) : totalVisible === 0 ? (
        <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 rounded-2xl border border-border bg-surface-card px-8 py-14 text-center">
          <FolderKanban size={24} className="text-text-muted" aria-hidden />
          <p className="max-w-md text-[13px] leading-relaxed text-text-muted">
            {needle
              ? t("teams.projectSpace.emptySearch")
              : filter === "personal"
                ? t("teams.projectSpace.emptyPersonal")
                : filter === "collab"
                  ? t("teams.projectSpace.emptyCollab")
                  : t("teams.projectSpace.emptyAll")}
          </p>
          {!needle ? (
            <button type="button" className={PRIMARY_BUTTON_CLASS} onClick={openCreateDialog}>
              <Plus size={14} aria-hidden />
              <span>{t("teams.projectSpace.newProject")}</span>
            </button>
          ) : null}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {visiblePersonalTeams.map((team) => (
            <button
              key={`team:${team.id}`}
              type="button"
              className={CARD_CLASS}
              onClick={() => onOpenPersonal(team.id)}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="truncate text-[15px] font-semibold text-text-strong">
                  {team.name}
                </span>
                <span className="shrink-0 rounded-md border border-border bg-surface-card px-2 py-0.5 text-[11px] text-text-muted">
                  {t("teams.projectSpace.badgePersonal")}
                </span>
              </div>
              <p className="mt-2 line-clamp-2 flex-1 text-[12.5px] leading-relaxed text-text-muted">
                {team.description || team.norms || "—"}
              </p>
              <div className="mt-3 flex items-center justify-between border-t border-border pt-2.5 text-[11px] text-text-faint">
                <span>{team.group_id ? t("teams.projectSpace.groupReady") : t("teams.projectSpace.badgePersonal")}</span>
                <FolderKanban size={13} aria-hidden />
              </div>
            </button>
          ))}

          {visibleCollabProjects.map((project) => (
            <button
              key={`collab:${project.id}`}
              type="button"
              className={CARD_CLASS}
              onClick={() => openProject(project.id)}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="truncate text-[15px] font-semibold text-text-strong">
                  {project.name}
                </span>
                <span className="shrink-0 rounded-md bg-[rgba(var(--theme-color-rgb,59,130,246),0.14)] px-2 py-0.5 text-[11px] font-medium text-[rgb(var(--theme-color-rgb,59,130,246))]">
                  {t("teams.projectSpace.badgeCollab")}
                </span>
              </div>
              <p className="mt-2 line-clamp-2 flex-1 text-[12.5px] leading-relaxed text-text-muted">
                {project.instructions || "—"}
              </p>
              <div className="mt-3 flex items-center justify-between border-t border-border pt-2.5 text-[11px] text-text-faint">
                <span>{t("teams.projectSpace.memberCount", { count: project.member_count })}</span>
                <Users size={13} aria-hidden />
              </div>
            </button>
          ))}

          {visibleSharedTeams.map((room) => (
            <button
              key={`shared:${room.id}`}
              type="button"
              className={CARD_CLASS}
              onClick={() => onOpenSharedTeam(room.id)}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="truncate text-[15px] font-semibold text-text-strong">
                  {room.title}
                </span>
                <span className="shrink-0 rounded-md bg-[rgba(var(--theme-color-rgb,59,130,246),0.14)] px-2 py-0.5 text-[11px] font-medium text-[rgb(var(--theme-color-rgb,59,130,246))]">
                  {t("teams.projectSpace.badgeCollabSpace")}
                </span>
              </div>
              <p className="mt-2 flex-1 text-[12.5px] leading-relaxed text-text-muted">
                {t("teams.shared.metaHint")}
              </p>
              <div className="mt-3 flex items-center justify-between border-t border-border pt-2.5 text-[11px] text-text-faint">
                <span>{t("teams.projectSpace.memberCount", { count: room.member_count ?? 1 })}</span>
                <Users size={13} aria-hidden />
              </div>
            </button>
          ))}
        </div>
      )}

      {filter !== "collab" && visibleLegacyGroups.length > 0 ? (
        <div className="mt-6">
          <LegacyGroupsDrawer
            groups={visibleLegacyGroups}
            teams={teams}
            onOpenGroup={openGroupPane}
            onAdopted={(groupId, teamId) => {
              setGroups(
                groups.map((item) =>
                  item.id === groupId ? { ...item, teamId, groupKind: "sub" } : item,
                ),
              );
              void syncGroupsStore();
            }}
            onPromoted={(createdTeam) => {
              if (createdTeam.group_id) {
                setGroups(
                  groups.map((item) =>
                    item.id === createdTeam.group_id
                      ? { ...item, teamId: createdTeam.id, groupKind: "main" }
                      : item,
                  ),
                );
              }
              void syncGroupsStore();
              onCreatedPersonal(createdTeam);
            }}
            onNotice={setNotice}
          />
        </div>
      ) : null}
      </>
      )}

      <Toast
        open={notice !== null}
        message={notice?.text ?? ""}
        onClose={() => setNotice(null)}
        variant={notice?.kind === "ok" ? "default" : "warning"}
      />

      {/* New Project Dialog */}
      <Modal
        open={createOpen}
        title={t("teams.projectSpace.create.title")}
        onClose={() => {
          if (!creating) setCreateOpen(false);
        }}
        backdropClassName="bg-black/75"
        panelClassName={MODAL_PANEL_CLASS}
      >
        <div role="dialog" aria-label={t("teams.projectSpace.create.title")} className="space-y-4 text-[13px]">
          <div>
            <p className="mb-2 text-xs font-medium text-text-muted">
              {t("teams.projectSpace.create.kind")}
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {(
                [
                  {
                    id: "personal" as const,
                    title: t("teams.projectSpace.create.personalTitle"),
                    hint: t("teams.projectSpace.create.personalHint"),
                  },
                  {
                    id: "collab" as const,
                    title: t("teams.projectSpace.create.collabTitle"),
                    hint: t("teams.projectSpace.create.collabHint"),
                  },
                ]
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={createKind === option.id}
                  onClick={() => {
                    setCreateKind(option.id);
                    setCreateError("");
                  }}
                  className="rounded-xl border border-border bg-surface-card p-3 text-left transition hover:bg-surface-hover aria-pressed:border-text-strong aria-pressed:bg-surface-cardSolid"
                >
                  <div className="font-medium text-text-strong">{option.title}</div>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-text-muted">{option.hint}</p>
                </button>
              ))}
            </div>
          </div>

          {createKind === "collab" && !loggedIn ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-card p-3 text-xs text-text-muted">
              <span>{t("teams.projectSpace.create.collabNeedLogin")}</span>
              <button
                type="button"
                className={SECONDARY_BUTTON_CLASS}
                onClick={() => {
                  setCreateOpen(false);
                  openSettings("account");
                }}
              >
                {t("teams.shared.signIn")}
              </button>
            </div>
          ) : (
            <>
              <label className="block text-sm text-text-muted">
                {t("teams.projectSpace.create.name")}
                <input
                  autoFocus
                  className={FIELD_CLASS}
                  value={name}
                  maxLength={createKind === "collab" ? 15 : 64}
                  autoComplete="off"
                  placeholder={t("teams.projectSpace.create.namePlaceholder")}
                  onChange={(e) => {
                    setName(e.target.value);
                    setCreateError("");
                  }}
                />
              </label>
              {createKind === "collab" ? (
                <p className="-mt-2 text-[11px] text-text-faint">
                  {t("teams.projectSpace.create.collabNameLimit")}
                </p>
              ) : null}

              <label className="block text-sm text-text-muted">
                {t("teams.projectSpace.create.goal")}
                <input
                  className={FIELD_CLASS}
                  value={goal}
                  autoComplete="off"
                  placeholder={t("teams.projectSpace.create.goalPlaceholder")}
                  onChange={(e) => setGoal(e.target.value)}
                />
              </label>

              {createKind === "personal" ? (
                <label className="block text-sm text-text-muted">
                  {t("teams.projectSpace.create.norms")}
                  <textarea
                    className={`${FIELD_CLASS} min-h-[68px] resize-y`}
                    value={norms}
                    placeholder={t("teams.projectSpace.create.normsPlaceholder")}
                    onChange={(e) => setNorms(e.target.value)}
                  />
                </label>
              ) : null}
            </>
          )}

          {createError ? (
            <p role="alert" className="text-xs text-rose-400">
              {createError}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={creating}
              onClick={() => setCreateOpen(false)}
            >
              {tCommon("cancel")}
            </button>
            <button
              type="button"
              className={PRIMARY_BUTTON_CLASS}
              disabled={!canSubmit}
              onClick={() => void submitCreate()}
            >
              {creating
                ? t("teams.projectSpace.create.submitting")
                : t("teams.projectSpace.create.submit")}
            </button>
          </div>
        </div>
      </Modal>
    </MainViewShell>
  );
}
