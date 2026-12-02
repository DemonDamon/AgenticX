import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Boxes,
  Bug,
  ClipboardList,
  FolderKanban,
  Laptop,
  LineChart,
  Plus,
  Search,
  Users,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import { MainViewShell } from "../ds/MainViewShell";
import { GROUP_TEMPLATES, groupTemplateI18nKey } from "../groups/group-templates";
import { useAppStore } from "../../store";
import { expertLabelChipStyle, type AvatarPaletteKey } from "../../utils/avatar-color";
import { NewProjectDialog } from "./NewProjectDialog";
import { ProjectDetailView } from "./ProjectDetailView";

type ProjectCard = {
  id: string;
  name: string;
  instructions: string;
  member_count: number;
  created_at: string;
  updated_at: string;
};

const TEMPLATE_ICONS: Record<string, LucideIcon> = {
  "product-flow": ClipboardList,
  "market-research": LineChart,
  "team-kb": BookOpen,
  delivery: FolderKanban,
  "bug-track": Bug,
  "fullstack-squad": Boxes,
};

const TEMPLATE_PALETTE: Record<string, AvatarPaletteKey> = {
  "product-flow": "sky",
  "market-research": "violet",
  "team-kb": "cyan",
  delivery: "amber",
  "bug-track": "rose",
  "fullstack-squad": "emerald",
};

/** Same hover lift + shadow as marketplace UnifiedGrid (not bg-only hover). */
const PROJECT_CARD_CLASS =
  "agx-market-card group relative flex min-h-[136px] cursor-pointer flex-col justify-between rounded-xl border border-border bg-surface-cardSolid p-4 text-left outline-none focus-visible:border-[rgba(var(--theme-color-rgb,59,130,246),0.5)] focus-visible:ring-1 focus-visible:ring-[rgba(var(--theme-color-rgb,59,130,246),0.22)]";

/** Recessed blueprint surface so templates stay visually secondary to active projects. */
const TEMPLATE_CARD_CLASS =
  "group flex cursor-pointer items-start gap-3.5 rounded-xl border border-border-muted bg-surface-card p-4 text-left outline-none transition duration-fast hover:-translate-y-[1px] hover:border-border-strong hover:bg-surface-cardSolid focus-visible:border-border-strong focus-visible:bg-surface-cardSolid";

function relativeAdded(iso: string, locale: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.round((ts - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  const rtf = new Intl.RelativeTimeFormat(locale.startsWith("en") ? "en" : "zh-CN", { numeric: "auto" });
  if (abs < 60) return rtf.format(diffSec, "second");
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(diffSec / 86400), "day");
  if (abs < 86400 * 365) return rtf.format(Math.round(diffSec / (86400 * 30)), "month");
  return rtf.format(Math.round(diffSec / (86400 * 365)), "year");
}

function projectInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : "P";
}

export function ProjectCollabView() {
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  if (activeProjectId) return <ProjectDetailView projectId={activeProjectId} />;
  return <ProjectCollabHome />;
}

