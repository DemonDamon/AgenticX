import {
  ArrowUpRight,
  Newspaper,
  Languages,
  FileText,
  GitPullRequest,
  CalendarCheck,
  GraduationCap,
  BarChart3,
  Shield,
  Bell,
  type LucideIcon,
} from "lucide-react";
import { AUTOMATION_TEMPLATES } from "./templates";
import { useTranslation } from "react-i18next";
import type { AutomationTemplate } from "./types";

const ICON_MAP: Record<string, LucideIcon> = {
  Newspaper,
  Languages,
  FileText,
  GitPullRequest,
  CalendarCheck,
  GraduationCap,
  BarChart3,
  Shield,
  Bell,
};

const ICON_TONE_MAP: Record<string, string> = {
  Newspaper: "bg-sky-500/15 text-sky-400 [html[data-theme=light]_&]:bg-sky-500/10 [html[data-theme=light]_&]:text-sky-600",
  Languages: "bg-violet-500/15 text-violet-400 [html[data-theme=light]_&]:bg-violet-500/10 [html[data-theme=light]_&]:text-violet-600",
  FileText: "bg-emerald-500/15 text-emerald-400 [html[data-theme=light]_&]:bg-emerald-500/10 [html[data-theme=light]_&]:text-emerald-600",
  GitPullRequest: "bg-indigo-500/15 text-indigo-400 [html[data-theme=light]_&]:bg-indigo-500/10 [html[data-theme=light]_&]:text-indigo-600",
  CalendarCheck: "bg-amber-500/15 text-amber-400 [html[data-theme=light]_&]:bg-amber-500/10 [html[data-theme=light]_&]:text-amber-600",
  GraduationCap: "bg-teal-500/15 text-teal-400 [html[data-theme=light]_&]:bg-teal-500/10 [html[data-theme=light]_&]:text-teal-600",
  BarChart3: "bg-blue-500/15 text-blue-400 [html[data-theme=light]_&]:bg-blue-500/10 [html[data-theme=light]_&]:text-blue-600",
  Shield: "bg-rose-500/15 text-rose-400 [html[data-theme=light]_&]:bg-rose-500/10 [html[data-theme=light]_&]:text-rose-600",
  Bell: "bg-orange-500/15 text-orange-400 [html[data-theme=light]_&]:bg-orange-500/10 [html[data-theme=light]_&]:text-orange-600",
};

interface Props {
  onSelect: (template: AutomationTemplate) => void;
}

const TEMPLATE_CARD_BASE =
  "agx-market-card group relative flex items-start gap-3 rounded-xl border border-border bg-surface-cardSolid p-4 text-left outline-none";
const TEMPLATE_CARD_IDLE =
  "focus-visible:border-[rgba(var(--theme-color-rgb,59,130,246),0.5)] focus-visible:ring-1 focus-visible:ring-[rgba(var(--theme-color-rgb,59,130,246),0.22)]";

export function TemplateGrid({ onSelect }: Props) {
  const { t } = useTranslation("workspace");
  return (
    <section className="space-y-3">
      <h2 className="text-[13px] font-medium text-text-muted">
        {t("automation.fromTemplate")}
      </h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {AUTOMATION_TEMPLATES.map((tpl) => {
          const Icon = ICON_MAP[tpl.icon] ?? Bell;
          const tone = ICON_TONE_MAP[tpl.icon] ?? "bg-surface-hover text-text-muted";
          return (
            <div
              key={tpl.id}
              role="button"
              tabIndex={0}
              className={`cursor-pointer ${TEMPLATE_CARD_BASE} ${TEMPLATE_CARD_IDLE}`}
              onClick={() => onSelect(tpl)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(tpl);
                }
              }}
            >
              <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tone}`}>
                <Icon className="h-4 w-4" strokeWidth={1.75} aria-hidden />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="truncate text-[13.5px] font-medium tracking-[-0.01em] text-text-strong">
                    {t(`automation.templates.${tpl.id}.name`)}
                  </div>
                  <ArrowUpRight
                    className="h-3.5 w-3.5 shrink-0 text-text-faint opacity-0 transition duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:opacity-100"
                    strokeWidth={1.75}
                    aria-hidden
                  />
                </div>
                <p className="mt-1 line-clamp-2 text-[12px] leading-[1.55] text-text-muted">
                  {t(`automation.templates.${tpl.id}.description`)}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
