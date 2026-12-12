import { useState } from "react";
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
  toolPatience: Record<string, AsyncPatience>;
  onToolPatienceChange: (value: Record<string, AsyncPatience>) => void;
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
  toolPatience,
  onToolPatienceChange,
  disabled,
}: RuntimeConfigSectionProps) {
  const { t } = useTranslation("workspace");
  const [customToolName, setCustomToolName] = useState("");
  const [customToolPatience, setCustomToolPatience] = useState<AsyncPatience>("15s");
  const customEntries = Object.entries(toolPatience).sort(([a], [b]) => a.localeCompare(b));
  const customDisabled = disabled || !asyncToolsEnabled;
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
          <div className="mt-4 border-t border-border pt-3">
            <div className="text-[11px] font-medium text-text-primary">
              {t("automation.asyncCustomTitle")}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-text-faint">
              {t("automation.asyncCustomHint")}
            </p>
            {customEntries.length === 0 ? (
              <p className="mt-2 text-[11px] text-text-faint">{t("automation.asyncCustomEmpty")}</p>
            ) : (
              <div className="mt-2 space-y-1.5">
                {customEntries.map(([toolName, value]) => (
                  <div key={toolName} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-text-primary">
                      {toolName}
                    </span>
                    <select
                      className="shrink-0 rounded-md border border-border bg-surface-card-strong px-2 py-1 text-xs disabled:opacity-50"
                      value={value}
                      disabled={customDisabled}
                      aria-label={`${toolName} ${t("automation.asyncPatienceTitle")}`}
                      onChange={(e) =>
                        onToolPatienceChange({
                          ...toolPatience,
                          [toolName]: e.target.value as AsyncPatience,
                        })
                      }
                    >
                      <option value="immediate">{t("automation.asyncPatienceImmediate")}</option>
                      <option value="10s">{t("automation.asyncPatience10s")}</option>
                      <option value="15s">{t("automation.asyncPatience15s")}</option>
                      <option value="30s">{t("automation.asyncPatience30s")}</option>
                      <option value="never">{t("automation.asyncPatienceNever")}</option>
                    </select>
                    <button
                      type="button"
                      className="shrink-0 rounded-md border border-border bg-surface-card px-2 py-1 text-xs text-text-secondary disabled:opacity-50"
                      disabled={customDisabled}
                      aria-label={`${t("automation.asyncCustomRemove")} ${toolName}`}
                      onClick={() => {
                        const next = { ...toolPatience };
                        delete next[toolName];
                        onToolPatienceChange(next);
                      }}
                    >
                      {t("automation.asyncCustomRemove")}
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-2.5 flex items-center gap-2">
              <input
                type="text"
                className="min-w-0 flex-1 rounded-md border border-border bg-surface-card-strong px-2 py-1.5 font-mono text-xs disabled:opacity-50"
                placeholder={t("automation.asyncCustomNamePlaceholder")}
                value={customToolName}
                disabled={customDisabled}
                onChange={(e) => setCustomToolName(e.target.value)}
              />
              <select
                className="shrink-0 rounded-md border border-border bg-surface-card-strong px-2 py-1.5 text-xs disabled:opacity-50"
                value={customToolPatience}
                disabled={customDisabled}
                aria-label={t("automation.asyncPatienceTitle")}
                onChange={(e) => setCustomToolPatience(e.target.value as AsyncPatience)}
              >
                <option value="immediate">{t("automation.asyncPatienceImmediate")}</option>
                <option value="10s">{t("automation.asyncPatience10s")}</option>
                <option value="15s">{t("automation.asyncPatience15s")}</option>
                <option value="30s">{t("automation.asyncPatience30s")}</option>
                <option value="never">{t("automation.asyncPatienceNever")}</option>
              </select>
              <button
                type="button"
                className="shrink-0 rounded-md border border-border bg-surface-card px-2 py-1.5 text-xs text-text-secondary disabled:opacity-50"
                disabled={customDisabled || !customToolName.trim()}
                onClick={() => {
                  const name = customToolName.trim();
                  if (!name) return;
                  onToolPatienceChange({ ...toolPatience, [name]: customToolPatience });
                  setCustomToolName("");
                }}
              >
                {t("automation.asyncCustomAdd")}
              </button>
            </div>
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
