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
  Layers,
  LineChart,
  Plus,
  Search,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import { MainViewShell } from "../ds/MainViewShell";
import { GROUP_TEMPLATES, groupTemplateI18nKey } from "../groups/group-templates";
import { useAppStore } from "../../store";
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

const TEMPLATE_TONES: Record<string, string> = {
  "product-flow": "bg-sky-500/15 text-sky-400 [html[data-theme=light]_&]:bg-sky-500/10 [html[data-theme=light]_&]:text-sky-600",
  "market-research": "bg-teal-500/15 text-teal-400 [html[data-theme=light]_&]:bg-teal-500/10 [html[data-theme=light]_&]:text-teal-600",
  "team-kb": "bg-violet-500/15 text-violet-400 [html[data-theme=light]_&]:bg-violet-500/10 [html[data-theme=light]_&]:text-violet-600",
  delivery: "bg-amber-500/15 text-amber-400 [html[data-theme=light]_&]:bg-amber-500/10 [html[data-theme=light]_&]:text-amber-600",
  "bug-track": "bg-rose-500/15 text-rose-400 [html[data-theme=light]_&]:bg-rose-500/10 [html[data-theme=light]_&]:text-rose-600",
  "fullstack-squad": "bg-emerald-500/15 text-emerald-400 [html[data-theme=light]_&]:bg-emerald-500/10 [html[data-theme=light]_&]:text-emerald-600",
};

/** Same hover lift + shadow as marketplace UnifiedGrid (not bg-only hover). */
const PROJECT_CARD_CLASS =
  "agx-market-card group relative flex h-full min-h-[124px] w-full min-w-0 cursor-pointer flex-col rounded-xl border border-border bg-surface-cardSolid p-5 text-left outline-none focus-visible:border-[rgba(var(--theme-color-rgb,59,130,246),0.5)] focus-visible:ring-1 focus-visible:ring-[rgba(var(--theme-color-rgb,59,130,246),0.22)]";

/** Same solid surface and agx-market-card lift as active project cards, balanced icon badge rhythm. */
const TEMPLATE_CARD_CLASS =
  "agx-market-card group flex h-full w-full min-w-0 cursor-pointer items-start gap-3 rounded-xl border border-border bg-surface-cardSolid p-4 text-left outline-none focus-visible:border-[rgba(var(--theme-color-rgb,59,130,246),0.5)] focus-visible:ring-1 focus-visible:ring-[rgba(var(--theme-color-rgb,59,130,246),0.22)]";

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

export function ProjectCollabView() {
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  if (activeProjectId) return <ProjectDetailView projectId={activeProjectId} />;
  return <ProjectCollabHome />;
}

