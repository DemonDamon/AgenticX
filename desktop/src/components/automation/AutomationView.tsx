import { MainViewShell } from "../ds/MainViewShell";
import { useTranslation } from "react-i18next";
import { AutomationTab } from "./AutomationTab";

/** Main-area view for scheduled tasks — reuses the settings AutomationTab. */
export function AutomationView() {
  const { t } = useTranslation("workspace");
  return (
    <MainViewShell>
      <div className="mb-7">
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-text-strong">{t("automation.title")}</h1>
        <p className="mt-1.5 text-[13px] leading-relaxed text-text-muted">{t("automation.subtitle")}</p>
      </div>
      <AutomationTab hideHeaderHint />
    </MainViewShell>
  );
}
