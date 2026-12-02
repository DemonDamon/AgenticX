import { Gauge, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../store";
import { AccountIdentityControl } from "./AccountIdentityControl";
import { ApprovalInboxButton } from "./ApprovalInbox";
import { HoverTip } from "./ds/HoverTip";
import { ThemeToggleButton } from "./TopbarLeftControls";

export function SidebarAccountBar() {
  const { t } = useTranslation("sidebar");
  const { t: tCommon } = useTranslation("common");
  const openSettings = useAppStore((s) => s.openSettings);
  const openTokenDashboard = useAppStore((s) => s.openTokenDashboard);

  return (
    <div className="flex shrink-0 items-center gap-1 border-t border-[var(--border-muted)] px-2 py-2">
      <AccountIdentityControl variant="pill" menuPlacement="up" className="min-w-0 flex-1" />
      <ThemeToggleButton />
      <ApprovalInboxButton />
      <HoverTip label={t("account.tokenDashboard")} placement="above">
        <button
          type="button"
          className="agx-topbar-btn agx-topbar-btn--icon-only"
          onClick={() => openTokenDashboard()}
          aria-label={t("account.tokenDashboard")}
        >
          <Gauge className="h-4 w-4" strokeWidth={1.65} />
        </button>
      </HoverTip>
      <HoverTip label={tCommon("settings")} placement="above">
        <button
          type="button"
          className="agx-topbar-btn agx-topbar-btn--icon-only"
          onClick={() => openSettings()}
          aria-label={tCommon("settings")}
        >
          <Settings className="h-4 w-4" strokeWidth={1.65} />
        </button>
      </HoverTip>
    </div>
  );
}
