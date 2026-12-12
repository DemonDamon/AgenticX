import { useTranslation } from "react-i18next";
import { SettingsRangeField } from "../settings/SettingsRangeField";
import { SettingsSwitch } from "../settings/SettingsSwitch";

export const RUNTIME_MIN_TOOL_ROUNDS = 10;
export const RUNTIME_MAX_TOOL_ROUNDS = 120;
export const RUNTIME_MIN_TASKSPACES = 5;
export const RUNTIME_MAX_TASKSPACES = 100;
export const RUNTIME_DEFAULT_TASKSPACES = 20;
const TOOL_ROUNDS_STEP = 10;
const TASKSPACES_STEP = 1;

export type AsyncPatience = "immediate" | "10s" | "15s" | "30s" | "never";

type RuntimeConfigSectionProps = {
  maxToolRounds: number;
  onMaxToolRoundsChange: (value: number) => void;
  maxTaskspaces: number;
  onMaxTaskspacesChange: (value: number) => void;
  opsToolsEnabled: boolean;
  onOpsToolsEnabledChange: (value: boolean) => void;
  asyncToolsEnabled: boolean;
  onAsyncToolsEnabledChange: (value: boolean) => void;
  asyncPatience: AsyncPatience;
  onAsyncPatienceChange: (value: AsyncPatience) => void;
  disabled?: boolean;
};

export function RuntimeConfigSection({
  maxToolRounds,
  onMaxToolRoundsChange,
  maxTaskspaces,
  onMaxTaskspacesChange,
  opsToolsEnabled,
  onOpsToolsEnabledChange,
  asyncToolsEnabled,
  onAsyncToolsEnabledChange,
  asyncPatience,
  onAsyncPatienceChange,
  disabled,
}: RuntimeConfigSectionProps) {
  const { t } = useTranslation("workspace");
  return (
    <div className="rounded-xl border border-border bg-surface-card px-4 py-3.5">
      <div className="text-sm font-semibold text-text-strong">{t("automation.runtimeTitle")}</div>
      <p className="mt-1 text-xs leading-relaxed text-text-muted">
        {t("automation.runtimeHint")}
      </p>
      <p className="mt-1.5 text-[11px] leading-relaxed text-text-faint">
        {t("automation.mentionHops")}{" "}
        <code className="rounded bg-surface-panel px-1">~/.agenticx/config.yaml</code>{" "}
        {t("automation.mentionHopsSuffix")}
      </p>

      <div className="mt-4 space-y-3">
        <div className="rounded-lg border border-border bg-surface-panel px-3 py-3">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-xs font-medium text-text-primary">{t("automation.opsTitle")}</div>
              <p className="mt-1 text-[11px] leading-relaxed text-text-faint">
                {t("automation.opsHint")}
              </p>
            </div>
            <SettingsSwitch
              checked={opsToolsEnabled}
              disabled={disabled}
              onChange={onOpsToolsEnabledChange}
              aria-label={t("automation.opsTitle")}
            />
          </div>
        </div>

        <div className="rounded-lg border border-border bg-surface-panel px-3 py-3">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-xs font-medium text-text-primary">{t("automation.asyncToolsTitle")}</div>
              <p className="mt-1 text-[11px] leading-relaxed text-text-faint">
                {t("automation.asyncToolsHint")}
              </p>
            </div>
            <SettingsSwitch
              checked={asyncToolsEnabled}
              disabled={disabled}
              onChange={onAsyncToolsEnabledChange}
              aria-label={t("automation.asyncToolsTitle")}
            />
          </div>
          <div className="mt-3">
            <label
              htmlFor="async-patience-select"
              className="text-[11px] font-medium text-text-primary"
            >
              {t("automation.asyncPatienceTitle")}
            </label>
            <select
              id="async-patience-select"
              className="mt-1 w-full rounded-md border border-border bg-surface-card-strong px-2 py-1.5 text-sm disabled:opacity-50"
              value={asyncPatience}
              disabled={disabled || !asyncToolsEnabled}
              onChange={(e) => onAsyncPatienceChange(e.target.value as AsyncPatience)}
            >
              <option value="immediate">{t("automation.asyncPatienceImmediate")}</option>
              <option value="10s">{t("automation.asyncPatience10s")}</option>
              <option value="15s">{t("automation.asyncPatience15s")}</option>
              <option value="30s">{t("automation.asyncPatience30s")}</option>
              <option value="never">{t("automation.asyncPatienceNever")}</option>
            </select>
            <p className="mt-1.5 text-[11px] leading-relaxed text-text-faint">
              {t("automation.asyncPatienceHint")}
            </p>
          </div>
        </div>

        <div className="rounded-lg border border-border bg-surface-panel px-3 py-3">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-primary">{t("automation.maxToolRounds")}</span>
            <span className="text-[11px] tabular-nums text-text-muted">
              {maxToolRounds} / {RUNTIME_MAX_TOOL_ROUNDS}
            </span>
          </div>
          <SettingsRangeField
            min={RUNTIME_MIN_TOOL_ROUNDS}
            max={RUNTIME_MAX_TOOL_ROUNDS}
            step={TOOL_ROUNDS_STEP}
            value={maxToolRounds}
            onChange={onMaxToolRoundsChange}
            disabled={disabled}
          />
        </div>

        <div className="rounded-lg border border-border bg-surface-panel px-3 py-3">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-primary">{t("automation.maxWorkspaces")}</span>
            <span className="text-[11px] tabular-nums text-text-muted">
              {maxTaskspaces} / {RUNTIME_MAX_TASKSPACES}
            </span>
          </div>
          <SettingsRangeField
            min={RUNTIME_MIN_TASKSPACES}
            max={RUNTIME_MAX_TASKSPACES}
            step={TASKSPACES_STEP}
            value={maxTaskspaces}
            onChange={onMaxTaskspacesChange}
            disabled={disabled}
          />
          <p className="mt-2 text-[11px] leading-relaxed text-text-faint">
            {t("automation.maxWorkspacesHint")}
          </p>
        </div>
      </div>
    </div>
  );
}
