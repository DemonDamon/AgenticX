import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Settings } from "lucide-react";
import type { Team } from "./api";
import { ProjectAvatar } from "./ProjectAvatar";

type Props = {
  currentTeam: Team;
  teams: Team[];
  onSelectTeam: (teamId: string) => void;
  onOpenSettings: () => void;
};

export function ProjectSwitcherMenu({ currentTeam, teams, onSelectTeam, onOpenSettings }: Props) {
  const { t } = useTranslation("workspace");
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative flex items-center">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("teams.projectSpace.switchProject", { defaultValue: "切换项目" })}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex h-8 w-full max-w-[196px] items-center gap-2 rounded-lg px-1.5 text-[13.5px] font-semibold tracking-[-0.01em] text-text-strong transition-[background-color] duration-150 hover:bg-surface-hover"
      >
        <ProjectAvatar avatarUrl={currentTeam.avatar_url} name={currentTeam.name} seed={currentTeam.id} size="sm" />
        <span className="min-w-0 flex-1 truncate text-left">{currentTeam.name}</span>
        <ChevronDown
          size={14}
          aria-hidden
          className={`shrink-0 text-text-muted transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open ? (
        <div
          role="menu"
          aria-label={t("teams.projectSpace.switchProject", { defaultValue: "切换项目" })}
          className="absolute left-0 top-full z-30 mt-1.5 min-w-[240px] rounded-xl border border-border bg-surface-panel p-1.5 shadow-xl"
        >
          <div className="max-h-[320px] overflow-y-auto">
            {teams.map((item) => {
              const isCurrent = item.id === currentTeam.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={isCurrent}
                  onClick={() => {
                    setOpen(false);
                    onSelectTeam(item.id);
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-text-strong transition hover:bg-surface-hover ${
                    isCurrent ? "bg-surface-hover font-medium" : ""
                  }`}
                >
                  <ProjectAvatar avatarUrl={item.avatar_url} name={item.name} seed={item.id} size="sm" />
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  {isCurrent ? <Check size={14} aria-hidden className="shrink-0 text-text-muted" /> : null}
                </button>
              );
            })}
          </div>
          <div className="mt-1.5 border-t border-border pt-1.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-text-muted transition hover:bg-surface-hover hover:text-text-strong"
            >
              <Settings size={14} aria-hidden className="shrink-0" />
              <span>{t("teams.projectSpace.tabs.settings", { defaultValue: "项目配置" })}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