function ProjectCollabHome() {
  const { t, i18n } = useTranslation("projects");
  const { t: tSidebar } = useTranslation("sidebar");
  const theme = useAppStore((s) => s.theme);
  const localGroupCount = useAppStore((s) => s.groups.length);
  const openProject = useAppStore((s) => s.openProject);
  const openSettings = useAppStore((s) => s.openSettings);
  const setMainView = useAppStore((s) => s.setMainView);
  const [loggedIn, setLoggedIn] = useState(false);
  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [query, setQuery] = useState("");
  const [listError, setListError] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [seedInstructions, setSeedInstructions] = useState("");
  const [seedTemplateId, setSeedTemplateId] = useState("");

  const refresh = useCallback(async () => {
    try {
      const account = await window.agenticxDesktop.loadEnterpriseAccount();
      const signedIn = Boolean(account.ok && account.loggedIn);
      setLoggedIn(signedIn);
      if (!signedIn) {
        setProjects([]);
        setListError("");
        return;
      }
    } catch {
      setLoggedIn(false);
      setProjects([]);
      return;
    }
    try {
      const listed = await window.agenticxDesktop.collabProjectList();
      if (!listed.ok) {
        if (listed.error === "enterprise-login-required") {
          setLoggedIn(false);
          setProjects([]);
          setListError("");
          return;
        }
        setListError(listed.error ?? t("createFailed"));
        return;
      }
      setListError("");
      setProjects(
        (listed.data?.projects ?? []).map((project) => ({
          id: project.id,
          name: project.name,
          instructions: project.instructions ?? "",
          member_count: typeof project.member_count === "number" ? project.member_count : 0,
          created_at: project.created_at,
          updated_at: project.updated_at ?? "",
        })),
      );
    } catch (err) {
      setListError(err instanceof Error ? err.message : t("createFailed"));
    }
  }, [t]);

  useEffect(() => {
    void refresh();
    const onChanged = () => {
      void refresh();
    };
    window.addEventListener("agenticx:spaces:changed", onChanged);
    const off = window.agenticxDesktop?.onEnterpriseAccountChanged?.(() => {
      void refresh();
    });
    return () => {
      window.removeEventListener("agenticx:spaces:changed", onChanged);
      off?.();
    };
  }, [refresh]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (project) =>
        project.name.toLowerCase().includes(q) ||
        project.instructions.toLowerCase().includes(q),
    );
  }, [projects, query]);

  const openCreate = (instructions = "", templateId = "") => {
    setSeedInstructions(instructions);
    setSeedTemplateId(templateId);
    setDialogOpen(true);
  };

  const hasSearch = query.trim().length > 0;

  return (
    <MainViewShell>
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-text-strong">{t("title")}</h1>
          <p className="mt-1 text-[13px] text-text-muted">{t("subtitle")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            title={t("localGroupsHint")}
            onClick={() => setMainView("groups")}
            className="group inline-flex h-8 items-center gap-2 rounded-lg border border-border bg-surface-card px-3 text-[13px] font-medium text-text-primary transition hover:border-border-strong hover:bg-surface-hover"
          >
            <Laptop className="h-3.5 w-3.5 shrink-0 text-text-muted transition group-hover:text-text-strong" strokeWidth={1.75} />
            <span>{t("localGroups")}</span>
            {localGroupCount > 0 ? (
              <span className="rounded-full bg-surface-cardStrong px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums text-text-muted">
                {localGroupCount}
              </span>
            ) : null}
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-text-primary" />
          </button>
          <button
            type="button"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--ui-btn-primary-bg)] px-3.5 text-[13px] font-medium text-[var(--ui-btn-primary-text)] transition hover:bg-[var(--ui-btn-primary-bg-hover,var(--ui-btn-primary-bg))]"
            onClick={() => openCreate()}
          >
            <Plus className="h-4 w-4" strokeWidth={2} />
            <span>{t("new")}</span>
          </button>
        </div>
      </div>

      {/* My projects */}
      {!loggedIn ? (
        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-surface-card px-4 py-3.5">
          <p className="text-[13px] text-text-primary">{t("needLogin")}</p>
          <button
            type="button"
            className="shrink-0 rounded-lg border border-border bg-surface-cardSolid px-3 py-1.5 text-[13px] font-medium text-text-primary transition hover:border-border-strong hover:bg-surface-hover"
            onClick={() => openSettings("account")}
          >
            {t("signIn")}
          </button>
        </div>
      ) : (
        <section className="mt-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-text-subtle">
                {t("mine")}
              </h2>
              {projects.length > 0 ? (
                <span className="rounded-full bg-surface-cardStrong px-2 py-0.5 text-[11px] font-medium leading-none tabular-nums text-text-muted">
                  {projects.length}
                </span>
              ) : null}
            </div>
            {projects.length > 0 ? (
              <div className="relative w-[220px] max-w-full">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-faint" />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("search")}
                  aria-label={t("search")}
                  className="h-8 w-full rounded-lg border border-border bg-surface-card pl-8 pr-2.5 text-[12px] text-text-primary outline-none transition placeholder:text-text-faint focus:border-border-strong focus:bg-surface-cardSolid"
                />
              </div>
            ) : null}
          </div>

          {listError ? <p className="mt-2.5 text-[12px] text-rose-400">{listError}</p> : null}

          {visible.length === 0 ? (
            hasSearch ? (
              <div className="mt-3.5 rounded-xl border border-dashed border-border px-4 py-8 text-center text-[13px] text-text-faint">
                {t("noSearchResults")}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openCreate()}
                className="group mt-3.5 flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-transparent px-4 py-9 text-text-muted transition hover:border-border-strong hover:bg-surface-card hover:text-text-strong"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-surface-card text-text-muted transition group-hover:scale-105 group-hover:text-text-strong">
                  <Plus className="h-4 w-4" />
                </span>
                <span className="text-[13px] font-medium">{t("empty")}</span>
              </button>
            )
          ) : (
            <div className="mt-3.5 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {visible.map((project) => {
                const updatedLabel = project.updated_at
                  ? relativeAdded(project.updated_at, i18n.language)
                  : "";
                const createdLabel = relativeAdded(project.created_at, i18n.language);
                const timeText = updatedLabel
                  ? t("updated", { when: updatedLabel })
                  : createdLabel
                    ? t("added", { when: createdLabel })
                    : "";
                const emblemStyle = expertLabelChipStyle(project.id, null, theme);
                const snippet = project.instructions.trim();

                return (
                  <button
                    key={project.id}
                    type="button"
                    className={PROJECT_CARD_CLASS}
                    onClick={() => openProject(project.id)}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border text-[14px] font-semibold"
                            style={emblemStyle}
                            aria-hidden
                          >
                            {projectInitial(project.name)}
                          </span>
                          <span className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.01em] text-text-strong">
                            {project.name}
                          </span>
                        </div>
                        <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-text-faint opacity-0 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100" />
                      </div>
                      {snippet ? (
                        <p className="mt-2.5 line-clamp-2 text-[12px] leading-relaxed text-text-muted">
                          {snippet}
                        </p>
                      ) : null}
                    </div>

                    <div className="mt-4 flex items-center justify-between gap-2 border-t border-border-muted pt-2.5 text-[11px] text-text-faint">
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        {project.member_count > 0 ? (
                          <>
                            <Users className="h-3 w-3 shrink-0" />
                            <span>{t("memberCount", { count: project.member_count })}</span>
                          </>
                        ) : null}
                      </span>
                      {timeText ? <span className="truncate">{timeText}</span> : null}
                    </div>
                  </button>
                );
              })}

              {!hasSearch && visible.length < 3 ? (
                <button
                  type="button"
                  onClick={() => openCreate()}
                  className="group flex min-h-[136px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-transparent p-4 text-text-faint transition hover:border-border-strong hover:bg-surface-card hover:text-text-primary"
                >
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-card text-text-muted transition group-hover:scale-105 group-hover:text-text-strong">
                    <Plus className="h-4 w-4" />
                  </span>
                  <span className="text-[13px] font-medium">{t("new")}</span>
                </button>
              ) : null}
            </div>
          )}
        </section>
      )}

      {/* Templates */}
      <section className="mt-10">
        <div className="flex items-center gap-2">
          <h2 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-text-subtle">
            {t("fromTemplate")}
          </h2>
        </div>
        <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {GROUP_TEMPLATES.map((template) => {
            const Icon = TEMPLATE_ICONS[template.id] ?? Waypoints;
            const iconStyle = expertLabelChipStyle(
              template.id,
              TEMPLATE_PALETTE[template.id] ?? null,
              theme,
            );
            const name = tSidebar(groupTemplateI18nKey(template.id, "name"));
            const description = tSidebar(groupTemplateI18nKey(template.id, "description"));
            return (
              <button
                key={template.id}
                type="button"
                className={TEMPLATE_CARD_CLASS}
                onClick={() => openCreate(description, template.id)}
              >
                <span
                  className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border"
                  style={iconStyle}
                  aria-hidden
                >
                  <Icon className="h-[17px] w-[17px]" strokeWidth={1.75} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-[14px] font-medium text-text-strong">{name}</span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 -translate-x-1 text-text-faint opacity-0 transition group-hover:translate-x-0 group-hover:opacity-100" />
                  </span>
                  <span className="mt-1 line-clamp-2 block text-[12px] leading-relaxed text-text-muted">
                    {description}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <NewProjectDialog
        open={dialogOpen}
        initialInstructions={seedInstructions}
        initialTemplateId={seedTemplateId}
        onClose={() => setDialogOpen(false)}
        onCreated={(projectId) => {
          setDialogOpen(false);
          openProject(projectId);
          void refresh();
        }}
      />
    </MainViewShell>
  );
}
