import { Moon, PanelLeft, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../store";
import { HoverTip } from "./ds/HoverTip";
import { GlobalSearchTrigger } from "./global-search/GlobalSearchTrigger";

type Props = {
  onToggleSidebar: () => void;
  toggleTitle: string;
  className?: string;
};

export function ThemeToggleButton() {
  const { t } = useTranslation("sidebar");
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const isDarkLike = theme === "dark" || theme === "dim";
  const themeLabel = isDarkLike ? t("topbar.switchToLight") : t("topbar.switchToDark");

  return (
    <HoverTip label={themeLabel}>
      <button
        type="button"
        className="agx-topbar-btn agx-topbar-btn--icon-only"
        onClick={() => setTheme(isDarkLike ? "light" : "dark")}
        aria-label={themeLabel}
      >
        {isDarkLike ? (
          <Sun className="h-4 w-4" strokeWidth={1.65} />
        ) : (
          <Moon className="h-4 w-4" strokeWidth={1.65} />
        )}
      </button>
    </HoverTip>
  );
}

/** Search + sidebar-toggle, shared between Topbar (collapsed) and the expanded sidebar's top row. */
export function TopbarLeftControls({ onToggleSidebar, toggleTitle, className }: Props) {
  return (
    <div className={className}>
      <GlobalSearchTrigger />
      <HoverTip label={toggleTitle}>
        <button
          type="button"
          className="agx-topbar-btn agx-topbar-btn--icon-only"
          onClick={onToggleSidebar}
          aria-label={toggleTitle}
        >
          <PanelLeft className="h-4 w-4" strokeWidth={1.65} />
        </button>
      </HoverTip>
    </div>
  );
}