function ProjectCollabHome() {
  const { t, i18n } = useTranslation("projects");
  const { t: tSidebar } = useTranslation("sidebar");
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
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-text-strong">{t("title")}</h1>
          <p className="mt-1 text-[13px] text-text-muted">{t("subtitle")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            title={t("localGroupsHint")}
            onClick={() => setMainView("groups")}
            className="group inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-transparent px-3 text-[13px] font-medium text-text-primary transition hover:border-border-strong hover:bg-surface-hover"
          >
            <Laptop className="h-3.5 w-3.5 shrink-0 text-text-faint transition group-hover:text-text-strong" strokeWidth={1.75} />
            <span>{t("localGroups")}</span>
            {localGroupCount > 0 ? (
              <span className="tabular-nums text-[12px] text-text-faint">{localGroupCount}</span>
            ) : null}
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-text-primary" />
          </button>
          <button
            type="button"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--ui-btn-primary-bg)] px-3.5 text-[13px] font-medium text-[var(--ui-btn-primary-text)] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_1px_2px_rgba(0,0,0,0.16)] transition hover:bg-[var(--ui-btn-primary-bg-hover,var(--ui-btn-primary-bg))]"
            onClick={() => openCreate()}
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
            <span>{t("new")}</span>
          </button>
        </div>
      </div>

      {/* My projects */}
      {!loggedIn ? (
        <div className="mt-7 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-surface-card px-4 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[rgba(var(--theme-color-rgb,59,130,246),0.8)]" aria-hidden />
            <p className="text-[13px] text-text-muted">{t("needLogin")}</p>
          </div>
          <button
            type="button"
            className="shrink-0 rounded-lg border border-border bg-surface-cardSolid px-3 py-1.5 text-[12.5px] font-medium text-text-strong transition hover:border-border-strong hover:bg-surface-cardSolidHover"
            onClick={() => openSettings("account")}
          >
            {t("signIn")}
          </button>
        </div>
      ) : (
        <section className="mt-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-baseline gap-2">
              <h2 className="text-[13px] font-medium text-text-muted">{t("mine")}</h2>
              {projects.length > 0 ? (
                <span className="tabular-nums text-[12px] text-text-faint">{projects.length}</span>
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
              <div className="mt-3 rounded-2xl border border-border bg-surface-card px-4 py-10 text-center text-[13px] text-text-faint">
                {t("noSearchResults")}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openCreate()}
                className="group mt-3 flex w-full flex-col items-center justify-center gap-2 rounded-2xl border border-border bg-surface-card px-6 py-11 text-text-muted transition hover:border-border-strong hover:bg-surface-cardSolid hover:text-text-strong"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface-cardSolid text-text-faint transition group-hover:text-text-strong">
                  <Plus className="h-4 w-4" strokeWidth={1.75} />
                </span>
                <span className="text-[13px] font-medium">{t("empty")}</span>
              </button>
            )
          ) : (
            <div className="mt-3 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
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
                const snippet = project.instructions.trim();
                const metaParts: string[] = [];
                if (project.member_count > 0) {
                  metaParts.push(t("memberCount", { count: project.member_count }));
                }
                if (timeText) {
                  metaParts.push(timeText);
                }

                return (
                  <button
                    key={project.id}
                    type="button"
                    className={PROJECT_CARD_CLASS}
                    onClick={() => openProject(project.id)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <Layers
                          className="h-4 w-4 shrink-0 text-text-faint transition group-hover:text-text-primary"
                          strokeWidth={1.65}
                          aria-hidden
                        />
                        <span className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.015em] text-text-strong">
                          {project.name}
                        </span>
                      </div>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-text-faint opacity-0 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100" />
                    </div>

                    {snippet ? (
                      <p className="mt-2 line-clamp-2 text-[13px] leading-[1.55] text-text-muted">
                        {snippet}
                      </p>
                    ) : null}

                    {metaParts.length > 0 ? (
                      <div className="mt-auto pt-4 text-[12px] tabular-nums text-text-faint">
                        {metaParts.join(" · ")}
                      </div>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Templates */}
      <section className="mt-8">
        <h2 className="text-[13px] font-medium text-text-muted">{t("fromTemplate")}</h2>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {GROUP_TEMPLATES.map((template) => {
            const Icon = TEMPLATE_ICONS[template.id] ?? Waypoints;
            const tone = TEMPLATE_TONES[template.id] ?? "bg-surface-hover text-text-muted";
            const name = tSidebar(groupTemplateI18nKey(template.id, "name"));
            const description = tSidebar(groupTemplateI18nKey(template.id, "description"));
            return (
              <button
                key={template.id}
                type="button"
                className={TEMPLATE_CARD_CLASS}
                onClick={() => openCreate(description, template.id)}
              >
                <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tone}`}>
                  <Icon className="h-4 w-4" strokeWidth={1.75} aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13.5px] font-medium tracking-[-0.01em] text-text-strong">
                      {name}
                    </span>
                    <ArrowUpRight
                      className="h-3.5 w-3.5 shrink-0 text-text-faint opacity-0 transition duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:opacity-100"
                      strokeWidth={1.75}
                      aria-hidden
                    />
                  </span>
                  <span className="mt-1 line-clamp-2 block text-[12px] leading-[1.55] text-text-muted">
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
