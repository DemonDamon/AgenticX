import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { HoverTip } from "../ds/HoverTip";
import { openGlobalSearch } from "./global-search-events";

/** Icon-only Topbar trigger for global search (files & session history). */
export function GlobalSearchTrigger() {
  const { t } = useTranslation("sidebar");
  return (
    <HoverTip label={t("search.title")}>
      <button
        type="button"
        className="agx-topbar-btn agx-topbar-btn--icon-only"
        onClick={() => openGlobalSearch()}
        aria-label={t("search.title")}
      >
        <Search className="h-[15px] w-[15px]" strokeWidth={1.7} />
      </button>
    </HoverTip>
  );
}
